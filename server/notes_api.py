"""外部笔记接口：/api/notes。

只做本地导入与检索；内容不进安装包，来源与许可随每条记录一起返回。
"""

from __future__ import annotations

import asyncio
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import parse_qs, quote, urlencode, urlparse

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from paperead.notes_import import collect_notes, parse_note
from server.notes_catalog import NotesCatalog

from paperead.notes_import import _parse_front_matter, _blocks_from_body, _strip_noise
from server.notes_http import (
    MAX_PDF_BYTES,
    http_download,
    http_get_paper_pdf,
    http_get_prefix_any,
    http_get_prefix_many,
    http_get_text_any,
)
from server.notes_mirror import NotesMirror
from server.notes_search import NoteSearch
from server.notes_store import NoteStore

_LINK_RE = re.compile(r"\[([^\]]*)\]\((https?://[^)\s]+)\)")
_BARE_URL_RE = re.compile(r"https?://[^\s<>\[\]()\x22\x27]+", re.I)
_ARXIV_ID_RE = re.compile(r"(?:\b(?:arxiv(?:\s*id)?)\s*(?:\*\*)?\s*[:：]?\s*(?:\*\*)?\s*|\barxiv:)(?:\[)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)", re.I)
_PDF_HOSTS = {"openaccess.thecvf.com", "arxiv.org", "export.arxiv.org", "openreview.net", "proceedings.neurips.cc", "papers.nips.cc", "aclanthology.org", "proceedings.mlr.press", "jmlr.org", "www.jmlr.org", "www.ecva.net", "ecva.net"}


class ImportIn(BaseModel):
    path: str = Field(..., min_length=1)
    limit: int = 0


class MirrorInstallIn(BaseModel):
    conference: str = Field(..., min_length=4)
    url: str = Field(..., min_length=8)


class MirrorLocalIn(BaseModel):
    conference: str = Field(..., min_length=4)
    path: str = Field(..., min_length=1)


class DescriptionsIn(BaseModel):
    paths: list[str] = Field(default_factory=list, max_length=30)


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
    if path.lower().endswith(".pdf"):
        return f"https://{host}{path}" + (f"?{parsed.query}" if parsed.query else "")
    return None


def _candidate_urls(blocks: list[dict[str, Any]]) -> list[str]:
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
            normalized = _to_pdf_url(url)
            if normalized:
                found.append((score, normalized))
        for url in _BARE_URL_RE.findall(text):
            normalized = _to_pdf_url(url)
            if normalized:
                found.append((8, normalized))
        for ident in _ARXIV_ID_RE.findall(text):
            found.append((20, "https://arxiv.org/pdf/" + ident))
    found.sort(key=lambda item: item[0], reverse=True)
    return list(dict.fromkeys(url for _, url in found))


async def _note_pdf(note: dict[str, Any]) -> tuple[str, bytes]:
    urls = _candidate_urls(note.get("blocks") or [])
    if not urls:
        raise HTTPException(status_code=400, detail="笔记未包含可识别的论文 PDF 链接或 arXiv 编号；请从论文主页下载后手动导入")
    errors: list[str] = []
    for url in urls[:3]:
        try:
            return url, await _download_pdf(url)
        except HTTPException as error:
            errors.append(str(error.detail))
    raise HTTPException(status_code=502, detail="下载论文 PDF 失败：" + "；".join(errors[:3]))


async def _download_pdf(url: str) -> bytes:
    try:
        data = await asyncio.to_thread(http_get_paper_pdf, url, _PDF_HOSTS, 60, MAX_PDF_BYTES)
    except ValueError as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"下载失败：{error}") from error
    if not data.startswith(b"%PDF-"):
        raise HTTPException(status_code=415, detail="链接返回的不是 PDF")
    return data


ONLINE_SOURCES = (
    "https://cdn.jsdelivr.net/gh/M0rtzz/paper-notes@main/{path}",
    "https://raw.githubusercontent.com/M0rtzz/paper-notes/main/{path}",
)

# 摘要只取文件头（Range 请求）：jsDelivr 对批量 Range 返回空，raw 更快且稳定。
DESCRIPTION_SOURCES = (ONLINE_SOURCES[1], ONLINE_SOURCES[0])


def _fetch_markdown(path: str) -> str:
    """按源逐个尝试；jsDelivr 对国内更友好，raw 作后备。"""
    encoded = quote(path, safe="/")
    urls = [template.format(path=encoded) for template in ONLINE_SOURCES]
    try:
        text = http_get_text_any(urls, timeout=8)
    except Exception as error:
        raise HTTPException(
            status_code=502, detail=f"笔记加载失败：{str(error)[:80]}"
        ) from error
    if not text.lstrip().startswith(("---", "#")):
        raise HTTPException(status_code=502, detail="返回内容不是笔记")
    return text


