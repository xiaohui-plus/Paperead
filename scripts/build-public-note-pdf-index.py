"""Build an exact title -> public PDF URL index from official metadata records.

Input: JSON array of {conference,title,url} rows exported from publisher metadata.
No network calls, no fuzzy matching, and ambiguous title matches are dropped.
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.public_note_pdf import CONFERENCES, INDEX_BYTES, normalize_public_url, title_key


def build(rows):
    index = {}
    ambiguous = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        conference = str(row.get("conference", "")).replace(" ", "").upper()
        key = title_key(str(row.get("title", "")))
        url = normalize_public_url(str(row.get("url", "")))
        if conference not in CONFERENCES or not key or len(key) > 500 or not url:
            continue
        bucket = index.setdefault(conference, {})
        previous = bucket.get(key)
        if previous is not None and previous != [url]:
            ambiguous.add((conference, key))
        bucket[key] = [url]
    for conference, key in ambiguous:
        index[conference].pop(key, None)
    return index


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="+")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    rows = []
    for path in args.source:
        if path.stat().st_size > 64 * 1024 * 1024:
            parser.error(f"metadata too large: {path}")
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            parser.error(f"expected array: {path}")
        rows.extend(data)
    index = build(rows)
    payload = json.dumps(index, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if len(payload.encode("utf-8")) > INDEX_BYTES:
        parser.error("index exceeds relay limit")
    args.output.write_text(payload,encoding="utf-8")
    print({conference:len(items) for conference,items in index.items()})
