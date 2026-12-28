"""Resolve article links from curated bibliographic headers, shared by desktop and public services."""
from __future__ import annotations
import re
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse

_LINK_RE = re.compile(r"\[([^\]]*)\]\((https?://[^)\s]+)\)")
_BARE_URL_RE = re.compile(r"https?://[^\s<>\[\]()\x22\x27]+", re.I)
_ARXIV_ID_RE = re.compile(r"(?:\b(?:arxiv(?:\s*id)?)\s*(?:\*\*)?\s*[:：]?\s*(?:\*\*)?\s*|\barxiv:)(?:\[)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)", re.I)
_PDF_HOSTS = {"openaccess.thecvf.com", "arxiv.org", "export.arxiv.org", "openreview.net", "proceedings.neurips.cc", "papers.nips.cc", "aclanthology.org", "proceedings.mlr.press", "jmlr.org", "www.jmlr.org", "www.ecva.net", "ecva.net"}


def _to_pdf_url(url: str) -> str | None:
    """Normalize known academic source links; never proxy arbitrary note URLs."""
    try:
        parsed = urlparse(url.rstrip(".,;，。；"))
        host = (parsed.hostname or "").lower()
        port = parsed.port
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or host not in _PDF_HOSTS or parsed.username or parsed.password:
        return None
    if port not in (None, 80, 443):
        return None
    path = parsed.path
    if host in {"arxiv.org", "export.arxiv.org"}:
        match = re.fullmatch(r"/(?:abs|pdf|html)/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)(?:\.pdf)?/?", path, re.I)
        if match:
            return f"https://arxiv.org/pdf/{match.group(1)}"
    if host == "openreview.net" and path in ("/forum", "/pdf"):
        ident = parse_qs(parsed.query).get("id", [""])[0]
        if re.fullmatch(r"[A-Za-z0-9_-]{1,80}", ident):
            return "https://openreview.net/pdf?" + urlencode({"id": ident})
    if host == "openaccess.thecvf.com" and "/html/" in path and path.endswith(".html"):
        path = path.replace("/html/", "/papers/")[:-5] + ".pdf"
    if host == "aclanthology.org" and re.fullmatch(r"/[A-Za-z0-9_.-]+/?", path) and not path.endswith(".pdf"):
        path = path.rstrip("/") + ".pdf"
    if host == "proceedings.mlr.press":
        match = re.fullmatch(r"/(v\d+)/([A-Za-z0-9_-]+)\.html", path)
        if match:
            volume, ident = match.groups()
            return f"https://{host}/{volume}/{ident}/{ident}.pdf"
    if path.lower().endswith(".pdf"):
        return f"https://{host}{path}" + (f"?{parsed.query}" if parsed.query else "")
    return None


def _candidate_urls(blocks: list[dict[str, Any]], normalize=_to_pdf_url) -> list[str]:
    """Prefer the note's own bibliographic header, not cited papers in its prose."""
    found: list[tuple[int, str]] = []
    header = True
    for block in blocks:
        text = str(block.get("text") or "")
        if block.get("kind") == "heading":
            # Some conferences put these fields under a dedicated metadata heading.
            # Never reopen a generic methods/reference section to look for citations.
            header = bool(re.fullmatch(r"(?:论文(?:基本)?信息|文献信息|文章信息|基本信息|论文链接|原文链接|paper information|paper details|metadata|bibliographic information)\s*[:：]?", text.strip(), re.I))
            continue
        if not header:
            # A reference in the method/evaluation section is not this paper.
            continue
        for label, url in _LINK_RE.findall(text):
            score = 10 + (5 if re.search(r"论文|原文|arxiv|pdf|paper", label, re.I) else 0)
            normalized = normalize(url)
            if normalized:
                found.append((score, normalized))
        for url in _BARE_URL_RE.findall(text):
            normalized = normalize(url)
            if normalized:
                found.append((8, normalized))
        for ident in _ARXIV_ID_RE.findall(text):
            found.append((20, "https://arxiv.org/pdf/" + ident))
    found.sort(key=lambda item: item[0], reverse=True)
    return list(dict.fromkeys(url for _, url in found))