def _parse_online(path: str, mirror: NotesMirror | None = None) -> Any:
    """把 md 落到临时目录再解析，保证 source_path 与本地导入一致。

    有本地镜像时直接读镜像文件，不再走网络。
    """
    rel = path[len("docs/") :]
    if mirror is not None:
        resolved = mirror.resolve_note(rel)
        if resolved is not None:
            local, docs_root = resolved
            return parse_note(local, root=docs_root)
    root = Path(tempfile.mkdtemp(prefix="paperead-note-"))
    docs = root / "docs"
    target = docs / rel
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(_fetch_markdown(path), encoding="utf-8")
        return parse_note(target, root=docs)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def _clean_excerpt(text: str) -> str:
    if not text or re.match(r"^\s*(?:\*\*)?(?:会议|arxiv|关键词|关键字|标签|作者|代码|论文链接|原文链接|链接|conference|tags?|authors?|code|keywords)\s*(?:\*\*)?\s*[:：]", text, re.I):
        return ""
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+|<[^>]+>", "", text)
    text = " ".join(text.replace("**", "").replace("__", "").strip().split())
    return (text[:260].rstrip() + "…") if len(text) > 260 else text


def _description_from_text(text: str) -> str:
    """Real note metadata, or an excerpt of its own first meaningful prose."""
    text = (text or "").lstrip("\ufeff \r\n\t")
    if not text.startswith(("---", "#")):
        # Never interpret an HTTP error/CDN error page as a paper abstract.
        return ""
    meta, body = _parse_front_matter(text)
    for key in ("description", "summary", "abstract"):
        value = meta.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    if body == text and text.startswith("---"):
        return ""  # truncated or incomplete front matter
    for block in _blocks_from_body(_strip_noise(body)):
        if block.kind == "para":
            value = _clean_excerpt(block.text)
            if len(value) >= 20:
                return value
    return ""


def _mirror_description(path: str, mirror: NotesMirror | None) -> str | None:
    """镜像里有这篇就直接读本地；返回 None 表示需要联网。"""
    if mirror is None:
        return None
    rel = path[len("docs/") :]
    local = mirror.note_path(rel)
    if local is None:
        return None
    try:
        with local.open(encoding="utf-8-sig", errors="replace") as handle:
            text = handle.read(8192)
    except OSError:
        return None
    if not text:
        return None
    return _description_from_text(text)


def _fetch_description(path: str, mirror: NotesMirror | None = None) -> tuple[str, str]:
    local = _mirror_description(path, mirror)
    if local is not None:
        return path, local

    encoded = quote(path, safe="/")
    urls = [template.format(path=encoded) for template in ONLINE_SOURCES]
    try:
        text = http_get_prefix_any(urls, 8192, timeout=6)
    except Exception:
        return path, ""
    return path, _description_from_text(text)


def _fetch_descriptions(
    paths: list[str], mirror: NotesMirror | None = None
) -> dict[str, str]:
    """镜像优先；未命中的摘要整批用一次 curl 取，避免每篇各起一个进程。"""
    if not paths:
        return {}

    out: dict[str, str] = {}
    pending: list[str] = []
    for path in paths:
        local = _mirror_description(path, mirror)
        if local is not None:
            out[path] = local
        else:
            pending.append(path)

    for template in DESCRIPTION_SOURCES:
        if not pending:
            break
        urls = [template.format(path=quote(path, safe="/")) for path in pending]
        try:
            texts = http_get_prefix_many(urls, 8192, timeout=12)
        except Exception:
            continue
        retry: list[str] = []
        for path, text in zip(pending, texts):
            desc = _description_from_text(text)
            if desc:
                out[path] = desc
            else:
                retry.append(path)
        pending = retry

    # 只剩零星几条时再用单篇回退；整批失败不逐条重试，避免又拉起几十个进程。
    if 0 < len(pending) <= 5:
        for path, desc in (
            _fetch_description(path, mirror=None) for path in pending
        ):
            out[path] = desc
    for path in pending:
        out.setdefault(path, "")
    return out


