"""Zotero 双向同步（Web API）。

本模块只负责与 Zotero 官方 Web API 通讯和做差异合并，不直接改前端状态。
本地没有编辑文献元数据的入口，所以合并策略是：

- 远端有、本地没有 → 下载 PDF 后加入本地文献库；
- 远端版本变化 → 用远端元数据更新本地（本地只读元数据，避免无谓冲突）；
- 本地新建的论文 / 文件夹 / 文件夹归属 → 推送到 Zotero；
- 删除是保守的：远端删除只在报告里提示，不自动删本地，避免误删阅读数据。

需要 Zotero 账号开启同步，并在 zotero.org 生成带写权限的 API Key。
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

import httpx

CONFIG_NAME = "zotero-web.json"
DEFAULT_BASE = "https://api.zotero.org"
CLOUD_PDF_LIMIT = 64 * 1024 * 1024
KEY_PATTERN = re.compile(r"^[A-Z0-9]{8}$")


def storage_url(value: str) -> bool:
    """Only Zotero's known TLS storage bucket; no API credential to signed storage."""
    try:
        u = urlsplit(value)
        if u.scheme != "https" or u.username or u.password or u.port not in (None, 443) or u.fragment:
            return False
        host = (u.hostname or "").lower()
        return (host in {"zoterofilestorage.s3.amazonaws.com", "zoterofilestorage.s3.us-east-1.amazonaws.com"}
                or (host in {"s3.amazonaws.com", "s3.us-east-1.amazonaws.com"} and
                    u.path.startswith("/zoterofilestorage/")))
    except ValueError:
        return False


def can_write_personal(info: dict[str, Any]) -> bool:
    access = info.get("access")
    return isinstance(access, dict) and isinstance(access.get("user"), dict) and access["user"].get("write") is True


def _checked_pdf(data: bytes) -> bytes:
    if not data or len(data)>CLOUD_PDF_LIMIT or b"%PDF-" not in data[:1024] or b"%%EOF" not in data[-4096:]:
        raise ZoteroWebError("PDF 文件无效或超过 64 MiB")
    return data

REGULAR_TYPES = {
    "artwork",
    "audioRecording",
    "bill",
    "blogPost",
    "book",
    "bookSection",
    "case",
    "conferencePaper",
    "dataset",
    "dictionaryEntry",
    "document",
    "email",
    "encyclopediaArticle",
    "film",
    "forumPost",
    "hearing",
    "instantMessage",
    "interview",
    "journalArticle",
    "letter",
    "magazineArticle",
    "manuscript",
    "map",
    "newspaperArticle",
    "patent",
    "podcast",
    "presentation",
    "radioBroadcast",
    "report",
    "standard",
    "statute",
    "thesis",
    "tvBroadcast",
    "videoRecording",
    "webpage",
}


class ZoteroWebError(Exception):
    """调用 Zotero Web API 失败。"""


def config_path(data_dir: Path) -> Path:
    return data_dir / CONFIG_NAME


def load_config(data_dir) -> dict[str, Any]:
    path = config_path(data_dir)
    defaults = {
        "api_key": "",
        "user_id": "",
        "library_type": "user",
        "group_id": "",
        "last_sync": 0,
        "last_report": None,
    }
    if not path.exists():
        return defaults
    try:
        import json

        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return defaults
    if not isinstance(payload, dict):
        return defaults
    return {**defaults, **payload}


def save_config(data_dir, config: dict[str, Any]) -> None:
    import json

    path = config_path(data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(config, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )


def public_config(data_dir) -> dict[str, Any]:
    config = load_config(data_dir)
    key = str(config.get("api_key") or "")
    return {
        "configured": bool(key and config.get("user_id")),
        "api_key_masked": "****" if key else "",
        "user_id": config.get("user_id") or "",
        "username": config.get("username") or "",
        "auth": config.get("auth") or "",
        "can_write": bool(config.get("can_write")) and config.get("library_type") != "group",
        "library_type": config.get("library_type") or "user",
        "group_id": config.get("group_id") or "",
        "last_sync": config.get("last_sync") or 0,
        "last_report": config.get("last_report"),
    }


def _split_authors(authors: str) -> list[str]:
    parts = re.split(r"[;；,，]|\band\b", authors or "")
    return [part.strip() for part in parts if part and part.strip()]


def _creators(authors: str) -> list[dict[str, str]]:
    creators: list[dict[str, str]] = []
    for name in _split_authors(authors):
        if " " in name:
            first, last = name.rsplit(" ", 1)
            creators.append(
                {
                    "creatorType": "author",
                    "firstName": first,
                    "lastName": last,
                }
            )
        else:
            creators.append({"creatorType": "author", "name": name})
    return creators


def _authors_from_item(data: dict[str, Any]) -> str:
    names: list[str] = []
    for creator in data.get("creators") or []:
        if not isinstance(creator, dict):
            continue
        if creator.get("name"):
            names.append(str(creator["name"]))
        else:
            name = " ".join(
                part
                for part in (creator.get("firstName"), creator.get("lastName"))
                if part
            ).strip()
            if name:
                names.append(name)
    return ", ".join(names)


def _meta_from_item(data: dict[str, Any]) -> dict[str, str]:
    date = str(data.get("date") or "")
    year = re.search(r"(?:19|20)\d{2}", date)
    venue = (
        data.get("publicationTitle")
        or data.get("proceedingsTitle")
        or data.get("bookTitle")
        or data.get("websiteTitle")
        or data.get("university")
        or ""
    )
    return {
        "title": str(data.get("title") or "未命名文献"),
        "authors": _authors_from_item(data),
        "year": year.group(0) if year else "",
        "venue": str(venue),
        "doi": str(data.get("DOI") or ""),
        "url": str(data.get("url") or ""),
        "abstract": str(data.get("abstractNote") or ""),
    }


def _item_payload(row: dict[str, Any], collections: list[str]) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "itemType": "journalArticle",
        "title": row.get("title") or "未命名文献",
        "creators": _creators(str(row.get("authors") or "")),
        "date": str(row.get("year") or ""),
        "publicationTitle": str(row.get("venue") or ""),
        "DOI": str(row.get("doi") or ""),
        "url": str(row.get("url") or ""),
        "abstractNote": str(row.get("abstract") or ""),
        "tags": [],
        "collections": collections,
        "relations": {},
    }
    return payload


