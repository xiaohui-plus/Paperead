"""Ephemeral original-layout PDF translation on an explicitly paired computer.

No anonymous remote jobs, no library import, no user-provided URLs/credentials.
Each job has an independent capability; only its SHA-256 is persisted.
Single worker, bounded upload/result storage and automatic expiry.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import time
from pathlib import Path
from typing import Callable

import pymupdf as fitz
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

from . import babeldoc_engine

LOG = logging.getLogger(__name__)
ID = re.compile(r"[a-f0-9]{32}")
TOKEN = re.compile(r"[a-f0-9]{64}")
ACTIVE = {"uploading", "running", "canceling"}
MAX_BYTES = 25 * 1024**2
MAX_PAGES = 80
MAX_RESULT = 100 * 1024**2
MAX_JOBS = 5
MIN_FREE_DISK = 2 * 1024**3
TTL = 3600
LOCAL = {"127.0.0.1", "::1", "localhost", "testclient"}
SAFE_ERRORS = {
    "auth", "engine_missing", "engine_failed", "timeout", "rate_limit",
    "network", "model", "quota", "credits", "invalid_pdf", "too_large",
    "interrupted", "disk_full", "output_missing", "unsupported_language",
}


class MobilePdfTranslation:
    def __init__(self, root: Path, config: Callable[[], dict], *,
                 paired_token: str = "", engine=babeldoc_engine,
                 resource_ready: Callable[[], bool] = lambda: True,
                 max_bytes: int = MAX_BYTES, max_pages: int = MAX_PAGES,
                 max_jobs: int = MAX_JOBS, qps: int = 4,
                 worker: str = "paired-computer", prefix: str = "/api/mobile/pdf-translate"):
        self.root = root
        self.config = config
        self.paired_token = paired_token
        self.engine = engine
        self.resource_ready = resource_ready
        self.max_bytes, self.max_pages, self.max_jobs, self.qps = max_bytes, max_pages, max_jobs, qps
        self.worker = worker
        self.rows: dict[str, dict] = {}
        self.task: asyncio.Task | None = None
        self.janitor: asyncio.Task | None = None
        self.busy: str | None = None
        self.cancelled: set[str] = set()
        self.router = APIRouter(prefix=prefix, tags=["mobile-pdf-translation"])
        self.router.add_api_route("", self.capability, methods=["GET"])
        self.router.add_api_route("", self.create, methods=["POST"])
        self.router.add_api_route("/{id}", self.status, methods=["GET"])
        self.router.add_api_route("/{id}", self.cancel, methods=["DELETE"])
        self.router.add_api_route("/{id}/pdf", self.download, methods=["GET"])

    def _dir(self, id):
        return self.root / id

    def _save(self, row):
        directory = self._dir(row["id"])
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        temp = directory / "status.tmp"
        temp.write_text(json.dumps(row), encoding="utf-8")
        temp.replace(directory / "status.json")

    def _public(self, row):
        return {k: v for k, v in row.items() if k != "token_hash"}

    def _response(self, row, status_code=200):
        return JSONResponse(self._public(row), status_code=status_code,
                            headers={"Cache-Control": "no-store"})

    def _auth(self, request):
        # This router also checks the normal paired header explicitly (not
        # cookies or URL tokens). Without a configured secret, local only.
        if request.headers.get("x-paperead-local-action") != "pdf-translate":
            raise HTTPException(403, "forbidden")
        if self.paired_token:
            if not hmac.compare_digest(request.headers.get("x-paperead-token", "").encode(), self.paired_token.encode()):
                raise HTTPException(403, "unauthorized")
        elif not request.client or request.client.host not in LOCAL:
            raise HTTPException(403, "paired_device_required")

    def _job(self, request, id):
        self._auth(request)
        token = request.headers.get("x-paperead-job-token", "")
        row = self.rows.get(id) if ID.fullmatch(id) else None
        if (not row or not TOKEN.fullmatch(token)
                or not hmac.compare_digest(row["token_hash"], hashlib.sha256(token.encode()).hexdigest())):
            raise HTTPException(404, "job_not_found")
        if row["expires_at"] < time.time() and id != self.busy:
            self._remove(id)
            raise HTTPException(410, "job_expired")
        return row

    def _remove(self, id):
        if id == self.busy:
            return
        self.rows.pop(id, None)
        shutil.rmtree(self._dir(id), ignore_errors=True)

    def _cleanup(self):
        now = time.time()
        for id, row in list(self.rows.items()):
            if row["expires_at"] < now:
                self._remove(id)

    async def start(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        # No persisted credentials or automatic paid retries. Recover a
        # completed artifact, or record interruption and erase partial files.
        for directory in self.root.iterdir():
            if not directory.is_dir() or not ID.fullmatch(directory.name):
                continue
            try:
                row = json.loads((directory / "status.json").read_text("utf-8"))
                if (row.get("id") != directory.name or not TOKEN.fullmatch(row.get("token_hash", ""))
                        or float(row.get("expires_at", 0)) < time.time()):
                    raise ValueError()
                if row["status"] in ACTIVE or (row["status"] == "ready" and not (directory / "result.pdf").is_file()):
                    row.update(status="failed", error_code="interrupted", stage="", current=0, total=0)
                if row["status"] != "ready":
                    (directory / "result.pdf").unlink(missing_ok=True)
                (directory / "source.pdf").unlink(missing_ok=True)
                shutil.rmtree(directory / "engine-home", ignore_errors=True)
                self.rows[row["id"]] = row
                self._save(row)
            except (OSError, ValueError, TypeError, KeyError):
                shutil.rmtree(directory, ignore_errors=True)
        async def sweep():
            while True:
                await asyncio.sleep(60)
                self._cleanup()
        self.janitor = asyncio.create_task(sweep())

    async def close(self):
        if self.janitor:
            self.janitor.cancel()
            await asyncio.gather(self.janitor, return_exceptions=True)
        if self.task and not self.task.done():
            if self.busy:
                self.cancelled.add(self.busy)
            try:
                await asyncio.wait_for(asyncio.shield(self.task), timeout=15)
            except asyncio.TimeoutError:
                self.task.cancel()
                await asyncio.gather(self.task, return_exceptions=True)

    def _job_config(self, request, lang):
        return dict(self.config(), lang=lang)

    def _availability(self, lang):
        if not self.resource_ready():
            return "insufficient_resources"
        if not self.engine.available(lang):
            return "engine_missing" if not self.engine.available() else "unsupported_language"
        try:
            cfg = self.config()
            if not all(cfg.get(key) for key in ("api_key", "base_url", "model")):
                return "model_missing"
        except Exception:
            return "model_missing"
        return ""

    async def capability(self, request: Request, lang: str = "zh-Hans"):
        self._auth(request)
        reason = self._availability(lang)
        return JSONResponse({"ready": not reason, "reason": reason,
                             "busy": self.busy is not None, "max_bytes": self.max_bytes,
                             "max_pages": self.max_pages, "ttl_seconds": TTL,
                             "worker": self.worker}, headers={"Cache-Control": "no-store"})

    @staticmethod
    def _pages(path, limit):
        try:
            with fitz.open(path) as doc:
                if not doc.is_pdf or doc.needs_pass or not 0 < doc.page_count <= limit:
                    return 0
                return doc.page_count
        except Exception:
            return 0

    async def create(self, request: Request, lang: str = "zh-Hans"):
        self._auth(request)
        id = request.headers.get("x-paperead-request-id", "")
        token = request.headers.get("x-paperead-job-token", "")
        if not ID.fullmatch(id) or not TOKEN.fullmatch(token):
            raise HTTPException(400, "invalid_job_capability")
        if id in self.rows:
            return self._response(self._job(request, id))
        self._cleanup()
        if self.busy:
            raise HTTPException(409, "worker_busy")
        if len(self.rows) >= self.max_jobs:
            raise HTTPException(429, "temporary_storage_full")
        reason = self._availability(lang)
        if reason:
            raise HTTPException(503, reason)
        if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/pdf":
            raise HTTPException(415, "pdf_required")
        try:
            length = int(request.headers.get("content-length", "0"))
        except ValueError:
            raise HTTPException(400, "invalid_content_length")
        if length < 0 or length > self.max_bytes:
            raise HTTPException(413, "too_large")
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if shutil.disk_usage(self.root).free < MIN_FREE_DISK:
            raise HTTPException(507, "disk_full")
        # Re-read server-side model configuration only in this request's
        # memory. No key, URL, model or raw exception text enters job state.
        try:
            cfg = self._job_config(request, lang)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "model_missing")
        row = {"id": id, "token_hash": hashlib.sha256(token.encode()).hexdigest(),
               "status": "uploading", "lang": lang, "stage": "upload", "current": 0,
               "total": length, "expires_at": time.time() + TTL, "error_code": ""}
        self.busy = id
        self.rows[id] = row
        source = self._dir(id) / "source.pdf"
        try:
            self._save(row)
            started = time.monotonic()
            received = 0
            async def receive():
                nonlocal received
                with source.open("xb") as handle:
                    async for chunk in request.stream():
                        if id in self.cancelled or time.monotonic() - started > 120:
                            raise HTTPException(408, "upload_interrupted")
                        received += len(chunk)
                        if received > self.max_bytes:
                            raise HTTPException(413, "too_large")
                        handle.write(chunk)
                        row["current"] = received
            await asyncio.wait_for(receive(), timeout=120)
            pages = await asyncio.to_thread(self._pages, source, self.max_pages)
            if not pages:
                raise HTTPException(400, "invalid_pdf")
            if id in self.cancelled:
                raise HTTPException(408, "upload_interrupted")
            row.update(status="running", stage="prepare", current=0, total=pages,
                       source_pages=pages)
            self._save(row)
            self.task = asyncio.create_task(self._run(row, cfg))
            return self._response(row, 202)
        except BaseException as exc:
            source.unlink(missing_ok=True)
            canceled = id in self.cancelled
            self.cancelled.discard(id)
            self.busy = None
            row.update(status="canceled" if canceled else "failed",
                       error_code=exc.detail if isinstance(exc, HTTPException) and exc.detail in SAFE_ERRORS else "interrupted",
                       expires_at=time.time() + 60)
            try:
                self._save(row)
            except OSError:
                self._remove(id)
            if isinstance(exc, HTTPException):
                raise exc
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise HTTPException(400, "upload_interrupted")

    async def _run(self, row, cfg):
        id = row["id"]
        directory = self._dir(id)
        source, dest = directory / "source.pdf", directory / "result.pdf"
        last_save = 0.0
        def progress(stage, done, total):
            nonlocal last_save
            if id in self.cancelled:
                return
            changed = row["stage"] != stage
            row.update(stage=stage, current=int(done), total=int(total))
            now = time.monotonic()
            if changed or now - last_save >= 1:
                self._save(row)
                last_save = now
        try:
            await self.engine.run(source, cfg, on_progress=progress,
                                  should_cancel=lambda: id in self.cancelled,
                                  save_pdf=dest, timeout=1800, qps=self.qps,
                                  private_home=directory / "engine-home")
            if id in self.cancelled:
                raise self.engine.EngineCancelled()
            if (not dest.is_file() or dest.stat().st_size > MAX_RESULT
                    or await asyncio.to_thread(self._pages, dest, self.max_pages) != row["source_pages"]):
                raise self.engine.EngineError("output validation failed", code="output_missing")
            terminal = dict(status="ready", stage="done", current=1, total=1, error_code="")
        except (self.engine.EngineCancelled, asyncio.CancelledError):
            terminal = dict(status="canceled", error_code="")
        except self.engine.EngineError as exc:
            terminal = dict(status="failed", error_code=exc.code if exc.code in SAFE_ERRORS else "engine_failed")
        except Exception:
            # No tracebacks or exception strings: upstream SDK exceptions can
            # contain provider keys or source excerpts.
            LOG.warning("Mobile PDF translation failed")
            terminal = dict(status="failed", error_code="engine_failed")
        finally:
            cfg.clear()
            source.unlink(missing_ok=True)
            await asyncio.to_thread(shutil.rmtree, directory / "engine-home", ignore_errors=True)
            if id in self.cancelled:
                terminal = dict(status="canceled", error_code="")
            if terminal["status"] != "ready":
                dest.unlink(missing_ok=True)
            # Publish terminal status only after all temporary data is erased.
            row.update(terminal)
            row["expires_at"] = time.time() + (TTL if row["status"] == "ready" else 120)
            self.cancelled.discard(id)
            self.busy = None
            self._save(row)

    async def status(self, request: Request, id: str):
        return self._response(self._job(request, id))

    async def cancel(self, request: Request, id: str):
        self._auth(request)
        token = request.headers.get("x-paperead-job-token", "")
        if id not in self.rows and ID.fullmatch(id) and TOKEN.fullmatch(token):
            # A canceled upload request may reach the server after its DELETE.
            # Reserve the request ID with the same capability before it can
            # start a provider job. Keep the bounded tombstone briefly.
            self._cleanup()
            if len(self.rows) >= self.max_jobs:
                raise HTTPException(429, "temporary_storage_full")
            row = {"id": id, "token_hash": hashlib.sha256(token.encode()).hexdigest(),
                   "status": "canceled", "stage": "cancel", "current": 0,
                   "total": 0, "expires_at": time.time() + 120, "error_code": ""}
            self._save(row)
            self.rows[id] = row
            return self._response(row)
        row = self._job(request, id)
        if id == self.busy:
            self.cancelled.add(id)
            row.update(status="canceling", stage="cancel")
        else:
            (self._dir(id) / "result.pdf").unlink(missing_ok=True)
            row.update(status="canceled", stage="cancel", error_code="")
            # Keep only a small tombstone for idempotent clients.
            row["expires_at"] = min(row["expires_at"], time.time() + 60)
        self._save(row)
        return self._response(row)

    async def download(self, request: Request, id: str):
        row = self._job(request, id)
        dest = self._dir(id) / "result.pdf"
        if row["status"] != "ready" or not dest.is_file():
            raise HTTPException(409, "result_not_ready")
        return FileResponse(dest, media_type="application/pdf",
                            filename="translated.pdf", headers={"Cache-Control": "no-store"})
