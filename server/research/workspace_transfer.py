"""Bounded portable workspace transfer payloads. Encryption is done in the paired client.

The local adapter never contacts a relay or model provider. It imports exclusively
into the explicitly bound root, never replaces or deletes a physical file.
"""
from __future__ import annotations

import base64
import hashlib
import os
import re
import stat
import uuid
from contextlib import closing
from pathlib import Path

from server.research.workspace_manifest import (
    ManifestConflict, WorkspaceManifestStore, _hash_file, _path_key, _record,
    _regular_file, relative_path,
)

MAX_BYTES = 12 * 1024 * 1024
MAX_ENTRIES = 100
MAX_JSON = 18 * 1024 * 1024
ID = re.compile("[a-f0-9]{32}")
HASH = re.compile("[a-f0-9]{64}")
TRANSFER_EXTENSIONS = {
    ".txt", ".md", ".markdown", ".pdf", ".docx", ".pptx", ".xlsx", ".csv", ".tsv",
    ".json", ".jsonl", ".yaml", ".yml", ".toml", ".bib", ".tex", ".rst", ".html",
    ".htm", ".css", ".js", ".jsx", ".ts", ".tsx", ".py", ".r", ".c", ".h",
    ".cpp", ".hpp", ".java", ".rs", ".go", ".sql", ".xml", ".ipynb",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
}
INCOMING = """
CREATE TABLE IF NOT EXISTS incoming_transfer (
  local_workspace TEXT NOT NULL, source_workspace TEXT NOT NULL,
  source_device TEXT NOT NULL, source_file TEXT NOT NULL,
  source_revision INTEGER NOT NULL, source_path TEXT NOT NULL,
  sha256 TEXT NOT NULL, deleted INTEGER NOT NULL, local_file TEXT,
  PRIMARY KEY(local_workspace,source_workspace,source_device,source_file)
);
"""


def _identifier(value, pattern=ID):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("invalid transfer identifier")
    return value


