"""Opt-in local workspace manifests; no networking or file writes to workspace roots."""
from __future__ import annotations

import hashlib
import os
import sqlite3
import stat
import unicodedata
import uuid
from contextlib import closing
from pathlib import Path, PurePosixPath

SCHEMA = """
CREATE TABLE IF NOT EXISTS device (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS bindings (
    workspace_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, root TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, cursor INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS active_project ON bindings(project_id) WHERE active=1;
CREATE TABLE IF NOT EXISTS files (
    workspace_id TEXT NOT NULL, file_id TEXT NOT NULL, path TEXT NOT NULL, path_key TEXT NOT NULL,
    sha256 TEXT NOT NULL, size INTEGER NOT NULL, revision INTEGER NOT NULL,
    deleted INTEGER NOT NULL, PRIMARY KEY(workspace_id,file_id),
    UNIQUE(workspace_id,path_key)
);
CREATE TABLE IF NOT EXISTS changes (
    workspace_id TEXT NOT NULL, seq INTEGER NOT NULL, file_id TEXT NOT NULL,
    path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
    revision INTEGER NOT NULL, deleted INTEGER NOT NULL,
    PRIMARY KEY(workspace_id,seq)
);
"""
MAX_FILE = 200 * 1024 * 1024
MAX_BATCH = 500 * 1024 * 1024
MAX_PATHS = 100
BLOCKED = {"node_modules", "vendor", "__pycache__", "dist", "build", "target",
           "credentials", "secrets", "private", "venv", "cache", "id_rsa", "id_ed25519"}
SENSITIVE_EXT = {".pem", ".key", ".pfx", ".p12", ".kdbx", ".jks", ".env", ".crt", ".cer"}


class ManifestConflict(ValueError):
    """A stale cursor or changed workspace binding; no updates committed."""


def _id() -> str:
    return uuid.uuid4().hex


def _path_key(raw: str) -> str:
    return unicodedata.normalize("NFC", raw).casefold()


def relative_path(raw: str) -> str:
    # Reject even Windows path tricks when running on other OSes.
    if not raw or len(raw) > 2048 or "\\" in raw or ":" in raw or "\x00" in raw:
        raise ValueError("invalid relative path")
    bits = raw.split("/")
    if any(not bit or bit in {".", ".."} or bit.startswith(".") or
           bit.lower() in BLOCKED or bit.endswith((".", " ")) or
           any(c in bit for c in '<>"|?*') or any(ord(c) < 32 for c in bit) or
           bit.split(".")[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1,10)), *(f"LPT{i}" for i in range(1,10))} or
           PurePosixPath(bit).suffix.lower() in SENSITIVE_EXT or
           bit.lower().startswith(("credentials.", "secrets.", "id_rsa.", "id_ed25519."))
           for bit in bits):
        raise ValueError("excluded or invalid relative path")
    return "/".join(bits)


def _regular_file(root: Path, relative: str) -> Path:
    path = root
    for bit in relative.split("/"):
        path /= bit
        st = path.lstat()
        if stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & 0x400:
            raise ValueError("symlink or reparse point not allowed")
    if not stat.S_ISREG(st.st_mode):
        raise ValueError("not a regular file")
    if not path.resolve().is_relative_to(root):
        raise ValueError("path escapes workspace")
    return path


def _hash_file(root: Path, relative: str) -> tuple[str, int]:
    path = _regular_file(root, relative)
    before = path.stat()
    if before.st_size > MAX_FILE:
        raise ValueError("file size exceeds manifest limit")
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
            raise ManifestConflict("file changed during scan")
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            size += len(chunk)
            if size > MAX_FILE:
                raise ValueError("file size exceeds manifest limit")
            digest.update(chunk)
        after = os.fstat(stream.fileno())
    current = _regular_file(root, relative).stat()
    fingerprint = lambda item: (item.st_dev, item.st_ino, item.st_size, item.st_mtime_ns)
    if fingerprint(before) != fingerprint(after) or fingerprint(after) != fingerprint(current) or size != after.st_size:
        raise ManifestConflict("file changed during scan")
    return digest.hexdigest(), size


def _record(row: sqlite3.Row) -> dict:
    return {key: row[key] for key in ("file_id", "path", "sha256", "size", "revision")} | {
        "deleted": bool(row["deleted"])
    }


