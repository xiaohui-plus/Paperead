"""Bounded, on-demand relay for publicly readable academic PDFs. No archive or user library."""
from __future__ import annotations

import asyncio
import json
import re
import time
import unicodedata
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import HTTPException
from starlette.background import BackgroundTask
from starlette.responses import StreamingResponse
from server.note_pdf_links import _PDF_HOSTS, _candidate_urls

MAX_BYTES = 64 * 1024 * 1024
MAX_SECONDS = 900
HOSTS = _PDF_HOSTS | {"proceedings.iclr.cc"}
SLOTS = asyncio.Semaphore(2)
NEXT_REQUEST: dict[str, float] = {}
REDIRECTS = {301, 302, 303, 307, 308}
INDEX = "iclr-2026-pdf-index.json"
ICLR_PATH = re.compile(r"/paper_files/paper/2026/file/[a-f0-9]{32}-Paper-Conference\.pdf")


def title_key(title: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", title).casefold().split())


def official_candidates(note: dict, directory: Path) -> list[str]:
    urls = _candidate_urls(note.get("blocks") or [])
    # Exact title matches in the actual official proceedings metadata, never
    # guessed hashes or fuzzy title searches. Prefer the camera-ready version.
    if str(note.get("conference", "")).replace(" ", "") == "ICLR2026":
        file = directory / INDEX
        try:
            if file.stat().st_size <= 4 * 1024 * 1024:
                path = json.loads(file.read_text(encoding="utf-8")).get(title_key(str(note.get("title") or "")))
                if isinstance(path, str) and ICLR_PATH.fullmatch(path):
                    urls.insert(0, "https://proceedings.iclr.cc" + path)
        except (OSError, ValueError, AttributeError):
            pass
    return list(dict.fromkeys(urls))[:3]


def allowed(url: str) -> bool:
    try:
        p = urlsplit(url)
        return (p.scheme == "https" and p.hostname in HOSTS and p.port in (None, 443)
                and not p.username and not p.password and not p.fragment
                and not any(ch in url for ch in "\r\n\t\\")
                and (p.hostname != "proceedings.iclr.cc" or bool(ICLR_PATH.fullmatch(p.path)) and not p.query))
    except ValueError:
        return False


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
        response = await client.send(client.build_request("GET", url), stream=True)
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
    client = httpx.AsyncClient(follow_redirects=False, trust_env=False,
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
                if failures and all(e.status_code == 404 for e in failures):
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
