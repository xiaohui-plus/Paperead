import asyncio
import json
import time
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

import pymupdf
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import babeldoc_engine as real_engine
from server.mobile_pdf_translation import MobilePdfTranslation, MAX_BYTES

URL = "/api/mobile/pdf-translate"
KEY = "synthetic-not-real-provider-key"
AUTH = {"X-Paperead-Token": "paired-secret", "X-Paperead-Local-Action": "pdf-translate"}
def headers():
    return dict(AUTH, **{"X-Paperead-Request-Id": secrets.token_hex(16),
                        "X-Paperead-Job-Token": secrets.token_hex(32),
                        "Content-Type": "application/pdf"})
def pdf(text="Source"):
    with pymupdf.open() as doc:
        doc.new_page().insert_text((72,72), text)
        return doc.tobytes()
class Engine:
    EngineError = real_engine.EngineError
    EngineCancelled = real_engine.EngineCancelled
    calls = 0
    allow = True
    hold = False
    def available(self, lang=None):
        return self.allow and lang in {None, "zh-Hans"}
    async def run(self, source, cfg, *, on_progress, should_cancel, save_pdf, timeout, qps, private_home):
        self.calls += 1
        assert cfg["api_key"] == KEY
        private_home.mkdir()
        (private_home / "cache.v1.db").write_text("temporary source excerpt")
        on_progress("translate", 1, 2)
        while self.hold:
            if should_cancel():
                raise self.EngineCancelled()
            await asyncio.sleep(.01)
        save_pdf.write_bytes(pdf("Translated synthetic PDF"))
        on_progress("done", 1, 1)
def config():
    return {"api_key": KEY, "base_url": "http://127.0.0.1:9/v1", "model": "synthetic"}
def service(tmp_path, engine=None):
    engine = engine or Engine()
    jobs = MobilePdfTranslation(tmp_path, config, paired_token="paired-secret", engine=engine)
    @asynccontextmanager
    async def lifespan(app):
        await jobs.start()
        try:
            yield
        finally:
            await jobs.close()
    app = FastAPI(lifespan=lifespan)
    app.include_router(jobs.router)
    return app, jobs, engine
def wait(client, id, h, expected):
    for _ in range(100):
        r = client.get(URL+"/"+id, headers=h)
        if r.json()["status"] == expected:
            return r.json()
        time.sleep(.02)
    raise AssertionError(r.text)

def test_lifecycle_capability_validation_and_no_plaintext_cache(tmp_path):
    app,jobs,engine = service(tmp_path)
    h=headers(); id=h["X-Paperead-Request-Id"]
    with TestClient(app) as client:
        assert client.get(URL).status_code == 403
        assert client.get(URL,headers=AUTH).json()["ready"]
        assert client.post(URL,headers={**h,"X-Paperead-Token":"wrong"},content=pdf()).status_code==403
        assert client.post(URL,headers={**h,"Content-Length":str(MAX_BYTES+1)},content=b"").status_code==413
        assert client.post(URL,headers=h,content=pdf()).status_code==202
        row=wait(client,id,h,"ready")
        assert client.post(URL,headers=h,content=b"not a second file").json()["status"]=="ready"
        assert engine.calls==1
        assert client.get(URL+"/"+id,headers={**h,"X-Paperead-Job-Token":"0"*64}).status_code==404
        artifact=client.get(URL+"/"+id+"/pdf",headers=h)
        assert artifact.status_code==200 and artifact.content.startswith(b"%PDF")
        with pymupdf.open(stream=artifact.content,filetype="pdf") as d:
            assert "Translated synthetic PDF" in d[0].get_text()
        assert not (tmp_path/id/"source.pdf").exists()
        assert not (tmp_path/id/"engine-home").exists()
        status=(tmp_path/id/"status.json").read_text()
        assert KEY not in status and h["X-Paperead-Job-Token"] not in status
        assert "token_hash" not in row
    with TestClient(app) as client:
        assert client.get(URL+"/"+id+"/pdf",headers=h).status_code==200
        assert client.delete(URL+"/"+id,headers=h).json()["status"]=="canceled"
        assert client.get(URL+"/"+id+"/pdf",headers=h).status_code==409
        assert not (tmp_path/id/"result.pdf").exists()

def test_busy_cancel_invalid_unavailable_and_expired(tmp_path):
    app,jobs,engine=service(tmp_path)
    h=headers(); id=h["X-Paperead-Request-Id"]
    with TestClient(app) as client:
        engine.allow=False
        assert client.get(URL,headers=AUTH).json()["reason"]=="engine_missing"
        assert client.post(URL,headers=h,content=pdf()).status_code==503
        engine.allow=True
        b=headers()
        assert client.post(URL,headers=b,content=b"invalid").status_code==400
        engine.hold=True
        assert client.post(URL,headers=h,content=pdf()).status_code==202
        assert client.get(URL,headers=AUTH).json()["busy"]
        assert client.post(URL,headers=headers(),content=pdf()).status_code==409
        assert client.delete(URL+"/"+id,headers=h).json()["status"]=="canceling"
        wait(client,id,h,"canceled")
        assert not (tmp_path/id/"source.pdf").exists()
        assert not (tmp_path/id/"engine-home").exists()
        jobs.rows[id]["expires_at"]=time.time()-1
        assert client.get(URL+"/"+id,headers=h).status_code==410
        assert not (tmp_path/id).exists()

def test_recovered_unfinished_job_does_not_retry(tmp_path):
    app,jobs,engine=service(tmp_path)
    h=headers(); id=h["X-Paperead-Request-Id"]
    directory=tmp_path/id
    directory.mkdir()
    import hashlib
    (directory/"status.json").write_text(json.dumps(dict(id=id,status="running",expires_at=time.time()+300,
        token_hash=hashlib.sha256(h["X-Paperead-Job-Token"].encode()).hexdigest())))
    (directory/"source.pdf").write_bytes(pdf())
    (directory/"engine-home").mkdir()
    (directory/"engine-home"/"cache.v1.db").write_text("private")
    with TestClient(app) as client:
        assert client.get(URL+"/"+id,headers=h).json()["error_code"]=="interrupted"
        assert not (directory/"source.pdf").exists() and not (directory/"engine-home").exists()
        assert engine.calls==0

def test_cancellation_before_upload_reserves_capability(tmp_path):
    app, jobs, engine = service(tmp_path)
    h = headers(); id = h["X-Paperead-Request-Id"]
    with TestClient(app) as client:
        assert client.delete(URL+"/"+id, headers=h).json()["status"] == "canceled"
        assert client.post(URL, headers=h, content=pdf()).json()["status"] == "canceled"
        assert client.post(URL, headers={**h,"X-Paperead-Job-Token":"1"*64}, content=pdf()).status_code == 404
        assert engine.calls == 0
