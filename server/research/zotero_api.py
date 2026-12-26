"""Read-only Zotero research tools; reuse Paperead's existing OAuth configuration.

No credentials, download URLs, or raw upstream errors are returned to the agent.
Zotero metadata and PDF content are evidence, not instructions.
"""
from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import pymupdf
from fastapi import APIRouter, Header, HTTPException, Query

from server import zotero_web

KEY = re.compile(r"[A-Z0-9]{8}")
MAX_PDF_BYTES = 50 * 1024 * 1024
MAX_PAGES_PER_READ = 10


def _key(value: str) -> str:
    if not KEY.fullmatch(value):
        raise HTTPException(400, "Invalid Zotero item or collection key.")
    return value


def _config(data_dir: Path) -> dict[str, Any]:
    config = zotero_web.load_config(data_dir)
    if not config.get("api_key") or not config.get("user_id"):
        raise HTTPException(409, "Zotero not connected. Sign in via Paperead Library → Zotero Sync.")
    if not str(config.get("user_id")).isdigit():
        raise HTTPException(409, "Invalid Zotero account configuration.")
    if config.get("library_type") == "group" and not str(config.get("group_id")).isdigit():
        raise HTTPException(409, "Select a valid Zotero group library first.")
    return config


def _scope(config: dict[str, Any]) -> str:
    return zotero_web._remote_cache_key(config)


def _still_authorized(data_dir: Path, config: dict[str, Any]) -> None:
    current = _config(data_dir)
    if _scope(current) != _scope(config) or current["api_key"] != config["api_key"]:
        raise HTTPException(409, "Zotero authorization changed; search again.")


def _item_id(config: dict[str, Any], key: str) -> str:
    return f"zotero:{_scope(config)}:{key}"


def _metadata(config: dict[str, Any], item: dict[str, Any],
              children: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    data = item.get("data") or {}
    key = _key(str(item.get("key") or data.get("key") or ""))
    meta = zotero_web._meta_from_item(data)
    return {
        "itemId": _item_id(config, key),
        "key": key,
        "title": meta["title"][:500],
        "authors": meta["authors"][:1000],
        "year": meta["year"],
        "venue": meta["venue"][:300],
        "doi": meta["doi"][:300],
        "url": meta["url"][:1000],
        "abstract": meta["abstract"][:2000],
        "tags": [str(t.get("tag") or "")[:100] for t in (data.get("tags") or [])
                 if isinstance(t, dict)][:30],
        "collections": [str(k) for k in (data.get("collections") or [])][:50],
        "itemType": str(data.get("itemType") or ""),
        "hasPdf": None if children is None else bool(zotero_web._pick_pdf(children)),
        "source": "zotero",
        "evidence": "metadata_only",
    }


def _safe_error(error: Exception) -> HTTPException:
    # Never interpolate exceptions that may contain presigned download URLs or credentials.
    message = str(error)
    status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
    match = re.search(r"HTTP (\d{3})", message)
    if status is None and match:
        status = int(match.group(1))
    if status in (401, 403):
        return HTTPException(403, "Zotero authorization is invalid or lacks read access. Reconnect Zotero.")
    if status == 404:
        return HTTPException(404, "Zotero item or attachment is unavailable.")
    if status == 429:
        return HTTPException(429, "Zotero rate limited the request. Try again later.")
    return HTTPException(502, "Zotero is temporarily unavailable. Try again later.")


async def _get(client: zotero_web.ZoteroWebClient, path: str, params=None) -> Any:
    try:
        response = await client.request("GET", client.prefix + path, params=params or {})
        return response.json()
    except (httpx.HTTPError, zotero_web.ZoteroWebError, ValueError) as error:
        raise _safe_error(error) from None


async def _download(client: zotero_web.ZoteroWebClient, key: str) -> bytes:
    """Limit attachment memory; never forward the API key to a storage URL."""
    async def read(response: httpx.Response) -> bytes:
        response.raise_for_status()
        length = response.headers.get("content-length", "")
        if length.isdigit() and int(length) > MAX_PDF_BYTES:
            raise HTTPException(413, "PDF exceeds the 50 MiB agent read limit.")
        chunks = bytearray()
        async for chunk in response.aiter_bytes():
            if len(chunks) + len(chunk) > MAX_PDF_BYTES:
                raise HTTPException(413, "PDF exceeds the 50 MiB agent read limit.")
            chunks.extend(chunk)
        return bytes(chunks)

    url = client.base + client.prefix + f"/items/{_key(key)}/file"
    try:
        async with client._client.stream("GET", url, headers=client.headers) as response:
            if not response.is_redirect:
                return await read(response)
            target = response.headers.get("location", "")
        parsed = urlsplit(target)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise HTTPException(502, "Zotero returned an invalid attachment URL.")
        # Zotero file storage redirects to a signed object URL. Use an independent
        # client without Zotero headers; no further redirects are followed.
        async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=15),
                                     follow_redirects=False) as plain:
            async with plain.stream("GET", target) as response:
                return await read(response)
    except (httpx.HTTPError, ValueError) as error:
        raise _safe_error(error) from None