def _integer(value, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError("invalid transfer counter")
    return value


def transfer_path(raw):
    path = relative_path(raw)
    if Path(path).suffix.lower() not in TRANSFER_EXTENSIONS:
        raise ValueError("file type is not eligible for workspace transfer")
    return path


def validate_payload(payload: dict) -> tuple[str, str, list[dict]]:
    if not isinstance(payload, dict) or set(payload) != {"schema", "workspace_id", "device_id", "entries"} or type(payload["schema"]) is not int or payload["schema"] != 1:
        raise ValueError("invalid transfer package")
    source, device = _identifier(payload["workspace_id"]), _identifier(payload["device_id"])
    entries = payload["entries"]
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_ENTRIES:
        raise ValueError("invalid transfer entry count")
    seen_ids, seen_paths, total, result = set(), set(), 0, []
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"file_id", "path", "sha256", "size", "revision", "deleted", "content"}:
            raise ValueError("invalid transfer entry")
        fid = _identifier(entry["file_id"])
        if not isinstance(entry["path"], str):
            raise ValueError("invalid transfer path")
        path = transfer_path(entry["path"])
        digest = _identifier(entry["sha256"], HASH)
        size = _integer(entry["size"], 0, 200*1024*1024)
        revision = _integer(entry["revision"], 1, 2**53-1)
        deleted = entry["deleted"]
        if type(deleted) is not bool or fid in seen_ids or _path_key(path) in seen_paths:
            raise ValueError("duplicate or invalid transfer entry")
        seen_ids.add(fid); seen_paths.add(_path_key(path))
        content = entry["content"]
        if deleted:
            if content is not None:
                raise ValueError("tombstone cannot contain file data")
            data = None
        else:
            total += size
            if total > MAX_BYTES or not isinstance(content, str) or len(content) > 4*((size+2)//3):
                raise ValueError("transfer package exceeds size limit")
            try:
                data = base64.b64decode(content, validate=True)
            except (ValueError, TypeError) as exc:
                raise ValueError("invalid transfer encoding") from exc
            if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("transfer content hash mismatch")
        result.append({"file_id": fid, "path": path, "sha256": digest, "size": size,
                       "revision": revision, "deleted": deleted, "data": data})
    return source, device, result


def _directory(root: Path, name: str, create=False) -> Path:
    current = root
    for bit in name.split("/") if name else []:
        current = current / bit
        try:
            st = current.lstat()
        except FileNotFoundError:
            if current.parent.is_dir() and any(_path_key(x.name) == _path_key(bit) for x in current.parent.iterdir()):
                raise ManifestConflict("destination directory spelling conflicts")
            if not create:
                continue
            current.mkdir(exist_ok=True)
            st = current.lstat()
        if not stat.S_ISDIR(st.st_mode) or getattr(st, "st_file_attributes", 0) & 0x400:
            raise ValueError("destination must not traverse a symlink or reparse point")
        if not current.resolve().is_relative_to(root):
            raise ValueError("destination escapes workspace")
    return current


def _candidate(root, relative):
    p = Path(relative)
    parent = _directory(root, p.parent.as_posix() if str(p.parent) != "." else "")
    # Validate an existing destination even if it is a broken symlink.
    dest = parent / p.name
    if dest.is_symlink() or dest.exists():
        _regular_file(root, relative)
    elif parent.is_dir() and any(_path_key(x.name) == _path_key(p.name) for x in parent.iterdir()):
        raise ManifestConflict("destination file spelling conflicts")
    return dest


def _matches(root, path, sha, size):
    try:
        return _hash_file(root, path) == (sha, size)
    except FileNotFoundError:
        return False


def _safe_new_file(root: Path, relative: str, data: bytes):
    part = Path(relative)
    parent = _directory(root, part.parent.as_posix() if str(part.parent) != "." else "", True)
    dest = parent / part.name
    tmp = parent / (".paperead-transfer-" + uuid.uuid4().hex + ".tmp")
    # Stage locally; hard-link the fully written temporary file without overwriting.
    # If the filesystem doesn't support an atomic no-clobber link, fail safely.
    created = False
    try:
        with tmp.open("xb") as stream:
            created = True
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        _directory(root, part.parent.as_posix() if str(part.parent) != "." else "")
        os.link(tmp, dest)
    finally:
        if created:
            tmp.unlink(missing_ok=True)


class WorkspaceTransfer:
    def __init__(self, manifests: WorkspaceManifestStore):
        self.manifests = manifests

    def export(self, project_id, root, workspace, cursor, paths, tombstones):
        root = Path(root).resolve(strict=True)
        if not paths and not tombstones or len(paths)+len(tombstones) > MAX_ENTRIES:
            raise ValueError("select 1-100 manifest entries")
        paths = [transfer_path(path) for path in paths]
        if len(set(_path_key(path) for path in paths)) != len(paths):
            raise ValueError("duplicate transfer paths")
        tombstones = [_identifier(file_id) for file_id in tombstones]
        if len(set(tombstones)) != len(tombstones):
            raise ValueError("duplicate transfer tombstones")
        # Require the existing explicit binding even before reading selected metadata.
        with closing(self.manifests._bound_connect()) as db:
            self.manifests._check(db, project_id, workspace, root, cursor)
        # No scan until all explicitly requested files fit the portable bundle bound.
        if sum(_regular_file(root, path).stat().st_size for path in paths) > MAX_BYTES:
            raise ValueError("transfer package exceeds 12 MiB")
        if paths:
            cursor = self.manifests.scan(project_id, root, workspace, cursor, paths)["cursor"]
        with closing(self.manifests._bound_connect()) as db:
            self.manifests._check(db, project_id, workspace, root, cursor)
            rows = [db.execute("SELECT * FROM files WHERE workspace_id=? AND path_key=?",
                               (workspace, _path_key(path))).fetchone() for path in paths]
            rows.extend(db.execute("SELECT * FROM files WHERE workspace_id=? AND file_id=? AND deleted=1",
                                   (workspace, file_id)).fetchone() for file_id in tombstones)
            if any(row is None for row in rows):
                raise ManifestConflict("untracked transfer entry")
            total, entries = 0, []
            for row in rows:
                content = None
                if not row["deleted"]:
                    path = _regular_file(root, row["path"])
                    with path.open("rb") as stream:
                        data = stream.read(MAX_BYTES+1)
                    total += len(data)
                    if total > MAX_BYTES or hashlib.sha256(data).hexdigest() != row["sha256"] or len(data) != row["size"]:
                        raise ManifestConflict("file changed while preparing transfer")
                    if _hash_file(root, row["path"]) != (row["sha256"], row["size"]):
                        raise ManifestConflict("file changed while preparing transfer")
                    content = base64.b64encode(data).decode("ascii")
                entries.append(_record(row) | {"content": content})
            payload = {"schema": 1, "workspace_id": workspace,
                       "device_id": db.execute("SELECT id FROM device").fetchone()[0], "entries": entries}
            validate_payload(payload)
            return payload

    def _incoming(self, db, workspace, source, device, entry):
        return db.execute("""SELECT * FROM incoming_transfer WHERE local_workspace=? AND
            source_workspace=? AND source_device=? AND source_file=?""",
                          (workspace, source, device, entry["file_id"])).fetchone()

    def _plan(self, db, workspace, root, source, device, entry):
        old = self._incoming(db, workspace, source, device, entry)
        if old and old["source_revision"] >= entry["revision"]:
            if old["source_revision"] == entry["revision"] and (
                old["sha256"] != entry["sha256"] or bool(old["deleted"]) != entry["deleted"]
                or old["source_path"] != entry["path"]):
                raise ManifestConflict("same upstream revision has different content")
            return "already_received", None, old
        if entry["deleted"]:
            return "tombstone", None, old
        relative = entry["path"]
        dest = _candidate(root, relative)
        tracked = db.execute("SELECT * FROM files WHERE workspace_id=? AND path_key=?",
                             (workspace, _path_key(relative))).fetchone()
        if dest.exists() and _matches(root, relative, entry["sha256"], entry["size"]) and (
                not tracked or tracked["path"] == relative):
            return "identical", relative, old
        if not dest.exists() and not tracked:
            return "new", relative, old
        # A different existing file is never replaced, even if no local edit was detected.
        original = Path(relative)
        for index in range(100):
            tail = f" (transfer {device[:8]}-{entry['file_id'][:8]}-r{entry['revision']}"
            tail += f"-{index}" if index else ""
            alternate = relative_path((original.parent / (original.stem[:100]+tail+")"+original.suffix)).as_posix())
            target = _candidate(root, alternate)
            tracked_alt = db.execute("SELECT * FROM files WHERE workspace_id=? AND path_key=?",
                                     (workspace, _path_key(alternate))).fetchone()
            if target.exists() and _matches(root, alternate, entry["sha256"], entry["size"]) and (
                    not tracked_alt or tracked_alt["path"] == alternate):
                return "conflict_copy", alternate, old
            if not target.exists() and not tracked_alt:
                return "conflict_copy", alternate, old
        raise ManifestConflict("no safe conflict copy destination")

    def receive(self, project_id, root, workspace, cursor, payload, *, apply=False):
        root = Path(root).resolve(strict=True)
        source, device, entries = validate_payload(payload)
        if source == workspace:
            raise ManifestConflict("cannot import into the source workspace")
        with closing(self.manifests._bound_connect()) as db, db:
            self.manifests._check(db, project_id, workspace, root, cursor)
            if apply:
                if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='incoming_transfer'").fetchone():
                    db.executescript(INCOMING)
                db.execute("BEGIN IMMEDIATE")
                self.manifests._check(db, project_id, workspace, root, cursor)
            else:
                # Preview is read-only. A temporary table only exists in this connection.
                if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='incoming_transfer'").fetchone():
                    db.executescript(INCOMING.replace("CREATE TABLE", "CREATE TEMP TABLE"))
            # Validate all destinations before any writes; recompute each plan while
            # applying because another entry may create a conflict-copy destination.
            [self._plan(db, workspace, root, source, device, entry) for entry in entries]
            plans = []
            seq = cursor
            for entry in entries:
                status, target, old = self._plan(db, workspace, root, source, device, entry)
                if not apply or status == "already_received":
                    plans.append({"path": entry["path"], "target": target, "status": status})
                    continue
                local_file = old["local_file"] if old else None
                if status == "tombstone" and local_file:
                    local = db.execute("SELECT * FROM files WHERE workspace_id=? AND file_id=?",
                                       (workspace, local_file)).fetchone()
                    # Keep local modifications and every physical file. The incoming
                    # tombstone still advances upstream revision to prevent replay.
                    if local and not local["deleted"]:
                        if local["sha256"] == old["sha256"] and _matches(root, local["path"], old["sha256"], local["size"]):
                            seq = self.manifests._write(db, workspace, local["path"], local["sha256"], local["size"],
                                                        True, local, seq+1)
                        else:
                            status = "tombstone_local_kept"
                elif target:
                    destination = _candidate(root, target)
                    if not destination.exists():
                        _safe_new_file(root, target, entry["data"])
                    if not _matches(root, target, entry["sha256"], entry["size"]):
                        raise ManifestConflict("destination changed during import")
                    previous = db.execute("SELECT * FROM files WHERE workspace_id=? AND path_key=?",
                                          (workspace, _path_key(target))).fetchone()
                    if previous and previous["path"] != target:
                        raise ManifestConflict("destination path collision")
                    if previous and previous["sha256"] == entry["sha256"] and previous["size"] == entry["size"] and not previous["deleted"]:
                        local_file = previous["file_id"]
                    else:
                        seq = self.manifests._write(db, workspace, target, entry["sha256"], entry["size"], False, previous, seq+1)
                        local_file = db.execute("SELECT file_id FROM files WHERE workspace_id=? AND path_key=?",
                                                (workspace, _path_key(target))).fetchone()[0]
                db.execute("""INSERT INTO incoming_transfer VALUES (?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(local_workspace,source_workspace,source_device,source_file) DO UPDATE SET
                  source_revision=excluded.source_revision,source_path=excluded.source_path,
                  sha256=excluded.sha256,deleted=excluded.deleted,local_file=excluded.local_file""",
                           (workspace, source, device, entry["file_id"], entry["revision"], entry["path"],
                            entry["sha256"], entry["deleted"], local_file))
                plans.append({"path": entry["path"], "target": target, "status": status})
            if apply:
                db.execute("UPDATE bindings SET cursor=? WHERE workspace_id=?", (seq, workspace))
            return {"cursor": seq, "entries": plans, "applied": apply}
