"""Local-only, deliberately invoked workspace manifest endpoints."""
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from server.research.workspace_manifest import ManifestConflict, WorkspaceManifestStore
from server.research.workspace_transfer import MAX_JSON, WorkspaceTransfer


class BindIn(BaseModel):
    confirmed: bool = False
    replace: str | None = Field(default=None, max_length=32)


class ScanIn(BaseModel):
    workspace_id: str = Field(min_length=32, max_length=32)
    cursor: int = Field(ge=0)
    paths: list[str] = Field(min_length=1, max_length=100)


class RemoveIn(BaseModel):
    workspace_id: str = Field(min_length=32, max_length=32)
    cursor: int = Field(ge=0)
    file_id: str = Field(min_length=32, max_length=32)
    revision: int = Field(ge=1)
    confirmed: bool = False


class RenameIn(RemoveIn):
    target: str = Field(min_length=1, max_length=2048)


class ExportIn(BaseModel):
    workspace_id: str = Field(min_length=32, max_length=32)
    cursor: int = Field(ge=0)
    paths: list[str] = Field(default_factory=list, max_length=100)
    tombstones: list[str] = Field(default_factory=list, max_length=100)
    confirmed: bool = False


class TransferIn(BaseModel):
    workspace_id: str = Field(min_length=32, max_length=32)
    cursor: int = Field(ge=0)
    payload: dict
    confirmed: bool = False


async def bounded_json(request: Request, model):
    content = bytearray()
    async for block in request.stream():
        if len(content) + len(block) > MAX_JSON:
            raise HTTPException(413, "workspace transfer package too large")
        content.extend(block)
    try:
        return model.model_validate(json.loads(content))
    except (ValueError, ValidationError, RecursionError):
        raise HTTPException(400, "invalid workspace transfer body")


def workspace_manifest_router(store):
    router = APIRouter(prefix="/projects/{project_id}/workspace-manifest")
    manifests = WorkspaceManifestStore(store.root / "workspace-manifests.db")
    transfers = WorkspaceTransfer(manifests)

    def root(request: Request, project_id: str):
        if (not request.client or request.client.host not in {"127.0.0.1", "::1", "localhost", "testclient"}
                or request.headers.get("x-paperead-local-action") != "workspace-manifest"
                or request.headers.get("sec-fetch-site") not in (None, "same-origin")):
            raise HTTPException(403, "local deliberate workspace manifest action required")
        origin = request.headers.get("origin")
        if origin and origin != f"{request.url.scheme}://{request.url.netloc}":
            raise HTTPException(403, "cross-origin workspace manifest action rejected")
        project = store.get_project(project_id)
        if project is None:
            raise HTTPException(404, "project not found")
        # Never silently scan the fallback files folder for a missing external root.
        path = Path(project["root_path"]) if project["root_path"] else Path(project["workspace"]) / "files"
        try:
            path = path.resolve(strict=True)
        except OSError:
            raise HTTPException(409, "workspace folder unavailable")
        if not path.is_dir():
            raise HTTPException(409, "workspace folder unavailable")
        return path

    def run(operation, *args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except ManifestConflict as exc:
            raise HTTPException(409, str(exc))
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        except OSError:
            raise HTTPException(409, "selected workspace file unavailable")

    @router.get("")
    def status(request: Request, project_id: str):
        return run(manifests.status, project_id, root(request, project_id))

    @router.post("/bind")
    def bind(request: Request, project_id: str, body: BindIn):
        bound_root = root(request, project_id)
        if not body.confirmed:
            raise HTTPException(400, "explicit confirmation required")
        return run(manifests.bind, project_id, bound_root, replace=body.replace)

    @router.post("/scan")
    def scan(request: Request, project_id: str, body: ScanIn):
        return run(manifests.scan, project_id, root(request, project_id), body.workspace_id, body.cursor, body.paths)

    @router.post("/tombstone")
    def tombstone(request: Request, project_id: str, body: RemoveIn):
        bound_root = root(request, project_id)
        if not body.confirmed:
            raise HTTPException(400, "explicit confirmation required")
        return run(manifests.tombstone, project_id, bound_root, body.workspace_id, body.cursor,
                   body.file_id, body.revision)

    @router.post("/rename")
    def rename(request: Request, project_id: str, body: RenameIn):
        bound_root = root(request, project_id)
        if not body.confirmed:
            raise HTTPException(400, "explicit confirmation required")
        return run(manifests.rename, project_id, bound_root, body.workspace_id, body.cursor,
                   body.file_id, body.revision, body.target)

    @router.get("/changes")
    def changes(request: Request, project_id: str, workspace_id: str = Query(min_length=32, max_length=32),
                after: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=100)):
        return run(manifests.changes, project_id, root(request, project_id), workspace_id, after, limit)

    @router.post("/transfer/export")
    async def export_transfer(request: Request, project_id: str):
        bound_root = root(request, project_id)
        body = await bounded_json(request, ExportIn)
        if not body.confirmed:
            raise HTTPException(400, "explicit confirmation required")
        return await run_in_threadpool(run, transfers.export, project_id, bound_root,
                                       body.workspace_id, body.cursor, body.paths, body.tombstones)

    @router.post("/transfer/preview")
    async def preview_transfer(request: Request, project_id: str):
        bound_root = root(request, project_id)
        body = await bounded_json(request, TransferIn)
        return await run_in_threadpool(run, transfers.receive, project_id, bound_root,
                                       body.workspace_id, body.cursor, body.payload, apply=False)

    @router.post("/transfer/import")
    async def import_transfer(request: Request, project_id: str):
        bound_root = root(request, project_id)
        body = await bounded_json(request, TransferIn)
        if not body.confirmed:
            raise HTTPException(400, "explicit confirmation required")
        return await run_in_threadpool(run, transfers.receive, project_id, bound_root,
                                       body.workspace_id, body.cursor, body.payload, apply=True)

    return router