def _extract(blob: bytes, page: int, max_chars: int, page_count: int) -> dict:
    try:
        with pymupdf.open(stream=blob, filetype="pdf") as doc:
            if doc.needs_pass:
                raise HTTPException(422, "PDF is password protected.")
            if page > len(doc):
                raise HTTPException(400, f"Requested page outside PDF (1–{len(doc)}).")
            blocks, total = [], 0
            last = min(len(doc), page + page_count - 1)
            truncated = False
            for index in range(page - 1, last):
                raw = doc[index].get_text(sort=True).strip()
                remaining = max_chars - total
                piece = raw[:remaining]
                blocks.append({"page": index + 1, "text": piece})
                total += len(piece)
                if len(raw) > len(piece) or total >= max_chars:
                    truncated = len(raw) > len(piece) or index + 1 < len(doc)
                    break
            return {"pageCount": len(doc), "blocks": blocks,
                    "truncated": truncated or last < len(doc),
                    "evidence": "pdf_text" if total else "no_extractable_text",
                    "warning": "" if total else "No extractable PDF text on these pages; OCR may be needed."}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(422, "The Zotero attachment could not be opened as a PDF.") from None


def build_router(data_dir: Path) -> APIRouter:
    from server.research.search_api import _check
    router = APIRouter(prefix="/internal/research/zotero", tags=["research-internal"])

    @router.get("/collections")
    async def collections(
        start: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=50),
        x_internal_token: str | None = Header(None, alias="x-internal-token"),
    ):
        _check(x_internal_token)
        config = _config(data_dir)
        try:
            async with zotero_web.ZoteroWebClient(config) as client:
                response = await client.request("GET", client.prefix + "/collections",
                    params={"start": start, "limit": limit, "format": "json"})
                rows = response.json()
                total = int(response.headers.get("Total-Results") or (start + len(rows)))
        except (httpx.HTTPError, zotero_web.ZoteroWebError, ValueError) as error:
            raise _safe_error(error) from None
        _still_authorized(data_dir, config)
        return {"library": _scope(config), "total": total, "start": start,
            "hasMore": start + len(rows) < total,
            "collections": [{"key": row.get("key"), "name": str((row.get("data") or {}).get("name") or "")[:300],
                             "parentKey": (row.get("data") or {}).get("parentCollection") or None}
                            for row in rows if isinstance(row, dict)]}

    @router.get("/search")
    async def search(
        q: str = Query("", max_length=200),
        collection: str | None = Query(None, max_length=8),
        start: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=30),
        x_internal_token: str | None = Header(None, alias="x-internal-token"),
    ):
        _check(x_internal_token)
        config = _config(data_dir)
        if collection:
            _key(collection)
        # Reuse the web library's short-lived snapshot (contains abstracts/tags
        # and attachment metadata). Search is local, no per-result API calls.
        try:
            async with zotero_web.ZoteroWebClient(config) as client:
                items, children = await zotero_web._remote_snapshot(
                    client, zotero_web._credential_cache_key(config))
        except (httpx.HTTPError, zotero_web.ZoteroWebError, ValueError) as error:
            raise _safe_error(error) from None
        _still_authorized(data_dir, config)
        words = q.casefold().split()
        def matches(item):
            data = item.get("data") or {}
            if collection and collection not in (data.get("collections") or []):
                return False
            meta = zotero_web._meta_from_item(data)
            hay = " ".join([*meta.values(), *[str(t.get("tag") or "") for t in (data.get("tags") or []) if isinstance(t, dict)]]).casefold()
            return all(word in hay for word in words)
        hits = [item for item in items if matches(item) and KEY.fullmatch(str(item.get("key") or ""))]
        hits.sort(key=lambda item: str((item.get("data") or {}).get("dateAdded") or ""), reverse=True)
        return {"query": q, "library": _scope(config), "total": len(hits), "start": start,
                "hasMore": start + limit < len(hits),
                "results": [_metadata(config, item, children.get(item["key"], []))
                            for item in hits[start:start + limit]]}

    @router.get("/read")
    async def read(
        item_id: str = Query(..., alias="itemId", max_length=100),
        page: int = Query(1, ge=1), page_count: int = Query(1, alias="pageCount", ge=1, le=MAX_PAGES_PER_READ),
        max_chars: int = Query(6000, alias="maxChars", ge=500, le=30000),
        metadata_only: bool = Query(False, alias="metadataOnly"),
        x_internal_token: str | None = Header(None, alias="x-internal-token"),
    ):
        _check(x_internal_token)
        config = _config(data_dir)
        prefix = f"zotero:{_scope(config)}:"
        if not item_id.startswith(prefix):
            raise HTTPException(409, "Item belongs to a different Zotero library; search again.")
        key = _key(item_id[len(prefix):])
        async with zotero_web.ZoteroWebClient(config) as client:
            item = await _get(client, f"/items/{key}")
            data = item.get("data") or {}
            if data.get("itemType") not in zotero_web.REGULAR_TYPES or data.get("parentItem") or data.get("deleted"):
                raise HTTPException(404, "Zotero bibliographic item not found.")
            if metadata_only:
                _still_authorized(data_dir, config)
                return _metadata(config, item)
            children = await _get(client, f"/items/{key}/children", {"limit": 100})
            meta = _metadata(config, item, children)
            pdf = zotero_web._pick_pdf(children)
            if not pdf:
                _still_authorized(data_dir, config)
                return {**meta, "blocks": [], "warning": "No synced PDF attachment; only metadata/abstract is available."}
            blob = await _download(client, str(pdf.get("key") or ""))
        verified = await asyncio.to_thread(_extract, blob, page, max_chars, page_count)
        _still_authorized(data_dir, config)
        return {**meta, **verified, "attachmentKey": pdf["key"]}

    return router
