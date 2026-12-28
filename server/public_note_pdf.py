"""Bounded, on-demand relay for publicly readable academic PDFs. No archive or user library."""
from __future__ import annotations

import asyncio
import json
import ipaddress
import socket
import re
import time
import unicodedata
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import HTTPException
from starlette.background import BackgroundTask
from starlette.responses import StreamingResponse
from server.note_pdf_links import _PDF_HOSTS, _candidate_urls, _to_pdf_url

MAX_BYTES = 64 * 1024 * 1024
MAX_SECONDS = 900
HOSTS = _PDF_HOSTS | {"proceedings.iclr.cc", "ojs.aaai.org", "raw.githubusercontent.com"}
SLOTS = asyncio.Semaphore(2)
NEXT_REQUEST: dict[str, float] = {}
REDIRECTS = {301, 302, 303, 307, 308}
INDEX = "iclr-2026-pdf-index.json"
MULTI_INDEX = "public-note-pdf-index-v1.json"
INDEX_BYTES = 16 * 1024 * 1024
CONFERENCES = {"AAAI2026", "ACL2025", "ACL2026", "CVPR2025", "CVPR2026", "ECCV2024", "ECCV2026", "ICCV2025", "ICLR2026", "ICML2025", "ICML2026"}
ICLR_PATH = re.compile(r"/paper_files/paper/2026/file/[a-f0-9]{32}-Paper-Conference\.pdf")


def title_key(title: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", title).casefold().split())


def normalize_public_url(url: str) -> str | None:
    direct = url.rstrip(".,;")
    # Public-only publisher routes must not expand the desktop's more general
    # redirect allowlist, especially for shared infrastructure such as GitHub.
    if allowed(direct):
        return direct
    normalized = _to_pdf_url(url)
    return normalized if normalized and allowed(normalized) else None


def official_candidates(note: dict, directory: Path) -> list[str]:
    urls = _candidate_urls(note.get("blocks") or [], normalize=normalize_public_url)
    conference = str(note.get("conference", "")).replace(" ", "").upper()
    key = title_key(str(note.get("title") or ""))
    # Each entry is scoped to its exact conference and exact normalized title.
    # The optional metadata-only index is generated offline from official sources.
    if conference in CONFERENCES and key:
        file = directory / MULTI_INDEX
        try:
            if file.stat().st_size <= INDEX_BYTES:
                rows = json.loads(file.read_text(encoding="utf-8"))
                candidates = rows.get(conference, {}).get(key, [])
                if isinstance(candidates, list):
                    urls = [url for url in candidates[:3] if isinstance(url, str) and allowed(url)] + urls
        except (OSError, ValueError, AttributeError):
            pass
    # Exact title matches in the actual official proceedings metadata, never
    # guessed hashes or fuzzy title searches. Prefer the camera-ready version.
    if conference == "ICLR2026":
        file = directory / INDEX
        try:
            if file.stat().st_size <= 4 * 1024 * 1024:
                path = json.loads(file.read_text(encoding="utf-8")).get(title_key(str(note.get("title") or "")))
                if isinstance(path, str) and ICLR_PATH.fullmatch(path):
                    urls.insert(0, "https://proceedings.iclr.cc" + path)
        except (OSError, ValueError, AttributeError):
            pass
    expanded = []
    for url in urls:
        expanded.append(url)
        # PMLR hosts recent proceedings in its official mlresearch repo.
        # Try the conventional proceedings link first, then the official asset.
        match = re.fullmatch(r"https://proceedings\.mlr\.press/(v\d+)/([A-Za-z0-9_-]+)/\2\.pdf", url)
        if match:
            volume, ident = match.groups()
            expanded.append(f"https://raw.githubusercontent.com/mlresearch/{volume}/main/assets/{ident}/{ident}.pdf")
    return list(dict.fromkeys(url for url in expanded if allowed(url)))[:3]


def allowed(url: str) -> bool:
    """Allow only publication PDF paths, never arbitrary publisher endpoints."""
    try:
        p = urlsplit(url)
        if (p.scheme != "https" or p.hostname not in HOSTS or p.port not in (None, 443)
                or p.username or p.password or p.fragment or len(url) > 2048
                or any(ord(ch) < 33 or ch == "\\" for ch in url)
                or "%" in p.path or ".." in p.path.split("/")):
            return False
        host, path = p.hostname, p.path
        if host == "openreview.net":
            return path == "/pdf" and bool(re.fullmatch(r"id=[A-Za-z0-9_-]{1,80}", p.query))
        if p.query:
            return False
        if host == "proceedings.iclr.cc":
            return bool(ICLR_PATH.fullmatch(path))
        if host in {"arxiv.org", "export.arxiv.org"}:
            return bool(re.fullmatch(r"/pdf/(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?(?:\.pdf)?/?", path, re.I))
        if host == "aclanthology.org":
            return bool(re.fullmatch(r"/[A-Za-z0-9_.-]+\.pdf", path))
        if host == "openaccess.thecvf.com":
            return bool(re.fullmatch(r"/content(?:_[A-Za-z0-9]+)?(?:/[A-Za-z0-9_-]+)*/papers/[A-Za-z0-9_.-]+\.pdf", path))
        if host == "raw.githubusercontent.com":
            # PMLR's own official proceedings repository, not arbitrary GitHub files.
            return bool(re.fullmatch(r"/mlresearch/v\d+/main/assets/([A-Za-z0-9_-]+)/\1\.pdf", path))
        if host == "proceedings.mlr.press":
            return bool(re.fullmatch(r"/v\d+/(?:[A-Za-z0-9_-]+/)?[A-Za-z0-9_.-]+\.pdf", path))
        if host in {"ecva.net", "www.ecva.net"}:
            return bool(re.fullmatch(r"/papers/eccv_\d{4}/[A-Za-z0-9_/-]+/[A-Za-z0-9_.-]+\.pdf", path))
        if host == "ojs.aaai.org":
            return bool(re.fullmatch(r"/index\.php/AAAI/article/download/\d+/\d+(?:/\d+)?/?", path))
        if host in {"proceedings.neurips.cc", "papers.nips.cc"}:
            return bool(re.fullmatch(r"/paper(?:_files)?/(?:paper/)?\d{4}/(?:file|hash)/[a-f0-9]+(?:-[A-Za-z-]+)?\.pdf", path))
        if host in {"jmlr.org", "www.jmlr.org"}:
            return bool(re.fullmatch(r"/papers/(?:volume\d+/)?[A-Za-z0-9_./-]+\.pdf", path))
        return False
    except ValueError:
        return False


async def resolve_public_ip(host: str) -> str:
    # Reject mixed public/private answers; connect to the verified numeric
    # address rather than resolving the hostname a second time (DNS rebinding).
    records = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(
        host, 443, type=socket.SOCK_STREAM), timeout=5)
    addresses = [ipaddress.ip_address(row[4][0]) for row in records]
    if not addresses or any(not ip.is_global or ip.is_multicast or ip.is_reserved
                            or ip.is_loopback or ip.is_link_local for ip in addresses):
        raise HTTPException(502, "原文地址解析异常。")
    return str(next((ip for ip in addresses if ip.version == 4), addresses[0]))


