"""Build an exact title -> public PDF URL index from official metadata records.

Input: JSON array of {conference,title,url} rows exported from publisher metadata,
ACL Anthology official yearly collection XML, or ECVA official proceedings HTML.
No network calls, no fuzzy matching, and ambiguous title matches are dropped.
"""
import argparse
import json
import sys
import re
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from urllib.parse import urljoin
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


class ECVAProceedings(HTMLParser):
    """Link an official ECVA paper title to the explicit main PDF in its entry."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.title = []
        self.year = None
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "dt":
            self.title, self.year = [], None
            self.in_title = "ptitle" in attrs.get("class", "").split()
            return
        if tag != "a":
            return
        href = attrs.get("href", "")
        if self.in_title:
            match = re.fullmatch(r"papers/eccv_(\d{4})/papers_ECCV/html/[A-Za-z0-9_.-]+\.php", href)
            if match:
                self.year = match[1]
        elif self.year and re.fullmatch(r"papers/eccv_" + self.year +
                                      r"/papers_ECCV/papers/\d+\.pdf", href):
            title = " ".join("".join(self.title).split())
            if title:
                self.rows.append({"conference": "ECCV" + self.year, "title": title,
                                  "url": urljoin("https://www.ecva.net/", href)})

    def handle_data(self, data):
        if self.in_title:
            self.title.append(data)

    def handle_endtag(self, tag):
        if tag == "dt":
            self.in_title = False


def ecva_html_rows(path):
    parser = ECVAProceedings()
    parser.feed(path.read_text(encoding="utf-8"))
    return parser.rows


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
        if path.suffix.lower() == ".html":
            rows.extend(ecva_html_rows(path))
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