def _write_results(payload: Any) -> list[tuple[str, int]]:
    """兼容不同版本的写入返回：successful / success。"""
    if not isinstance(payload, dict):
        raise ZoteroWebError("Zotero 返回了无法识别的写入结果")
    failed = payload.get("failed") or {}
    if failed:
        detail = next(iter(failed.values()))
        raise ZoteroWebError(f"Zotero 写入失败：{detail}")
    results: list[tuple[str, int]] = []
    successful = payload.get("successful")
    if isinstance(successful, dict):
        for value in successful.values():
            if isinstance(value, dict):
                key = str(value.get("key") or "")
                version = int(value.get("version") or 0)
                if key:
                    results.append((key, version))
            elif isinstance(value, str) and value:
                results.append((value, 0))
        return results
    success = payload.get("success")
    if isinstance(success, dict):
        for value in success.values():
            if isinstance(value, str) and value:
                results.append((value, 0))
    return results


def _pick_pdf(children: list[dict[str, Any]]) -> dict[str, Any] | None:
    for child in children:
        data = child.get("data") or {}
        if data.get("itemType") != "attachment" or data.get("linkMode") in {"linked_url","linked_file"}:
            continue
        content_type = str(data.get("contentType") or "").lower()
        filename = str(data.get("filename") or data.get("path") or "")
        if content_type != "application/pdf" and not filename.lower().endswith(".pdf"):
            continue
        # 只有真正存了文件的附件才有 md5；只有条目、没传上去的空附件要跳过，
        # 否则会被误认为“远端已有 PDF”，导致本地再也不会补传。
        if not data.get("md5"):
            continue
        return child
    return None


class ZoteroWebClient:
    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config
        base = os.environ.get("PAPEREAD_ZOTERO_WEB_BASE") or DEFAULT_BASE
        self.base = base.rstrip("/")
        if self.base != DEFAULT_BASE:
            u = urlsplit(self.base)
            if (u.scheme not in {"http","https"} or u.hostname not in {"localhost","127.0.0.1","::1"}
                    or u.username or u.password or u.path or u.query or u.fragment):
                raise ZoteroWebError("Zotero API 地址不受支持")
        library_type = str(config.get("library_type") or "user")
        if library_type == "group":
            identifier = str(config.get("group_id") or "")
            if not identifier.isdecimal():raise ZoteroWebError("无效的 Zotero 群组 ID")
            self.prefix = f"/groups/{identifier}"
        else:
            identifier = str(config.get("user_id") or "")
            if identifier and not identifier.isdecimal():raise ZoteroWebError("无效的 Zotero 用户 ID")
            self.prefix = f"/users/{identifier}"
        self.headers = {
            "Zotero-API-Version": "3",
            "Zotero-API-Key": str(config.get("api_key") or ""),
        }
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(90.0, connect=20.0),
            follow_redirects=False,
        )

    async def __aenter__(self) -> "ZoteroWebClient":
        return self

    async def __aexit__(self, *_exc: Any) -> None:
        await self._client.aclose()

    async def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        headers = {**self.headers, **(kwargs.pop("headers", None) or {})}
        response = await self._client.request(
            method,
            f"{self.base}{path}",
            headers=headers,
            **kwargs,
        )
        # 让出一点时间，避免集中同步触发 Zotero 的限流。
        await asyncio.sleep(0.08)
        if response.status_code >= 400:
            text = response.text[:300].replace("\n", " ")
            raise ZoteroWebError(
                f"Zotero 请求失败（HTTP {response.status_code}）：{text}"
            )
        return response

    async def verify(self) -> dict[str, Any]:
        payload = (await self.request("GET", "/keys/current")).json()
        return payload if isinstance(payload, dict) else {}

    async def list_all(
        self, path: str, params: dict[str, Any] | None = None
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        start = 0
        while True:
            query = {
                **(params or {}),
                "limit": 100,
                "start": start,
                "format": "json",
            }
            response = await self.request("GET", f"{self.prefix}/{path}", params=query)
            batch = response.json()
            if not isinstance(batch, list):
                raise ZoteroWebError("Zotero 返回了无法识别的列表数据")
            results.extend(item for item in batch if isinstance(item, dict))
            total = int(response.headers.get("Total-Results") or len(results))
            start += len(batch)
            if not batch or start >= total:
                break
        return results

    async def create_item(self, item: dict[str, Any]) -> tuple[str, int]:
        response = await self.request(
            "POST", f"{self.prefix}/items", json=[item]
        )
        results = _write_results(response.json())
        if not results:
            raise ZoteroWebError("Zotero 没有返回新建条目的 key")
        return results[0]

    async def patch_item(
        self, key: str, payload: dict[str, Any], version: int
    ) -> int:
        headers = (
            {"If-Unmodified-Since-Version": str(version)} if version else {}
        )
        response = await self.request(
            "PATCH", f"{self.prefix}/items/{key}", json=payload, headers=headers
        )
        return int(response.headers.get("Last-Modified-Version") or version)

    async def create_collection(self, name: str) -> tuple[str, int]:
        response = await self.request(
            "POST",
            f"{self.prefix}/collections",
            json=[{"name": name, "parentCollection": False}],
        )
        results = _write_results(response.json())
        if not results:
            raise ZoteroWebError("Zotero 没有返回新建分类的 key")
        return results[0]

    async def patch_collection(
        self, key: str, name: str, version: int
    ) -> int:
        headers = (
            {"If-Unmodified-Since-Version": str(version)} if version else {}
        )
        response = await self.request(
            "PATCH",
            f"{self.prefix}/collections/{key}",
            json={"name": name},
            headers=headers,
        )
        return int(response.headers.get("Last-Modified-Version") or version)

    async def download_file(self, attachment_key: str) -> bytes:
        if not KEY_PATTERN.fullmatch(attachment_key):
            raise ZoteroWebError("无效的 Zotero 附件")
        url = f"{self.base}{self.prefix}/items/{attachment_key}/file"
        async def bounded(response):
            if response.status_code != 200:
                raise ZoteroWebError(f"PDF 下载失败（HTTP {response.status_code}）")
            length = response.headers.get("Content-Length")
            if length and int(length) > CLOUD_PDF_LIMIT:
                raise ZoteroWebError("PDF 超过 64 MiB")
            result = bytearray()
            async for chunk in response.aiter_bytes():
                result.extend(chunk)
                if len(result) > CLOUD_PDF_LIMIT:
                    raise ZoteroWebError("PDF 超过 64 MiB")
            return _checked_pdf(bytes(result))
        async with self._client.stream("GET", url, headers=self.headers) as response:
            if not response.is_redirect:
                return await bounded(response)
            location = response.headers.get("location", "")
        if not storage_url(location):
            raise ZoteroWebError("Zotero 附件不在支持的官方文件存储中")
        async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=20.0), follow_redirects=False) as plain:
            async with plain.stream("GET", location) as response:
                return await bounded(response)

    async def upload_pdf(
        self, parent_key: str, data: bytes, filename: str, attachment_key: str | None = None
    ) -> str:
        """按 Zotero Web API 的完整上传流程给条目挂一个 PDF。"""
        attachment = {
            "itemType": "attachment",
            "parentItem": parent_key,
            "linkMode": "imported_file",
            "title": "Full Text PDF",
            "contentType": "application/pdf",
            "filename": filename or "paper.pdf",
            "tags": [],
            "relations": {},
        }
        if attachment_key is None:
            attachment_key, _ = await self.create_item(attachment)
        if not KEY_PATTERN.fullmatch(attachment_key):
            raise ZoteroWebError("无效的 Zotero 附件")
        _checked_pdf(data)
        md5 = hashlib.md5(data).hexdigest()
        mtime = int(time.time() * 1000)
        authorization = await self.request(
            "POST",
            f"{self.prefix}/items/{attachment_key}/file",
            data={
                "md5": md5,
                "filename": filename or "paper.pdf",
                "filesize": len(data),
                "mtime": mtime,
                "params": 1,
            },
            headers={"If-None-Match": "*"},
        )
        payload = authorization.json()
        if payload.get("exists"):
            return attachment_key
        upload_key = payload.get("uploadKey")
        if not storage_url(str(payload.get("url") or "")) or not upload_key:
            raise ZoteroWebError("Zotero 没有返回文件上传地址")

        if isinstance(payload.get("params"), list):
            files = [
                (str(part.get("name")), (None, str(part.get("value"))))
                for part in payload["params"]
                if isinstance(part, dict) and part.get("name")
            ]
            files.append(("file", (filename or "paper.pdf", data, "application/pdf")))
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(180.0, connect=20.0)
            ) as uploader:
                response = await uploader.post(payload["url"], files=files)
        else:
            body = (
                str(payload.get("prefix") or "").encode()
                + data
                + str(payload.get("suffix") or "").encode()
            )
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(180.0, connect=20.0)
            ) as uploader:
                response = await uploader.post(
                    payload["url"],
                    content=body,
                    headers={
                        "Content-Type": str(
                            payload.get("contentType")
                            or "multipart/form-data"
                        )
                    },
                )
        if response.status_code != 201:
            raise ZoteroWebError(
                f"上传 PDF 失败（HTTP {response.status_code}）"
            )

        registered = await self.request(
            "POST",
            f"{self.prefix}/items/{attachment_key}/file",
            headers={"If-None-Match": "*"},
            data={"upload": upload_key},
        )
        if registered.status_code != 204:raise ZoteroWebError("Zotero 文件登记未完成")
        return attachment_key


