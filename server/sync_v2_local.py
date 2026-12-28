"""Loopback adapter between the v2 client and the desktop library."""
from __future__ import annotations
import hashlib
import asyncio
import threading
import json
import re
import socket
import uuid
from pathlib import Path
from fastapi import APIRouter, HTTPException, Request, File, Form, UploadFile
from fastapi.responses import FileResponse, Response
from .device_sync_v2 import start_lan

SAFE_ID = re.compile(r"^[a-zA-Z0-9_-]{1,100}$")

def build_sync_v2_local_router(store, data_dir: Path, addresses, schedule_parse=None):
    router = APIRouter(prefix="/api/sync/v2/local", tags=["device-sync-v2"])
    state_path = data_dir / "device-sync-v2-state.json"
    hashes = {}
    import_lock=threading.Lock()

    def local(req: Request):
        if not req.client or req.client.host not in {"127.0.0.1", "::1", "localhost", "testclient"}:
            raise HTTPException(403, "仅允许本机同步引擎访问")

    def paper(id: str):
        if not SAFE_ID.fullmatch(id):
            raise HTTPException(404, "文献不存在")
        row = store.get(id)
        if not row or row.get("project_id"):
            raise HTTPException(404, "文献不存在")
        return row

    @router.post("/start")
    def start(request: Request):
        local(request)
        try: port = start_lan(data_dir / "device-sync-lan")
        except OSError: raise HTTPException(503, "局域网同步端口不可用")
        return {"port": port, "addresses": addresses(), "name": socket.gethostname()}

    @router.get("/state")
    def read_state(request: Request):
        local(request)
        try: return json.loads(state_path.read_text(encoding="utf-8"))
        except FileNotFoundError: return {}
        except (OSError, ValueError): raise HTTPException(500, "同步状态不可读，未覆盖原文件")

    @router.put("/state")
    async def write_state(request: Request):
        local(request)
        body = await request.body()
        if len(body) > 24 * 1024 * 1024: raise HTTPException(413, "同步状态超过上限")
        try: value = json.loads(body)
        except ValueError: raise HTTPException(400, "无效同步状态")
        if not isinstance(value,dict): raise HTTPException(400,"无效同步状态")
        temp=state_path.with_name(state_path.name+"."+uuid.uuid4().hex+".tmp")
        try:
            temp.write_bytes(body);temp.replace(state_path)
        finally: temp.unlink(missing_ok=True)
        return {"ok":True}

    from .nutstore import nutstore_endpoint
    router.add_api_route("/nutstore", nutstore_endpoint, methods=["POST"])

    @router.get("/snapshot")
    def snapshot(request: Request):
        local(request)
        rows=[]
        for row in store.list():
            id=row["id"];original=store.pdf_path(id)
            if not original or not original.is_file():continue
            stat=original.stat()
            key=(stat.st_size,stat.st_mtime_ns)
            cached=hashes.get(id)
            if not cached or cached[:2]!=key:
                # Only hash on initial opt-in / actual file change, in bounded streaming reads.
                h=hashlib.sha256()
                with original.open("rb") as file:
                    for block in iter(lambda:file.read(1024*1024),b""):h.update(block)
                cached=(*key,h.hexdigest());hashes[id]=cached
            rows.append({"id":id,"title":row.get("title") or "未命名","authors":row.get("authors") or "",
                "filename":row.get("filename") or (id+".pdf"),"pages":row.get("pages") or 0,
                "size":stat.st_size,"hash":cached[2],"folderId":row.get("folder_id"),
                "createdAt":int((row.get("created_at") or 0)*1000),
                "progress":{"pct":row.get("read_pct") or 0,"page":row.get("read_page") or 0,"block_id":row.get("read_block") or ""},
                "annotations":store.list_annotations(id)})
        return {"papers":rows,"folders":store.list_folders()}

    @router.get("/file/{id}")
    def source_file(request: Request,id: str):
        local(request);paper(id)
        path=store.pdf_path(id)
        if not path or not path.is_file():raise HTTPException(404,"原件不存在")
        return FileResponse(path,media_type="application/pdf")

    @router.post("/import/{id}")
    async def import_original(request: Request,id: str,file: UploadFile=File(...),expected_hash: str=Form(...),folder_id: str|None=Form(None)):
        local(request)
        if not SAFE_ID.fullmatch(id) or not re.fullmatch(r"[a-f0-9]{64}",expected_hash):raise HTTPException(400,"无效文献标识")
        try:body=await file.read(200*1024*1024+1)
        finally:await file.close()
        if not body or len(body)>200*1024*1024 or hashlib.sha256(body).hexdigest()!=expected_hash:raise HTTPException(400,"原件完整性校验失败")
        def commit():
            import pymupdf
            with import_lock:
                existing=next((r for r in store.list() if r.get("sync_v2_id")==id),None)
                if existing:
                    if existing.get("pdf_sha256")!=expected_hash:raise HTTPException(409,"同一同步文献内容冲突")
                    return existing,False
                try:
                    with pymupdf.open(stream=body,filetype="pdf") as doc:
                        if not doc.is_pdf or doc.needs_pass or doc.page_count<1:raise ValueError("invalid PDF")
                except Exception:raise HTTPException(400,"不是可阅读的 PDF")
                meta={"sync_v2_id":id}
                if folder_id and store.get_folder(folder_id):meta["folder_id"]=folder_id
                name=re.sub(r"[\\/:\x00-\x1f]","_",file.filename or "document.pdf")[:240]
                return store.add(name,body,meta),True
        row,new=await asyncio.to_thread(commit)
        if new and schedule_parse:schedule_parse(row["id"])
        return {"id":row["id"]}

    @router.get("/chunk/{id}")
    def source_chunk(request: Request,id: str,part: int):
        local(request);paper(id)
        path=store.pdf_path(id)
        if not path or not path.is_file():raise HTTPException(404,"原件不存在")
        size=4*1024*1024
        if part<0 or part*size>=path.stat().st_size:raise HTTPException(416,"分块范围无效")
        with path.open("rb") as file:file.seek(part*size);data=file.read(size)
        return Response(data,media_type="application/octet-stream",headers={"Cache-Control":"no-store"})

    @router.post("/mark/{id}")
    async def mark(request: Request,id: str):
        local(request);paper(id)
        body=await request.body()
        if len(body)>256*1024:raise HTTPException(413,"批注超过上限")
        try:value=json.loads(body)
        except ValueError:raise HTTPException(400,"无效批注")
        if not isinstance(value,dict):raise HTTPException(400,"无效批注")
        mark_id=value.get("id")
        if not isinstance(mark_id,str) or not SAFE_ID.fullmatch(mark_id):raise HTTPException(400,"无效批注 ID")
        entry=value.get("annotation")
        if entry is not None:
            if not isinstance(entry,dict) or entry.get("id")!=mark_id:raise HTTPException(400,"无效批注")
            keys={"id","block_id","source","start","end","quote","color","kind","line_style","note","pair","page","rects","strokes","pdf_side","url","link_page","created_at","updated_at"}
            entry={k:v for k,v in entry.items() if k in keys}
            if not isinstance(entry.get("quote",""),str) or not isinstance(entry.get("note",""),str):raise HTTPException(400,"无效批注文本")
            if entry.get("source") not in ("en","zh"):raise HTTPException(400,"无效批注来源")
            # Existing geometry is preserved rather than recreating a new annotation ID.
        with store._lock:
            rows=store.list_annotations(id)
            updated=[r for r in rows if r.get("id")!=mark_id]
            if entry is not None:updated.append(entry)
            if updated!=rows:
                dest=store.annotations_path(id)
                tmp=dest.with_name(dest.name+"."+uuid.uuid4().hex+".tmp")
                try:tmp.write_text(json.dumps(updated,ensure_ascii=False,indent=1),encoding="utf-8");tmp.replace(dest)
                finally:tmp.unlink(missing_ok=True)
        return {"ok":True}
    return router