def build_router(
    store: NoteStore,
    search: NoteSearch,
    paper_store: Any,
    parse_task: Callable[[str], Awaitable[None]],
    public: Callable[[dict[str, Any]], dict[str, Any]],
    catalog: NotesCatalog | None = None,
    mirror: NotesMirror | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/notes", tags=["notes"])

    def valid_catalog_path(path: str) -> bool:
        parts = path.split("/")
        return (len(parts) == 4 and parts[0] == "docs" and path.endswith(".md")
                and len(path) < 1024 and "\\" not in path and ":" not in path
                and all(part not in ("", ".", "..") for part in parts))

    def seed_local_descriptions(paths: list[str]) -> None:
        # Already-downloaded public excerpts are returned with the list itself.
        # The network API is used only for entries not in either local cache.
        if catalog is None:
            return
        fresh: dict[str, str] = {}
        for path in paths:
            if not valid_catalog_path(path) or catalog.description_of(path):
                continue
            desc = _mirror_description(path, mirror)
            if not desc:
                rel = path[len("docs/"):]
                note = store.get(store.note_id(rel))
                if note:
                    desc = str(note.get("description") or "").strip()
                    if not desc:
                        for block in note.get("blocks") or []:
                            if block.get("kind") == "para":
                                desc = _clean_excerpt(str(block.get("text") or ""))
                                if len(desc) >= 20:
                                    break
                                desc = ""
            if desc:
                fresh[path] = desc
        catalog.remember_descriptions(fresh)

    @router.post("/import")
    def import_notes(payload: ImportIn):
        target = Path(payload.path).expanduser()
        if not target.exists():
            raise HTTPException(status_code=404, detail="路径不存在")
        if target.is_dir():
            notes = collect_notes(target, limit=max(0, int(payload.limit)))
        else:
            notes = [parse_note(target)]
        if not notes:
            raise HTTPException(status_code=400, detail="该路径下没有可导入的笔记")
        saved = [store.upsert(note) for note in notes]
        search.refresh(force=True)
        return {"imported": len(saved), "total": store.count(), "notes": saved[:50]}

    @router.get("")
    def list_notes():
        return {"notes": store.list(), "total": store.count()}

    # 必须排在 /{note_id} 前面，否则 search 会被当成 note_id。
    @router.get("/search")
    def search_notes(q: str = Query(""), limit: int = 12):
        return {"query": q, "results": search.search(q, limit=limit)}

    @router.get("/catalog")
    def note_catalog(
        conference: str = "",
        field: str = "",
        q: str = "",
        limit: int = 60,
        offset: int = 0,
    ):
        if catalog is None:
            raise HTTPException(status_code=503, detail="笔记目录未启用")
        status = catalog.ensure()
        data = catalog.list(
            conference=conference,
            field=field,
            query=q,
            limit=limit,
            offset=offset,
        )
        # 已缓存到本地的笔记有真实标题，覆盖 slug 推断的占位标题。
        titles = {
            row["source_path"]: row.get("title") or ""
            for row in store.list()
            if row.get("source_path")
        }
        seed_local_descriptions([item["path"] for item in data["items"]])
        for item in data["items"]:
            title = titles.get(item["path"][len("docs/") :])
            if title:
                item["title"] = title
            item["description"] = catalog.description_of(item["path"])
        return {
            **status,
            **data,
            "conferences": catalog.conferences(),
            "fields": catalog.fields(conference),
        }

    @router.get("/catalog/overview")
    def catalog_overview():
        if catalog is None:
            raise HTTPException(status_code=503, detail="笔记目录未启用")
        catalog.ensure()
        return {"status": catalog.status(), **catalog.overview()}

    @router.get("/catalog/field")
    def catalog_field(
        conference: str = Query(""),
        field: str = Query(""),
        limit: int = 30,
        offset: int = 0,
    ):
        if catalog is None:
            raise HTTPException(status_code=503, detail="笔记目录未启用")
        catalog.ensure()
        data = catalog.list(
            conference=conference, field=field, limit=limit, offset=offset
        )
        # Seed from the local or read-only mirror immediately, then fetch
        # missing public excerpts asynchronously via /catalog/descriptions.
        seed_local_descriptions([item["path"] for item in data["items"]])
        for item in data["items"]:
            item["description"] = catalog.description_of(item["path"])
        return {
            **data,
            "across": catalog.field_across(field),
            "themes": catalog.themes(conference, field),
        }

    def descriptions_for(paths: list[str]):
        if catalog is None:
            raise HTTPException(status_code=503, detail="笔记目录未启用")
        wanted = list(dict.fromkeys(path.strip() for path in paths if valid_catalog_path(path.strip())))[:30]
        seed_local_descriptions(wanted)
        missing = [path for path in wanted if not catalog.description_of(path)]
        if missing:
            catalog.remember_descriptions(_fetch_descriptions(missing, mirror))
        return {"descriptions": {path: catalog.description_of(path) for path in wanted}}

    @router.get("/catalog/descriptions")
    def catalog_descriptions(paths: str = Query("")):
        return descriptions_for(paths.split(","))

    @router.post("/catalog/descriptions")
    def catalog_descriptions_post(payload: DescriptionsIn):
        return descriptions_for(payload.paths)

    @router.get("/mirror")
    def mirror_status():
        if mirror is None:
            raise HTTPException(status_code=503, detail="镜像未启用")
        return mirror.sync_status()

    @router.post("/mirror/install")
    def mirror_install(payload: MirrorInstallIn):
        if mirror is None:
            raise HTTPException(status_code=503, detail="镜像未启用")
        if not payload.url.startswith(("https://", "http://")):
            raise HTTPException(status_code=400, detail="镜像地址必须是 http(s)")
        tmp = mirror.root / f".{payload.conference}.tar.gz"
        try:
            http_download(payload.url, tmp, timeout=900)
            return mirror.extract(tmp, payload.conference)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        except RuntimeError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        finally:
            tmp.unlink(missing_ok=True)

    @router.post("/mirror/install-local")
    def mirror_install_local(payload: MirrorLocalIn):
        if mirror is None:
            raise HTTPException(status_code=503, detail="镜像未启用")
        archive = Path(payload.path).expanduser()
        if not archive.is_file():
            raise HTTPException(status_code=404, detail="镜像包不存在")
        try:
            return mirror.extract(archive, payload.conference)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    @router.post("/catalog/refresh")
    def refresh_catalog():
        if catalog is None:
            raise HTTPException(status_code=503, detail="笔记目录未启用")
        catalog.refresh_async()
        return catalog.status()

    def verified_note(note: dict[str, Any]) -> dict[str, Any]:
        linked = str(note.get("paper_id") or "")
        if linked and not paper_store.get(linked):
            return {**note, "paper_id": None}
        return note

    @router.get("/online")
    def online_note(path: str = Query(...)):
        if not path.startswith("docs/") or not path.endswith(".md") or ".." in path:
            raise HTTPException(status_code=400, detail="笔记路径不合法")
        rel = path[len("docs/") :]
        cached = store.get(store.note_id(rel))
        if cached and cached.get("blocks"):
            return {"note": verified_note(cached), "cached": True}
        note = _parse_online(path, mirror)
        if not note.blocks:
            raise HTTPException(status_code=502, detail="笔记内容为空")
        saved = store.upsert(note)
        payload = store.get(saved["id"]) or note.to_dict()
        return {"note": verified_note(payload), "cached": False}

    @router.get("/{note_id}")
    def get_note(note_id: str):
        note = store.get(note_id)
        if not note:
            raise HTTPException(status_code=404, detail="笔记不存在")
        return verified_note(note)

    @router.post("/{note_id}/import-paper")
    async def import_note_paper(note_id: str):
        """从笔记里的论文链接下载 PDF 并入库，随后把笔记与论文关联。"""
        note = store.get(note_id)
        if not note:
            raise HTTPException(status_code=404, detail="笔记不存在")

        linked = str(note.get("paper_id") or "")
        if linked and paper_store.get(linked):
            return {
                "paper": public(paper_store.get(linked)),
                "created": False,
                "cached": True,
            }

        url, data = await _note_pdf(note)
        existing = paper_store.find_by_pdf_hash(data)
        if existing is not None:
            row = existing
            created = False
        else:
            filename = Path(urlparse(url).path).name or "paper"
            if not filename.lower().endswith(".pdf"):
                filename += ".pdf"
            row = paper_store.add(filename, data)
            created = True
            asyncio.create_task(parse_task(row["id"]))
        store.link_paper(note_id, row["id"])
        return {"paper": public(row), "url": url, "created": created, "cached": False}

    @router.get("/{note_id}/pdf")
    async def get_note_pdf(note_id: str):
        """Fetch the actual PDF for a mobile local import, without server-library writes."""
        note = store.get(note_id)
        if not note:
            raise HTTPException(status_code=404, detail="笔记不存在")
        linked = str(note.get("paper_id") or "")
        if linked and paper_store.get(linked):
            path = paper_store.pdf_path(linked)
            if path is not None:
                if path.stat().st_size > MAX_PDF_BYTES:
                    raise HTTPException(status_code=413, detail="文件超过大小上限")
                with path.open("rb") as source:
                    if source.read(5) != b"%PDF-":
                        raise HTTPException(status_code=415, detail="已关联文件不是有效 PDF")
                return FileResponse(path, media_type="application/pdf", headers={"Cache-Control": "no-store"})
        _, data = await _note_pdf(note)
        return Response(data, media_type="application/pdf", headers={"Cache-Control": "no-store"})

    return router