class WorkspaceManifestStore:
    """Metadata DB outside user workspaces. Binding and selection are explicit."""
    def __init__(self, path: Path):
        self.path = Path(path)

    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.executescript(SCHEMA)
        return db

    @staticmethod
    def _active(db, project_id):
        return db.execute("SELECT * FROM bindings WHERE project_id=? AND active=1", (project_id,)).fetchone()

    @staticmethod
    def _check(db, project_id, workspace_id, root, cursor=None):
        binding = WorkspaceManifestStore._active(db, project_id)
        if not binding or binding["workspace_id"] != workspace_id:
            raise ManifestConflict("workspace is not the active binding")
        if binding["root"] != str(root):
            raise ManifestConflict("workspace root changed; explicitly bind a new workspace")
        if cursor is not None and binding["cursor"] != cursor:
            raise ManifestConflict("stale manifest cursor")
        return binding

    def status(self, project_id: str, root: Path) -> dict:
        if not self.path.exists():
            return {"enabled": False, "schema": 1}
        with closing(self._connect()) as db:
            binding = self._active(db, project_id)
            if not binding:
                return {"enabled": False, "schema": 1}
            return {"enabled": True, "schema": 1, "workspace_id": binding["workspace_id"],
                    "cursor": binding["cursor"], "root_changed": binding["root"] != str(root),
                    "device_id": db.execute("SELECT id FROM device").fetchone()[0]}

    def bind(self, project_id: str, root: Path, *, replace: str | None = None) -> dict:
        root = Path(root).resolve(strict=True)
        if not root.is_dir() or root.parent == root:
            raise ValueError("invalid workspace root")
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            current = self._active(db, project_id)
            if current:
                if current["root"] == str(root):
                    return {"workspace_id": current["workspace_id"], "cursor": current["cursor"]}
                if replace != current["workspace_id"]:
                    raise ManifestConflict("explicit replacement of old workspace binding required")
                db.execute("UPDATE bindings SET active=0 WHERE workspace_id=?", (replace,))
            elif replace is not None:
                raise ManifestConflict("no active workspace to replace")
            if not db.execute("SELECT 1 FROM device").fetchone():
                db.execute("INSERT INTO device VALUES (?)", (_id(),))
            workspace_id = _id()
            db.execute("INSERT INTO bindings(workspace_id,project_id,root) VALUES (?,?,?)",
                       (workspace_id, project_id, str(root)))
            return {"workspace_id": workspace_id, "cursor": 0}

    def _bound_connect(self):
        if not self.path.exists():
            raise ManifestConflict("workspace has not been explicitly bound")
        return self._connect()

    def _write(self, db, workspace, path, sha, size, deleted, previous, seq):
        file_id = previous["file_id"] if previous else _id()
        revision = previous["revision"] + 1 if previous else 1
        db.execute("""INSERT INTO files VALUES (?,?,?,?,?,?,?,?)
                    ON CONFLICT(workspace_id,file_id) DO UPDATE SET
                    path=excluded.path,path_key=excluded.path_key,sha256=excluded.sha256,size=excluded.size,revision=excluded.revision,deleted=excluded.deleted""",
                   (workspace, file_id, path, _path_key(path), sha, size, revision, deleted))
        db.execute("INSERT INTO changes VALUES (?,?,?,?,?,?,?,?)",
                   (workspace, seq, file_id, path, sha, size, revision, deleted))
        return seq

    def scan(self, project_id, root: Path, workspace_id, cursor, paths: list[str]) -> dict:
        root = Path(root).resolve(strict=True)
        if not paths or len(paths) > MAX_PATHS:
            raise ValueError("select 1-100 files")
        paths = [relative_path(path) for path in paths]
        if len(set(_path_key(path) for path in paths)) != len(paths):
            raise ValueError("duplicate paths")
        with closing(self._bound_connect()) as db:
            self._check(db, project_id, workspace_id, root, cursor)
        found = []
        total = 0
        for path in paths:
            sha, size = _hash_file(root, path)
            total += size
            if total > MAX_BATCH:
                raise ValueError("selected files exceed manifest batch limit")
            found.append((path, sha, size))
        with closing(self._bound_connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._check(db, project_id, workspace_id, root, cursor)
            seq = cursor
            for path, sha, size in found:
                previous = db.execute("SELECT * FROM files WHERE workspace_id=? AND path_key=?",
                                      (workspace_id, _path_key(path))).fetchone()
                if previous and previous["path"] != path:
                    raise ManifestConflict("path conflicts with existing case or Unicode spelling")
                if previous and previous["sha256"] == sha and previous["size"] == size and not previous["deleted"]:
                    continue
                seq = self._write(db, workspace_id, path, sha, size, False, previous, seq+1)
            db.execute("UPDATE bindings SET cursor=? WHERE workspace_id=?", (seq, workspace_id))
            return {"workspace_id": workspace_id, "cursor": seq, "changed": seq-cursor}

    def tombstone(self, project_id, root: Path, workspace_id, cursor, file_id, revision) -> dict:
        """Explicit manifest-only deletion; never modifies the source file."""
        root = Path(root).resolve(strict=True)
        with closing(self._bound_connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._check(db, project_id, workspace_id, root, cursor)
            row = db.execute("SELECT * FROM files WHERE workspace_id=? AND file_id=?",
                             (workspace_id, file_id)).fetchone()
            if not row or row["revision"] != revision:
                raise ManifestConflict("unknown or stale file revision")
            if row["deleted"]:
                return {"workspace_id": workspace_id, "cursor": cursor, "changed": 0}
            seq = self._write(db, workspace_id, row["path"], row["sha256"], row["size"], True, row, cursor+1)
            db.execute("UPDATE bindings SET cursor=? WHERE workspace_id=?", (seq, workspace_id))
            return {"workspace_id": workspace_id, "cursor": seq, "changed": 1}

    def rename(self, project_id, root: Path, workspace_id, cursor, file_id, revision, target) -> dict:
        """Update metadata after an explicit local rename; don't rename source files."""
        root = Path(root).resolve(strict=True)
        target = relative_path(target)
        with closing(self._bound_connect()) as db:
            self._check(db, project_id, workspace_id, root, cursor)
        sha, size = _hash_file(root, target)
        with closing(self._bound_connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self._check(db, project_id, workspace_id, root, cursor)
            previous = db.execute("SELECT * FROM files WHERE workspace_id=? AND file_id=?",
                                  (workspace_id, file_id)).fetchone()
            if not previous or previous["deleted"] or previous["revision"] != revision:
                raise ManifestConflict("unknown or stale file revision")
            if not (previous["sha256"] == sha and previous["size"] == size):
                raise ManifestConflict("target differs; select the new file separately")
            if previous["path"] == target:
                return {"workspace_id": workspace_id, "cursor": cursor, "changed": 0}
            collision = db.execute("SELECT file_id FROM files WHERE workspace_id=? AND path_key=?",
                                   (workspace_id, _path_key(target))).fetchone()
            if collision and collision["file_id"] != file_id:
                raise ManifestConflict("target path is already tracked")
            # Require an actual rename, not silently treat a duplicate as the old file.
            if _path_key(previous["path"]) != _path_key(target) and (root / previous["path"]).exists():
                raise ManifestConflict("old source still exists")
            seq = self._write(db, workspace_id, target, sha, size, False, previous, cursor+1)
            db.execute("UPDATE bindings SET cursor=? WHERE workspace_id=?", (seq, workspace_id))
            return {"workspace_id": workspace_id, "cursor": seq, "changed": 1}

    def changes(self, project_id, root, workspace_id, after=0, limit=100) -> dict:
        if after < 0 or not 1 <= limit <= 100:
            raise ValueError("invalid cursor or page limit")
        with closing(self._bound_connect()) as db:
            binding = self._check(db, project_id, workspace_id, Path(root).resolve(strict=True))
            if after > binding["cursor"]:
                raise ManifestConflict("cursor ahead of workspace")
            rows = db.execute("""SELECT * FROM changes WHERE workspace_id=? AND seq>?
                               AND seq<=? ORDER BY seq LIMIT ?""",
                              (workspace_id, after, binding["cursor"], limit)).fetchall()
            return {"schema": 1, "workspace_id": workspace_id, "cursor": binding["cursor"],
                    "next_cursor": rows[-1]["seq"] if rows else after,
                    "changes": [_record(row) | {"seq": row["seq"]} for row in rows]}

    def compare(self, project_id, root, workspace_id, file_id, base_revision) -> dict:
        """Read-only conflict preflight for future encrypted transport."""
        with closing(self._bound_connect()) as db:
            self._check(db, project_id, workspace_id, Path(root).resolve(strict=True))
            row = db.execute("SELECT * FROM files WHERE workspace_id=? AND file_id=?",
                             (workspace_id, file_id)).fetchone()
            revision = row["revision"] if row else 0
            return {"status": "match" if revision == base_revision else "conflict",
                    "local": _record(row) if row else None}
