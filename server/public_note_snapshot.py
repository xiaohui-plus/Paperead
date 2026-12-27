"""Read-only persistent snapshot of the curated, licensed public Paper Notes corpus."""
from __future__ import annotations
import hashlib
import json
import re
import sqlite3
import zlib
from pathlib import Path
from urllib.parse import quote
from paperead.notes_import import NOTE_LICENSE, NOTE_ORIGIN, NOTE_SOURCE, parse_note_text

SCHEMA_VERSION = 1
MAX_PAYLOAD_BYTES = 1024 * 1024
SNAPSHOT_NAME = "public-notes-v1.sqlite3"
CJK = re.compile(r"[\u4e00-\u9fff]")
PATH_RE = re.compile(r"^docs/[A-Z]{2,8}\d{4}/[a-z0-9_-]{1,72}/[^/\\:\x00-\x1f]{1,220}\.md$")
LICENSE = {"source": NOTE_SOURCE, "license": NOTE_LICENSE,
           "license_url": "https://creativecommons.org/licenses/by-nc-sa/4.0/",
           "origin": NOTE_ORIGIN,
           "attribution": "Paper Notes / zhaoyang97 and M0rtzz repository contributors",
           "changes": "Markdown parsed to structured reading blocks; metadata and short excerpts; no claim of authorship.",
           "noncommercial": True}


def valid_path(path: str) -> bool:
    return isinstance(path, str) and len(path) <= 256 and bool(PATH_RE.fullmatch(path)) and ".." not in path and not path.endswith("/index.md")


def clean_excerpt(text: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)|https?://\S+|<[^>]+>", "", text)
    text = re.sub(r"\[([^]]+)\]\([^)]*\)", r"\1", text)
    return " ".join(text.replace("**", "").split())[:400]


def authored_summary(result: dict) -> str:
    """Prefer the existing authored Chinese synopsis; never fabricate translations."""
    description = clean_excerpt(str(result.get("description") or ""))
    if CJK.search(description):
        return description
    one = clean_excerpt(str(result.get("sections", {}).get("oneliner") or ""))
    if CJK.search(one):
        return one
    for part in result.get("blocks", []):
        if part.get("kind") == "para":
            text = clean_excerpt(str(part.get("text") or ""))
            if len(CJK.findall(text)) >= 8:
                return text
    return description or one or next((clean_excerpt(str(b.get("text") or "")) for b in result.get("blocks", []) if b.get("kind") == "para" and len(str(b.get("text") or "")) >= 20), "")


def build_payload(path: str, raw: str, revision: str) -> tuple[str, str, bytes, int]:
    if not valid_path(path):
        raise ValueError("invalid curated public path")
    rel = path[len("docs/"):]
    note = parse_note_text(raw, rel).to_dict()
    if not note.get("blocks"):
        raise ValueError("no reading blocks")
    synopsis = authored_summary(note)
    title = str(note.get("title") or "")[:500]
    note.update(LICENSE)
    note.update({"id": "n_" + hashlib.sha1(rel.encode("utf-8")).hexdigest()[:12],
                 "source_url": NOTE_ORIGIN + "/blob/" + revision + "/" + quote(path, safe="/"),
                 "source_revision": revision, "paper_id": None, "description": synopsis})
    data = json.dumps(note, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(data) > MAX_PAYLOAD_BYTES:
        raise ValueError("parsed public note too large")
    return synopsis, title, zlib.compress(data, level=3), len(data)


class PublicNoteSnapshot:
    def __init__(self, data: Path):
        self.path = Path(data) / SNAPSHOT_NAME

    def _connect(self):
        if not self.path.is_file():
            return None
        conn = sqlite3.connect(self.path.absolute().as_uri() + "?mode=ro&immutable=1", uri=True, timeout=0.15)
        conn.execute("PRAGMA query_only=ON")
        conn.execute("PRAGMA cache_size=-1024")
        return conn

    def summaries(self, paths: list[str]) -> dict[str, tuple[str, str]]:
        wanted = list(dict.fromkeys(p for p in paths if valid_path(p)))[:200]
        if not wanted:
            return {}
        conn = None
        try:
            conn = self._connect()
            if conn is None:
                return {}
            entries = conn.execute("SELECT path, description, title FROM notes WHERE path IN (" + ",".join("?" for _ in wanted) + ")", wanted)
            return {path: (description, title) for path, description, title in entries}
        except (sqlite3.Error, OSError):
            return {}
        finally:
            if conn is not None:
                conn.close()

    def note(self, path: str) -> dict | None:
        if not valid_path(path):
            return None
        conn = None
        try:
            conn = self._connect()
            if conn is None:
                return None
            row = conn.execute("SELECT body, body_size FROM notes WHERE path=?", (path,)).fetchone()
            if row is None:
                return None
            body, size = row
            if not isinstance(size, int) or size <= 0 or size > MAX_PAYLOAD_BYTES:
                return None
            decoder = zlib.decompressobj()
            data = decoder.decompress(body, MAX_PAYLOAD_BYTES + 1)
            if len(data) != size or not decoder.eof or decoder.unused_data:
                return None
            value = json.loads(data)
            if not isinstance(value, dict) or value.get("license") != NOTE_LICENSE or not value.get("blocks"):
                return None
            return value
        except (sqlite3.Error, OSError, ValueError, zlib.error):
            return None
        finally:
            if conn is not None:
                conn.close()

    def info(self) -> dict:
        conn = None
        try:
            conn = self._connect()
            if conn is None:
                return {"snapshot_ready": False, "snapshot_count": 0, "snapshot_chinese": 0}
            raw = dict(conn.execute("SELECT key,value FROM meta"))
            return {"snapshot_ready": raw.get("schema") == str(SCHEMA_VERSION),
                    "snapshot_count": int(raw["count"]),
                    "snapshot_chinese": int(raw["chinese_descriptions"]),
                    "snapshot_descriptions": int(raw["descriptions"]),
                    "snapshot_revision": raw["revision"]}
        except (sqlite3.Error, OSError, ValueError, KeyError):
            return {"snapshot_ready": False, "snapshot_count": 0, "snapshot_chinese": 0}
        finally:
            if conn is not None:
                conn.close()