def _folder_map(store) -> dict[str, dict[str, Any]]:
    return {
        str(folder.get("zotero_key")): folder
        for folder in store.list_folders()
        if folder.get("zotero_key")
    }


def _folder_for_collections(
    collections: list[str], by_key: dict[str, dict[str, Any]]
) -> tuple[str | None, str]:
    for key in collections:
        folder = by_key.get(key)
        if folder:
            return str(folder["id"]), key
    return None, ""


async def sync_library(
    data_dir,
    store,
    schedule_parse: Callable[[str], None],
    paper_ids: list[str] | None = None,
) -> dict[str, Any]:
    """执行一次双向同步，返回可以直接展示给用户的统计。"""
    config = load_config(data_dir)
    if not config.get("api_key") or not config.get("user_id"):
        raise ZoteroWebError("还没有配置 Zotero Web API，请先填写 API Key 和用户 ID")
    if config.get("library_type") == "group" and not config.get("group_id"):
        raise ZoteroWebError("群组库需要填写群组 ID")

    report: dict[str, Any] = {
        "href": "started",
        "started_at": time.time(),
        "finished_at": 0,
        "added": 0,
        "updated": 0,
        "pushed": 0,
        "pdf_uploaded": 0,
        "pdf_downloaded": 0,
        "collections_pulled": 0,
        "collections_pushed": 0,
        "membership_pushed": 0,
        "membership_pulled": 0,
        "remote_deleted": 0,
        "skipped": 0,
        "errors": [],
    }
    errors: list[str] = report["errors"]

    def note_error(message: str) -> None:
        if len(errors) < 30:
            errors.append(message)

    async with ZoteroWebClient(config) as client:
        # ── 1. 拉取分类并映射到本地文件夹 ─────────────────
        try:
            remote_collections = await client.list_all("collections")
        except Exception as error:  # 网络不可用时直接失败
            raise ZoteroWebError(str(error)) from error

        for collection in remote_collections:
            key = str(collection.get("key") or "")
            data = collection.get("data") or {}
            version = int(collection.get("version") or data.get("version") or 0)
            name = str(data.get("name") or "").strip() or "未命名分类"
            if not key:
                continue
            folder = store.find_folder_by_zotero(key)
            if folder is None:
                existing = next(
                    (
                        row
                        for row in store.list_folders()
                        if str(row.get("name") or "").casefold() == name.casefold()
                    ),
                    None,
                )
                try:
                    if existing is not None:
                        store.update_folder(
                            existing["id"],
                            zotero_key=key,
                            zotero_name=name,
                            zotero_version=version,
                        )
                        report["collections_pulled"] += 1
                    else:
                        store.create_folder(
                            name,
                            zotero_key=key,
                            zotero_name=name,
                        )
                        report["collections_pulled"] += 1
                except Exception as error:
                    note_error(f"分类「{name}」同步失败：{error}")
                continue

            snapshot = str(folder.get("zotero_name") or "")
            # 本地改过名（name != 上次同步名）时以本地为准，等推送阶段处理。
            if name != folder.get("name") and snapshot == folder.get("name"):
                try:
                    store.rename_folder(folder["id"], name)
                except Exception as error:
                    note_error(f"分类「{name}」重命名失败：{error}")
            store.update_folder(
                folder["id"],
                zotero_name=name,
                zotero_version=version,
            )

        # ── 2. 把本地新建的文件夹推成 Zotero 分类 ─────────
        for folder in store.list_folders():
            if folder.get("zotero_key"):
                continue
            try:
                key, version = await client.create_collection(
                    str(folder.get("name") or "未命名分类")
                )
                store.update_folder(
                    folder["id"],
                    zotero_key=key,
                    zotero_name=folder.get("name"),
                    zotero_version=version,
                )
                report["collections_pushed"] += 1
            except Exception as error:
                note_error(f"分类「{folder.get('name')}」推送失败：{error}")

        folders_by_key = _folder_map(store)

        # ── 3. 拉取全部条目（含子附件）────────────────────
        try:
            remote_items = await client.list_all(
                "items", {"includeTrash": "0"}
            )
        except Exception as error:
            raise ZoteroWebError(str(error)) from error

        children: dict[str, list[dict[str, Any]]] = {}
        tops: list[dict[str, Any]] = []
        for item in remote_items:
            data = item.get("data") or {}
            parent = data.get("parentItem")
            if parent:
                children.setdefault(str(parent), []).append(item)
            elif str(data.get("itemType") or "") in REGULAR_TYPES:
                tops.append(item)

        rows = [row for row in store.list() if not row.get("project_id")]
        rows_by_key = {
            str(row.get("zotero_key")): row
            for row in rows
            if row.get("zotero_key")
        }
        rows_by_source = {
            str(row.get("source_id")): row
            for row in rows
            if row.get("source_id")
        }
        remote_keys = {str(item.get("key") or "") for item in remote_items}

        # ── 4. 远端 → 本地 ───────────────────────────────
        for item in tops:
            key = str(item.get("key") or "")
            data = item.get("data") or {}
            version = int(item.get("version") or data.get("version") or 0)
            if not key:
                continue
            row = rows_by_key.get(key) or rows_by_source.get(f"zotero:{key}")
            pdf_child = _pick_pdf(children.get(key) or [])
            meta = _meta_from_item(data)
            remote_cols = [
                str(value) for value in (data.get("collections") or [])
            ]

            if row is None:
                if pdf_child is None:
                    report["skipped"] += 1
                    continue
                try:
                    blob = await client.download_file(
                        str(pdf_child.get("key") or "")
                    )
                except Exception as error:
                    note_error(f"《{meta['title']}》PDF 下载失败：{error}")
                    report["skipped"] += 1
                    continue
                attachment_data = pdf_child.get("data") or {}
                filename = str(
                    attachment_data.get("filename")
                    or f"{meta['title'][:60]}.pdf"
                )
                if not filename.lower().endswith(".pdf"):
                    filename = f"{filename}.pdf"
                folder_id, folder_key = _folder_for_collections(
                    remote_cols, folders_by_key
                )
                try:
                    new_row = store.add(
                        filename,
                        blob,
                        {
                            **meta,
                            "source": "zotero",
                            "source_id": f"zotero:{key}",
                            "zotero_key": key,
                            "zotero_version": version,
                            "zotero_collections": remote_cols,
                            "zotero_folder_key": folder_key,
                            "zotero_pdf_key": str(pdf_child.get("key") or ""),
                            **({"folder_id": folder_id} if folder_id else {}),
                        },
                    )
                    schedule_parse(str(new_row["id"]))
                    report["added"] += 1
                    report["pdf_downloaded"] += 1
                except Exception as error:
                    note_error(f"《{meta['title']}》导入失败：{error}")
                continue

            # 已关联的条目：补齐同步元数据 + 远端元数据更新
            patch: dict[str, Any] = {}
            if not row.get("zotero_key"):
                patch["zotero_key"] = key
            if not row.get("zotero_pdf_key") and pdf_child is not None:
                patch["zotero_pdf_key"] = str(pdf_child.get("key") or "")

            local_version = int(row.get("zotero_version") or 0)
            if version > local_version:
                changed = {
                    name: value
                    for name, value in meta.items()
                    if str(row.get(name) or "") != value
                }
                if changed:
                    patch.update(changed)
                    report["updated"] += 1
                patch["zotero_version"] = version

            # 文件夹归属：本地改过就推送，远端改过就拉取
            prev_key = str(row.get("zotero_folder_key") or "")
            prev_cols = {str(value) for value in row.get("zotero_collections") or []}
            local_folder = (
                store.get_folder(row["folder_id"])
                if row.get("folder_id")
                else None
            )
            local_key = str((local_folder or {}).get("zotero_key") or "")
            remote_set = set(remote_cols)
            folder_key_after = local_key
            try:
                if local_key != prev_key:
                    desired = (remote_set - {prev_key}) | (
                        {local_key} if local_key else set()
                    )
                    if desired != remote_set:
                        await client.patch_item(
                            key, {"collections": sorted(desired)}, version
                        )
                        remote_set = desired
                        report["membership_pushed"] += 1
                elif remote_set != prev_cols:
                    folder_id, folder_key = _folder_for_collections(
                        remote_cols, folders_by_key
                    )
                    if (row.get("folder_id") or None) != folder_id:
                        store.move_paper(str(row["id"]), folder_id)
                        report["membership_pulled"] += 1
                    folder_key_after = folder_key
            except Exception as error:
                note_error(f"《{meta['title']}》分类归属同步失败：{error}")

            patch["zotero_collections"] = sorted(remote_set)
            patch["zotero_folder_key"] = folder_key_after
            store.update(str(row["id"]), **patch)

        # ── 5. 本地 → 远端（新建论文 + PDF）──────────────
        selected_ids = {
            str(item) for item in (paper_ids or []) if str(item).strip()
        } or None
        for row in store.list():
            if selected_ids is not None and str(row.get("id")) not in selected_ids:
                continue
            if row.get("project_id"):
                continue
            # 上次推送成功但 PDF 上传失败的条目，这次补传。
            if row.get("zotero_key") and not row.get("zotero_pdf_key"):
                pdf = store.pdf_path(str(row["id"]))
                if pdf is not None:
                    try:
                        attachment_key = await client.upload_pdf(
                            str(row["zotero_key"]),
                            pdf.read_bytes(),
                            str(row.get("filename") or pdf.name),
                        )
                        store.update(
                            str(row["id"]), zotero_pdf_key=attachment_key
                        )
                        report["pdf_uploaded"] += 1
                    except Exception as error:
                        note_error(
                            f"《{row.get('title') or row['id']}》PDF 补传失败：{error}"
                        )
                continue
            if row.get("zotero_key"):
                continue
            if str(row.get("source_id") or "").startswith("zotero:"):
                # 从本地 Zotero 导入但没有可下载 PDF 的条目，避免重复推送。
                continue
            pdf = store.pdf_path(str(row["id"]))
            if pdf is None:
                report["skipped"] += 1
                continue
            folder = (
                store.get_folder(row["folder_id"])
                if row.get("folder_id")
                else None
            )
            collection_key = str((folder or {}).get("zotero_key") or "")
            payload = _item_payload(
                row, [collection_key] if collection_key else []
            )
            try:
                key, version = await client.create_item(payload)
            except Exception as error:
                note_error(
                    f"《{row.get('title') or row['id']}》推送到 Zotero 失败：{error}"
                )
                continue
            attachment_key = ""
            try:
                attachment_key = await client.upload_pdf(
                    key,
                    pdf.read_bytes(),
                    str(row.get("filename") or pdf.name),
                )
                report["pdf_uploaded"] += 1
            except Exception as error:
                note_error(
                    f"《{row.get('title') or row['id']}》PDF 上传失败：{error}"
                )
            store.update(
                str(row["id"]),
                zotero_key=key,
                zotero_version=version,
                zotero_collections=(
                    [collection_key] if collection_key else []
                ),
                zotero_folder_key=collection_key,
                zotero_pdf_key=attachment_key,
            )
            report["pushed"] += 1

        # ── 6. 远端已删除：只统计，不自动删本地 ───────────
        linked_keys = {
            str(row.get("zotero_key"))
            for row in store.list()
            if row.get("zotero_key")
        }
        report["remote_deleted"] = len(linked_keys - remote_keys)

    # ── 记录同步结果 ─────────────────────────────────────
    report["finished_at"] = time.time()
    report["ok"] = True
    config["last_sync"] = report["finished_at"]
    config["last_report"] = report
    save_config(data_dir, config)
    return report