class PublicPDFTransport(httpx.AsyncHTTPTransport):
    def __init__(self):
        # IP-based pool keys could otherwise reuse a connection for two
        # different hosts sharing an address. Disable persistent connections.
        super().__init__(trust_env=False, limits=httpx.Limits(max_keepalive_connections=0))

    async def handle_async_request(self, request):
        if not allowed(str(request.url)):
            raise HTTPException(502, "原文地址不受支持。")
        host = request.url.host
        address = await resolve_public_ip(host)
        # httpcore honors sni_hostname for TLS certificate hostname validation.
        # Preserve the original Host header; only TCP destination is numeric.
        request.extensions["sni_hostname"] = host
        request.headers["Host"] = host
        pinned = httpx.Request(request.method, request.url.copy_with(host=address),
            headers=request.headers, stream=request.stream, extensions=request.extensions)
        return await super().handle_async_request(pinned)


async def open_pdf(client: httpx.AsyncClient, url: str):
    """Validate every redirect and pre-read the PDF signature before returning."""
    for _ in range(4):
        if not allowed(url):
            raise HTTPException(502, "原文地址不受支持。")
        host = urlsplit(url).hostname
        now = time.monotonic()
        # Respect publisher limits. A busy host does not gain unbounded queued work.
        wait = max(0, NEXT_REQUEST.get(host, 0) - now)
        if wait > 5:
            raise HTTPException(429, "原文来源暂时繁忙，请稍后重试。")
        NEXT_REQUEST[host] = now + wait + (3 if host == "arxiv.org" else 1)
        await asyncio.sleep(wait)
        request = client.build_request("GET", url)
        request.headers.pop("cookie", None)
        request.headers.pop("authorization", None)
        response = await client.send(request, stream=True)
        try:
            if response.status_code in REDIRECTS:
                url = urljoin(url, response.headers.get("location", ""))
                await response.aclose()
                continue
            if response.status_code in (401, 403, 404):
                raise HTTPException(404, "此来源未提供公开 PDF。")
            if response.status_code == 429:
                NEXT_REQUEST[host] = time.monotonic() + 60
                raise HTTPException(429, "原文来源正在限流，请稍后重试。")
            if response.status_code != 200 or response.headers.get("content-encoding", "identity").lower() != "identity":
                raise HTTPException(502, "原文来源暂时不可用。")
            size = response.headers.get("content-length")
            try:
                length = int(size) if size else None
            except ValueError:
                raise HTTPException(502, "原文大小无效。")
            if length is not None and (length < 5 or length > MAX_BYTES):
                raise HTTPException(413, "原文超过 64 MB 下载上限。")
            iterator = response.aiter_raw(chunk_size=16 * 1024)
            header = b""
            while len(header) < 5:
                header += await anext(iterator, b"")
                if not header:
                    raise HTTPException(502, "来源返回空文件。")
                if len(header) < 5:
                    # An incomplete PDF header cannot be accepted.
                    raise HTTPException(502, "来源返回的数据不完整。")
            if not header.startswith(b"%PDF-"):
                raise HTTPException(415, "原文链接未返回 PDF。")
            return response, iterator, header, length
        except BaseException:
            await response.aclose()
            raise
    raise HTTPException(502, "原文链接重定向次数过多。")


