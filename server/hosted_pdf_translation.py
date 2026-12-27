"""Official BYOK PDF translation node, bound to loopback behind a trusted TLS relay."""
from __future__ import annotations
import hashlib
import hmac
import ipaddress
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from .mobile_pdf_translation import MobilePdfTranslation, ID, TOKEN
from . import hosted_pdf_engine

PREFIX="/api/paperead/pdf-translation-v1"
# No arbitrary user-supplied URLs: exact HTTPS paths to known API providers.
PROVIDERS=frozenset({
    "https://api.deepseek.com/v1","https://api.deepseek.com",
    "https://open.bigmodel.cn/api/paas/v4","https://api.moonshot.cn/v1",
    "https://ark.cn-beijing.volces.com/api/v3","https://dashscope.aliyuncs.com/compatible-mode/v1",
    "https://api.siliconflow.cn/v1","https://api.openai.com/v1"
})
MODEL=re.compile(r"[A-Za-z0-9._:/-]{1,160}")
KEY=re.compile(r"[!-~]{8,512}")
HOSTED_PAGES=20
HOSTED_BYTES=15*1024**2

def model_config(request:Request,lang:str):
    key=request.headers.get("x-paperead-model-key","")
    base=request.headers.get("x-paperead-model-base","").rstrip("/")
    model=request.headers.get("x-paperead-model-name","")
    if not KEY.fullmatch(key) or key.startswith(("env:","stored:")):raise HTTPException(400,"model_key_required")
    if base not in PROVIDERS or not MODEL.fullmatch(model):raise HTTPException(400,"provider_not_supported")
    return {"api_key":key,"base_url":base,"model":model,"lang":lang}

def resource_ready():
    try:
        with open("/proc/meminfo",encoding="ascii") as f:
            line=next(s for s in f if s.startswith("MemAvailable:"))
        return int(line.split()[1])>=850*1024
    except (OSError,StopIteration,ValueError):
        return False

class HostedTranslation(MobilePdfTranslation):
    def __init__(self,root,secret,*,engine=hosted_pdf_engine,ready=resource_ready):
        if not TOKEN.fullmatch(secret):raise RuntimeError("relay secret required")
        self.secret=secret
        self._daily=[]
        super().__init__(root,lambda:{},engine=engine,resource_ready=ready,
            max_bytes=HOSTED_BYTES,max_pages=HOSTED_PAGES,max_jobs=5,qps=2,worker="official-compute",prefix=PREFIX)
    def _auth(self,request):
        if not request.client or request.client.host not in {"127.0.0.1","::1","testclient"}:raise HTTPException(403,"forbidden")
        if request.headers.get("x-paperead-local-action")!="pdf-translate" or not hmac.compare_digest(request.headers.get("x-paperead-worker-relay",""),self.secret):
            raise HTTPException(403,"forbidden")
        try:ipaddress.ip_address(request.headers.get("x-paperead-client-ip",""))
        except ValueError:raise HTTPException(403,"forbidden")
    def _availability(self,lang):
        if not self.resource_ready():return "insufficient_resources"
        if not self.engine.available(lang):return "engine_missing" if not self.engine.available() else "unsupported_language"
        return ""
    def _job_config(self,request,lang):
        return model_config(request,lang)
    def _limit(self,request):
        now=time.time()
        self._daily=[(t,tag) for t,tag in self._daily if now-t<86400]
        tag=hmac.new(self.secret.encode(),request.headers["x-paperead-client-ip"].encode(),"sha256").hexdigest()
        if len(self._daily)>=20 or sum(1 for t,a in self._daily if a==tag and now-t<3600)>=3:
            raise HTTPException(429,"compute_quota")
        self._daily.append((now,tag))
    async def create(self,request:Request,lang:str="zh-Hans"):
        self._auth(request)
        id=request.headers.get("x-paperead-request-id","")
        token=request.headers.get("x-paperead-job-token","")
        if id not in self.rows and ID.fullmatch(id) and TOKEN.fullmatch(token) and not self.busy:
            # Validate before admitting a new upload. Quota counts attempts to
            # prevent repeated malformed PDF uploads from consuming resources.
            model_config(request,lang).clear()
            self._limit(request)
        return await super().create(request,lang)
    async def cancel(self,request:Request,id:str):
        self._auth(request)
        if id not in self.rows:
            # Unknown IDs cannot create disk records or exhaust job slots on
            # an internet-facing service. A client must check again if upload
            # was already in flight.
            raise HTTPException(404,"job_not_found")
        return await super().cancel(request,id)

def make_app(root,secret,**kwargs):
    jobs=HostedTranslation(Path(root),secret,**kwargs)
    @asynccontextmanager
    async def lifespan(app):
        await jobs.start()
        try:yield
        finally:await jobs.close()
    app=FastAPI(lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
    app.add_middleware(CORSMiddleware,allow_origins=["https://paperead.cn","https://translate.paperead.cn","https://tauri.localhost","http://tauri.localhost","tauri://localhost","http://localhost:8010","http://127.0.0.1:8010"],allow_methods=["GET","POST","DELETE","OPTIONS"],allow_headers=["Content-Type","X-Paperead-Local-Action","X-Paperead-Job-Token","X-Paperead-Request-Id","X-Paperead-Model-Key","X-Paperead-Model-Base","X-Paperead-Model-Name"])
    app.include_router(jobs.router)
    return app

def create_app():
    return make_app(os.environ.get("PAPEREAD_PDF_JOBS","/var/lib/paperead-pdf-worker/jobs"),os.environ.get("PAPEREAD_PDF_RELAY_TOKEN",""))