# ── 登录后的云端列表 / 按需拉取 ─────────────────────────────
# Web API 全量列表按 100 条分页拉取，个人库一次几秒；列表页会连续翻页/搜索，
# 所以这里做一层短时缓存，避免每敲一个字符就重拉全库。
_REMOTE_TTL = 180.0
_REMOTE_CACHE: dict[
    str, tuple[float, list[dict[str, Any]], dict[str, list[dict[str, Any]]]]
] = {}


def reset_remote_cache() -> None:
    _REMOTE_CACHE.clear()


def _require_config(data_dir) -> dict[str, Any]:
    config = load_config(data_dir)
    if not config.get("api_key") or not config.get("user_id"):
        raise ZoteroWebError("还没有登录 Zotero：请先点「登录 Zotero」完成授权。")
    if config.get("library_type") == "group" and not config.get("group_id"):
        raise ZoteroWebError("群组库需要填写群组 ID")
    return config


def _remote_cache_key(config: dict[str, Any]) -> str:
    library = "group" if config.get("library_type") == "group" else "user"
    owner = config.get("group_id") if library == "group" else config.get("user_id")
    return f"{library}:{owner}"


def _credential_cache_key(config: dict[str, Any]) -> str:
    # A newly authorized or restricted key must never reuse an older key's cache.
    digest = hashlib.sha256(str(config.get("api_key") or "").encode()).hexdigest()
    return f"{_remote_cache_key(config)}:{digest}"