async def relay(note: dict, directory: Path):
    candidates = await asyncio.to_thread(official_candidates, note, directory)
    if not candidates:
        raise HTTPException(404, "这篇笔记没有可识别的公开 PDF，请通过原论文链接获取。")
    if SLOTS.locked():
        raise HTTPException(429, "PDF 下载服务繁忙，请稍后重试。")
    await SLOTS.acquire()
    client = httpx.AsyncClient(follow_redirects=False, trust_env=False, transport=PublicPDFTransport(),
        timeout=httpx.Timeout(12, connect=5, read=20),
        headers={"User-Agent": "Paperead discovery/1", "Accept": "application/pdf", "Accept-Encoding": "identity"})
    released = False
    async def close():
        nonlocal released
        if not released:
            released = True
            try:
                await client.aclose()
            finally:
                SLOTS.release()
    failures = []
    try:
        # Nginx waits 25s for first response; do not retry an already timed-out request indefinitely.
        async with asyncio.timeout(22):
            for url in candidates:
                try:
                    response, iterator, first, length = await open_pdf(client, url)
                    break
                except HTTPException as error:
                    failures.append(error)
                except (httpx.HTTPError, OSError):
                    failures.append(HTTPException(502, "原文来源连接失败。"))
            else:
                if failures and all(e.status_code in (404, 415) for e in failures):
                    raise HTTPException(404, "公开原文暂不可下载，请通过原论文页面获取。")
                if failures and all(e.status_code == 413 for e in failures):
                    raise failures[0]
                if any(e.status_code == 429 for e in failures):
                    raise HTTPException(429, "原文来源正在限流，请稍后重试。")
                raise HTTPException(502, "暂时无法取得公开 PDF，请稍后重试。")
    except TimeoutError:
        await close()
        raise HTTPException(504, "原文来源连接超时，请稍后重试。")
    except BaseException:
        await close()
        raise

    async def content():
        count = len(first)
        tail = first[-2048:]
        try:
            async with asyncio.timeout(MAX_SECONDS):
                yield first
                async for chunk in iterator:
                    count += len(chunk)
                    if count > MAX_BYTES or (length is not None and count > length):
                        raise RuntimeError("PDF exceeds declared bound")
                    tail = (tail + chunk)[-2048:]
                    yield chunk
                if (length is not None and count != length) or b"%%EOF" not in tail:
                    raise RuntimeError("PDF incomplete")
        finally:
            await response.aclose()
            await close()

    headers = {"Content-Disposition": "attachment; filename=paper.pdf",
               "X-Accel-Buffering": "no", "Cache-Control": "no-store",
               "X-Content-Type-Options": "nosniff"}
    if length is not None:
        headers["Content-Length"] = str(length)
    return StreamingResponse(content(),media_type="application/pdf",headers=headers,background=BackgroundTask(close))
