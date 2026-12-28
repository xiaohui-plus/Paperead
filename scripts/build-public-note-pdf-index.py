"""Build an exact title -> public PDF URL index from official metadata records.

Input: JSON array of {conference,title,url} rows exported from publisher metadata,
or ACL Anthology official yearly collection XML.
No network calls, no fuzzy matching, and ambiguous title matches are dropped.
"""
import argparse
import json
import sys
import re
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.public_note_pdf import CONFERENCES, INDEX_BYTES, normalize_public_url, title_key


def acl_xml_rows(path):
    """ACL Anthology's official yearly collection XML, with explicit PDF metadata."""
    root = ET.parse(path).getroot()
    match = re.fullmatch(r"(\d{4})\.acl", root.attrib.get("id", ""))
    if root.tag != "collection" or not match:
        raise ValueError("not an ACL yearly collection")
    year = match[1]
    for volume in root.findall("volume"):
        vid = volume.attrib.get("id", "")
        if not re.fullmatch(r"[a-z0-9-]+", vid):
            continue
        for paper in volume.findall("paper"):
            pid = paper.attrib.get("id", "")
            title = paper.find("title")
            if (not pid.isdigit() or pid == "0" or paper.find("pdf") is None
                    or title is None):
                continue
            yield {"conference": "ACL" + year, "title": "".join(title.itertext()),
                   "url": f"https://aclanthology.org/{year}.acl-{vid}.{pid}.pdf"}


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
        if path.suffix.lower() == ".xml":
            rows.extend(acl_xml_rows(path))
            continue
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