async def list_remote_collections(data_dir) -> dict[str, Any]:
    config = _require_config(data_dir)
    async with ZoteroWebClient(config) as client:
        rows = await client.list_all("collections")
    return {"collections": [{"key": str(row.get("key") or ""),
        "name": str((row.get("data") or {}).get("name") or ""),
        "parent": str((row.get("data") or {}).get("parentCollection") or "") if (row.get("data") or {}).get("parentCollection") else "",
        "items": int((row.get("meta") or {}).get("numItems") or 0)}
        for row in rows if KEY_PATTERN.fullmatch(str(row.get("key") or ""))]}


async def push_selected(data_dir, store, paper_ids: list[str], collection: str = "") -> dict[str, Any]:
    """Only explicitly selected local PDFs. No remote library pull or folder mutation."""
    config = _require_config(data_dir)
    if config.get("library_type") == "group":
        raise ZoteroWebError("选择性上传仅支持已授权个人文献库")
    ids = list(dict.fromkeys(item for item in paper_ids if item))
    if not ids or len(ids) > 100:
        raise ZoteroWebError("请选择 1–100 篇本地 PDF")
    if collection and not KEY_PATTERN.fullmatch(collection):
        raise ZoteroWebError("无效的 Zotero 分类")
    scope = _remote_cache_key(config)
    report = {"ok": True, "started_at": time.time(), "finished_at": 0, "added": 0, "updated": 0,
              "pushed": 0, "pdf_uploaded": 0, "pdf_downloaded": 0, "collections_pulled": 0,
              "collections_pushed": 0, "membership_pulled": 0, "membership_pushed": 0,
              "remote_deleted": 0, "skipped": 0, "errors": []}
    async with ZoteroWebClient(config) as client:
        if not can_write_personal(await client.verify()):
            raise ZoteroWebError("当前 API Key 没有个人库写入权限")
        for paper_id in ids:
            row = store.get(paper_id)
            if not row or row.get("project_id"):
                report["skipped"] += 1
                continue
            try:
                pdf = store.pdf_path(paper_id)
                if not pdf or pdf.stat().st_size>CLOUD_PDF_LIMIT:
                    raise ZoteroWebError("没有原始 PDF 或超过 64 MiB")
                data = _checked_pdf(pdf.read_bytes())
                filename = re.sub(r"[\\/\x00-\x1f]", "_", str(row.get("filename") or pdf.name))[:180]
                if not filename.lower().endswith(".pdf"): filename += ".pdf"
                key = str(row.get("zotero_key") or "")
                if key:
                    # Do not write a legacy or differently scoped Zotero identity.
                    if row.get("zotero_library_scope") != scope or row.get("zotero_pdf_key"):
                        report["skipped"] += 1
                        continue
                    if not KEY_PATTERN.fullmatch(key):
                        raise ZoteroWebError("本地 Zotero 关联无效")
                    children = await client.list_all(f"items/{key}/children")
                    stored = _pick_pdf(children)
                    if stored:
                        store.update(paper_id, zotero_pdf_key=str(stored.get("key") or ""))
                        report["skipped"] += 1
                        continue
                    empty = next((child for child in children if
                        (child.get("data") or {}).get("itemType") == "attachment" and
                        (child.get("data") or {}).get("linkMode") == "imported_file" and
                        (child.get("data") or {}).get("filename") == filename and
                        not (child.get("data") or {}).get("md5")), None)
                    attachment = str(empty.get("key") or "") if empty else None
                else:
                    key, version = await client.create_item(_item_payload(row, [collection] if collection else []))
                    if not KEY_PATTERN.fullmatch(key):
                        raise ZoteroWebError("Zotero 未返回有效文献 key")
                    store.update(paper_id, zotero_key=key, zotero_version=version,
                                 zotero_library_scope=scope, zotero_collections=[collection] if collection else [])
                    report["pushed"] += 1
                    attachment = None
                pdf_key = await client.upload_pdf(key, data, filename, attachment_key=attachment)
                store.update(paper_id, zotero_pdf_key=pdf_key)
                report["pdf_uploaded"] += 1
            except Exception as exc:
                if len(report["errors"]) < 30:
                    report["errors"].append(str(row.get("title") or paper_id) + ": " + (str(exc) if isinstance(exc,ZoteroWebError) else "PDF 上传失败"))
    report["finished_at"] = time.time()
    reset_remote_cache()
    return report


async def _remote_snapshot(
    client: ZoteroWebClient, cache_key: str, refresh: bool = False
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    hit = _REMOTE_CACHE.get(cache_key)
    if not refresh and hit is not None and time.time() - hit[0] < _REMOTE_TTL:
        return hit[1], hit[2]
    remote_items = await client.list_all("items", {"includeTrash": "0"})
    children: dict[str, list[dict[str, Any]]] = {}
    tops: list[dict[str, Any]] = []
    for item in remote_items:
        data = item.get("data") or {}
        parent = data.get("parentItem")
        if parent:
            children.setdefault(str(parent), []).append(item)
        elif str(data.get("itemType") or "") in REGULAR_TYPES:
            tops.append(item)
        elif _pick_pdf([item]) is not None:
            tops.append(item)
            children[str(item.get("key") or "")] = [item]
    _REMOTE_CACHE[cache_key] = (time.time(), tops, children)
    return tops, children


def _imported_keys(store) -> set[str]:
    """已经在本地文献库里的 Zotero 条目 key。"""
    keys: set[str] = set()
    for row in store.list():
        if row.get("project_id"):
            continue
        if row.get("zotero_key"):
            keys.add(str(row["zotero_key"]))
        source = str(row.get("source_id") or "")
        if source.startswith("zotero:"):
            keys.add(source.split(":", 1)[1])
    return keys


def _remote_row(
    item: dict[str, Any],
    pdf_child: dict[str, Any] | None,
    imported: bool,
) -> dict[str, Any]:
    data = item.get("data") or {}
    key = str(item.get("key") or data.get("key") or "")
    meta = _meta_from_item(data)
    year = meta["year"]
    attachment = pdf_child.get("data") if pdf_child else {}
    return {
        "key": key,
        "title": meta["title"],
        "authors": meta["authors"],
        "year": int(year) if year.isdigit() else None,
        "item_type": str(data.get("itemType") or ""),
        "publication": meta["venue"],
        "doi": meta["doi"],
        "url": meta["url"],
        "date_added": str(data.get("dateAdded") or ""),
        "pdf": (
            {
                "key": str(pdf_child.get("key") or ""),
                "filename": str(
                    (attachment or {}).get("filename") or "paper.pdf"
                ),
            }
            if pdf_child is not None
            else None
        ),
        "imported": imported,
        "thumb_url": None,
    }


async def list_remote_items(
    data_dir,
    store,
    q: str = "",
    limit: int = 100,
    start: int = 0,
    refresh: bool = False,
    collection: str = "",
) -> dict[str, Any]:
    """登录后分页列出 Zotero 云端条目（不要求论文已下载到本机）。"""
    config = _require_config(data_dir)
    async with ZoteroWebClient(config) as client:
        tops, children = await _remote_snapshot(
            client, _credential_cache_key(config), refresh
        )
    imported = _imported_keys(store)
    needle = (q or "").strip().casefold()
    rows: list[dict[str, Any]] = []
    for item in tops:
        key = str(item.get("key") or "")
        if not key:
            continue
        if collection and collection not in (item.get("data") or {}).get("collections", []):
            continue
        row = _remote_row(item, _pick_pdf(children.get(key) or []), key in imported)
        if needle:
            haystack = " ".join(
                str(row.get(field) or "")
                for field in ("title", "authors", "publication", "doi")
            ).casefold()
            if needle not in haystack:
                continue
        rows.append(row)
    rows.sort(key=lambda row: str(row.get("date_added") or ""), reverse=True)
    total = len(rows)
    page = rows[start : start + limit]
    return {
        "items": page,
        "total": total,
        "start": start,
        "limit": limit,
        "has_more": start + len(page) < total,
    }


async def pull_remote_items(
    data_dir,
    store,
    schedule_parse: Callable[[str], None],
    keys: list[str] | None = None,
) -> dict[str, Any]:
    """把勾选的云端条目（或全部）连同 PDF 拉进本地文献库。"""
    config = _require_config(data_dir)
    if keys is not None and not keys:
        raise ZoteroWebError("请选择要下载的文献")
    wanted = {str(key) for key in keys if str(key).strip()} if keys is not None else None
    if wanted is not None and not wanted:
        raise ZoteroWebError("请选择要下载的文献")
    report: dict[str, Any] = {
        "ok": True,
        "imported": 0,
        "skipped": 0,
        "errors": [],
        "papers": [],
    }
    errors: list[str] = report["errors"]
    async with ZoteroWebClient(config) as client:
        tops, children = await _remote_snapshot(
            client, _credential_cache_key(config), False
        )
        imported = _imported_keys(store)
        folders_by_key = _folder_map(store)
        for item in tops:
            key = str(item.get("key") or "")
            if not key or (wanted is not None and key not in wanted):
                continue
            data = item.get("data") or {}
            meta = _meta_from_item(data)
            pdf_child = _pick_pdf(children.get(key) or [])
            if key in imported or pdf_child is None:
                report["skipped"] += 1
                continue
            try:
                blob = await client.download_file(str(pdf_child.get("key") or ""))
            except Exception as error:  # noqa: BLE001 - 单条失败不拖累整批
                if len(errors) < 20:
                    errors.append(f"《{meta['title']}》PDF 下载失败：{error}")
                report["skipped"] += 1
                continue
            attachment = pdf_child.get("data") or {}
            filename = str(
                attachment.get("filename") or f"{meta['title'][:60]}.pdf"
            )
            if not filename.lower().endswith(".pdf"):
                filename = f"{filename}.pdf"
            remote_cols = [str(value) for value in (data.get("collections") or [])]
            folder_id, folder_key = _folder_for_collections(remote_cols, folders_by_key)
            try:
                row = store.add(
                    filename,
                    blob,
                    {
                        **meta,
                        "source": "zotero",
                        "source_id": f"zotero:{key}",
                        "zotero_library_scope": _remote_cache_key(config),
                        "zotero_key": key,
                        "zotero_version": int(
                            item.get("version") or data.get("version") or 0
                        ),
                        "zotero_collections": remote_cols,
                        "zotero_folder_key": folder_key,
                        "zotero_pdf_key": str(pdf_child.get("key") or ""),
                        **({"folder_id": folder_id} if folder_id else {}),
                    },
                )
            except Exception as error:  # noqa: BLE001 - 单条失败不拖累整批
                if len(errors) < 20:
                    errors.append(f"《{meta['title']}》导入失败：{error}")
                continue
            schedule_parse(str(row["id"]))
            report["imported"] += 1
            report["papers"].append(row)
    return report


async def remote_pdf(data_dir, item_key: str) -> tuple[bytes, str]:
    """云端条目的 PDF 原文，供拉取前预览。"""
    config = _require_config(data_dir)
    async with ZoteroWebClient(config) as client:
        tops, children = await _remote_snapshot(
            client, _credential_cache_key(config), False
        )
        item = next(
            (row for row in tops if str(row.get("key") or "") == item_key), None
        )
        if item is None:
            raise ZoteroWebError("Zotero 里没有找到这篇论文，请刷新列表后重试。")
        pdf_child = _pick_pdf(children.get(item_key) or [])
        if pdf_child is None:
            raise ZoteroWebError("这篇 Zotero 论文没有 PDF 附件。")
        blob = await client.download_file(str(pdf_child.get("key") or ""))
        attachment = pdf_child.get("data") or {}
        filename = str(attachment.get("filename") or f"{item_key}.pdf")
    return blob, filename

# New cloud browser: request the current page and selected item/children only.
def _scoped_imports(store, config: dict[str, Any]) -> dict[str, dict[str, Any]]:
    scope = _remote_cache_key(config)
    return {str(row["zotero_key"]): row for row in store.list()
            if not row.get("project_id") and row.get("zotero_key") and row.get("zotero_library_scope") == scope}


async def browse_cloud_page(data_dir, store, q="", collection="", start=0, limit=50) -> dict:
    config = _require_config(data_dir)
    if collection and not KEY_PATTERN.fullmatch(collection):
        raise ZoteroWebError("无效的 Zotero 分类")
    if not 1 <= limit <= 100 or not 0 <= start <= 100000:
        raise ZoteroWebError("无效的分页范围")
    async with ZoteroWebClient(config) as client:
        path = f"{client.prefix}/collections/{collection}/items/top" if collection else f"{client.prefix}/items/top"
        response = await client.request("GET", path, params={"format":"json", "start": start, "limit":limit, **({"q":q} if q else {})})
        data=response.json()
        if not isinstance(data,list):raise ZoteroWebError("Zotero 返回无效列表")
        imported=_scoped_imports(store,config)
        items=[]
        for item in data:
            if not isinstance(item,dict):continue
            d=item.get("data") or {}
            key=str(item.get("key") or "")
            if not KEY_PATTERN.fullmatch(key) or d.get("parentItem") or d.get("itemType") in {"note","annotation"}:continue
            if d.get("itemType")=="attachment" and d.get("contentType")!="application/pdf" and not str(d.get("filename") or "").lower().endswith(".pdf"):continue
            local=imported.get(key)
            row=_remote_row(item,_pick_pdf([item]),bool(local))
            row["attachment_unknown"]=d.get("itemType")!="attachment"
            if local:row["local_id"]=local["id"]
            items.append(row)
        total=int(response.headers.get("Total-Results") or start+len(data))
        return {"items":items,"total":total,"start":start,"limit":limit,"has_more":start+len(data)<total}



# Explicit public bibliographic metadata fields; ignore unrecognized keys, links,
# credentials, structured objects, and attachment data.
CLOUD_DETAIL_FIELDS = (
    "title", "shortTitle", "abstractNote", "date", "dateAdded", "dateModified",
    "accessDate", "publicationTitle", "journalAbbreviation", "volume", "issue", "pages",
    "numPages", "numberOfVolumes", "edition", "series", "seriesTitle", "seriesText",
    "seriesNumber", "publisher", "place", "language", "DOI", "ISBN",
    "ISSN", "url", "conferenceName", "bookTitle", "proceedingsTitle", "university",
    "institution", "archive", "archiveLocation", "libraryCatalog", "callNumber", "rights",
    "extra", "thesisType", "reportType", "reportNumber", "websiteTitle", "websiteType",
    "type", "genre", "medium", "artworkMedium", "artworkSize", "format",
    "runningTime", "programTitle", "network", "episodeNumber", "audioRecordingFormat", "videoRecordingFormat",
    "label", "studio", "distributor", "company", "system", "programmingLanguage",
    "versionNumber", "repository", "repositoryLocation", "identifier", "number", "code",
    "codeNumber", "section", "session", "docketNumber", "court", "caseName",
    "dateDecided", "history", "legislativeBody", "country", "assignee", "applicationNumber",
    "patentNumber", "priorityNumbers", "filingDate", "issueDate", "references", "legalStatus",
    "documentNumber", "nameOfAct", "publicLawNumber", "subject", "forumTitle", "postType",
    "blogTitle", "presentationType", "meetingName", "encyclopediaTitle", "dictionaryTitle", "mapType",
    "scale", "interviewMedium", "letterType", "manuscriptType", "publicationDate", "originalDate",
    "originalPublisher", "originalPlace",
)


def _cloud_detail_text(value: Any) -> str:
    if isinstance(value, str):
        return value if value.strip() else ""
    if type(value) in (int, float):
        import math
        if isinstance(value, float) and not math.isfinite(value):
            return ""
        return str(value)
    return ""


def cloud_detail_metadata(data: dict[str, Any]) -> dict[str, Any]:
    fields = {key: value for key in CLOUD_DETAIL_FIELDS
              if (value := _cloud_detail_text(data.get(key)))}
    creators = []
    for creator in data.get("creators") if isinstance(data.get("creators"), list) else []:
        if not isinstance(creator, dict):
            continue
        first = _cloud_detail_text(creator.get("firstName"))
        last = _cloud_detail_text(creator.get("lastName"))
        name = _cloud_detail_text(creator.get("name")) or " ".join(part for part in (first, last) if part)
        if not name:
            continue
        row = {"role": _cloud_detail_text(creator.get("creatorType")), "name": name}
        if first: row["first_name"] = first
        if last: row["last_name"] = last
        creators.append(row)
    tags = []
    for row in data.get("tags") if isinstance(data.get("tags"), list) else []:
        if isinstance(row, dict) and isinstance(row.get("tag"), str) and row["tag"].strip():
            tags.append(row["tag"])
    return {"fields": fields, "item_type": _cloud_detail_text(data.get("itemType")),
            "creators": creators, "tags": tags}


async def cloud_item_details(data_dir, key: str) -> dict:
    # Select one top-level item and its attachment metadata, never file bytes.
    if not KEY_PATTERN.fullmatch(key):
        raise ZoteroWebError("无效的 Zotero 文献")
    config = _require_config(data_dir)
    async with ZoteroWebClient(config) as client:
        item = (await client.request("GET", f"{client.prefix}/items/{key}")).json()
        if not isinstance(item, dict) or item.get("key") != key:
            raise ZoteroWebError("Zotero 文献不存在")
        data = item.get("data") or {}
        if data.get("parentItem"):
            raise ZoteroWebError("请选择顶层 Zotero 文献")
        children = [item] if data.get("itemType") == "attachment" else [
            child for child in await client.list_all(f"items/{key}/children")
            if (child.get("data") or {}).get("parentItem") == key
        ]
        attachments = []
        for child in children:
            d = child.get("data") or {}
            if d.get("itemType") != "attachment":
                continue
            attachments.append({"key": str(child.get("key") or ""),
                "filename": str(d.get("filename") or d.get("title") or ""),
                "content_type": str(d.get("contentType") or ""),
                "available_pdf": _pick_pdf([child]) is not None,
                "link_mode": str(d.get("linkMode") or "")})
        chosen = _pick_pdf(children)
        return {**cloud_detail_metadata(data), "attachments": attachments,
                "preview_key": str(chosen.get("key") or "") if chosen else ""}


async def _selected_file(client, key: str):
    if not KEY_PATTERN.fullmatch(key):raise ZoteroWebError("无效的 Zotero 文献")
    item=(await client.request("GET", f"{client.prefix}/items/{key}")).json()
    if not isinstance(item,dict) or item.get("key")!=key:raise ZoteroWebError("Zotero 文献不存在")
    d=item.get("data") or {}
    if d.get("parentItem"):raise ZoteroWebError("请选择顶层 Zotero 文献")
    if d.get("itemType")=="attachment":
        attachment=_pick_pdf([item])
    elif d.get("itemType") in REGULAR_TYPES:
        children=await client.list_all(f"items/{key}/children")
        attachment=_pick_pdf([c for c in children if (c.get("data") or {}).get("parentItem")==key])
    else:attachment=None
    if not attachment:raise ZoteroWebError("没有可访问的 Zotero 云端 PDF（可能仅存本机或 WebDAV）")
    filename=str((attachment.get("data") or {}).get("filename") or "paper.pdf")
    if not filename.lower().endswith(".pdf"):filename+=".pdf"
    blob=await client.download_file(str(attachment.get("key") or ""))
    return item,attachment,_checked_pdf(blob),filename


async def preview_selected_pdf(data_dir,key:str) -> tuple[bytes,str]:
    config=_require_config(data_dir)
    async with ZoteroWebClient(config) as client:
        _item,_attachment,blob,filename=await _selected_file(client,key)
        return blob,filename


async def download_selected(data_dir,store,schedule_parse,keys:list[str]) -> dict:
    if not keys or len(keys)>100 or any(not KEY_PATTERN.fullmatch(k) for k in keys):
        raise ZoteroWebError("请选择有效的云端文献")
    config=_require_config(data_dir)
    imported=_scoped_imports(store,config)
    report={"ok":True,"imported":0,"skipped":0,"errors":[],"papers":[]}
    async with ZoteroWebClient(config) as client:
        for key in dict.fromkeys(keys):
            if key in imported:
                report["skipped"]+=1;report["papers"].append(imported[key]);continue
            try:
                item,attachment,blob,filename=await _selected_file(client,key)
                existing=store.find_by_pdf_hash(blob)
                if existing:
                    # Exact file already present. Only associate an unlinked local
                    # record, never overwrite another account's existing link.
                    if not existing.get("zotero_key"):
                        existing=store.update(str(existing["id"]),zotero_key=key,
                            zotero_library_scope=_remote_cache_key(config),zotero_pdf_key=str(attachment.get("key") or "")) or existing
                    report["skipped"]+=1;report["papers"].append(existing);continue
                data=item.get("data") or {}
                row=store.add(filename,blob,{**_meta_from_item(data),"source":"zotero",
                    "source_id":f"zotero-cloud:{_remote_cache_key(config)}:{key}","zotero_key":key,
                    "zotero_library_scope":_remote_cache_key(config),"zotero_version":int(item.get("version") or 0),
                    "zotero_pdf_key":str(attachment.get("key") or "")})
                schedule_parse(str(row["id"]));report["papers"].append(row);report["imported"]+=1
            except Exception as exc:
                report["skipped"]+=1
                report["errors"].append(str(exc) if isinstance(exc,ZoteroWebError) else "PDF 下载失败")
    return report
