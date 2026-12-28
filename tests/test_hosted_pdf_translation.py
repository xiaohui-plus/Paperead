import time, secrets
from fastapi.testclient import TestClient
from server.hosted_pdf_translation import make_app, PREFIX, HOSTED_BYTES
from test_mobile_pdf_translation import Engine, pdf, KEY

SECRET="a"*64
def headers(**extra):
    return {"X-Paperead-Local-Action":"pdf-translate","X-Paperead-Worker-Relay":SECRET,
        "X-Paperead-Client-IP":"203.0.113.3","X-Paperead-Request-Id":secrets.token_hex(16),
        "X-Paperead-Job-Token":secrets.token_hex(32),"Content-Type":"application/pdf",
        "X-Paperead-Model-Key":KEY,"X-Paperead-Model-Base":"https://api.deepseek.com/v1",
        "X-Paperead-Model-Name":"deepseek-flash",**extra}
def test_official_byok_secure_lifecycle(tmp_path):
    engine=Engine()
    with TestClient(make_app(tmp_path,SECRET,engine=engine,ready=lambda: True)) as c:
        h=headers();id=h["X-Paperead-Request-Id"]
        assert c.get(PREFIX).status_code==403
        probe=c.get(PREFIX,headers={k:v for k,v in h.items() if not k.startswith("X-Paperead-Model")}).json()
        assert probe["ready"] and probe["worker"]=="official-compute" and probe["max_pages"]==20
        bad={**h,"X-Paperead-Model-Base":"http://127.0.0.1:1234"}
        assert c.post(PREFIX,headers=bad,content=pdf()).status_code==400
        bad={**h,"X-Paperead-Model-Key":"stored:model:secret"}
        assert c.post(PREFIX,headers=bad,content=pdf()).status_code==400
        assert c.post(PREFIX,headers={**h,"X-Paperead-Worker-Relay":"b"*64},content=pdf()).status_code==403
        assert not list(tmp_path.iterdir())
        assert c.post(PREFIX,headers=h,content=pdf()).status_code==202
        status_headers={k:v for k,v in h.items() if not k.startswith("X-Paperead-Model")}
        for _ in range(100):
            row=c.get(PREFIX+"/"+id,headers=status_headers).json()
            if row["status"]=="ready":break
            time.sleep(.02)
        assert row["status"]=="ready" and KEY not in str(row)
        assert KEY not in (tmp_path/id/"status.json").read_text()
        assert not (tmp_path/id/"source.pdf").exists()
        assert not (tmp_path/id/"engine-home").exists()
        assert c.get(PREFIX+"/"+id+"/pdf",headers={**status_headers,"X-Paperead-Job-Token":"0"*64}).status_code==404
        assert c.get(PREFIX+"/"+id+"/pdf",headers=status_headers).content.startswith(b"%PDF")
        assert c.delete(PREFIX+"/"+id,headers=status_headers).json()["status"]=="canceled"
        assert c.delete(PREFIX+"/"+secrets.token_hex(16),headers=h).status_code==404
def test_official_resource_limit_and_provider_strictness(tmp_path):
    engine=Engine()
    with TestClient(make_app(tmp_path,SECRET,engine=engine,ready=lambda: False)) as c:
        h=headers()
        assert c.get(PREFIX,headers=h).json()["reason"]=="insufficient_resources"
        assert c.post(PREFIX,headers=h,content=pdf()).status_code==503
        assert engine.calls==0
    with TestClient(make_app(tmp_path,SECRET,engine=Engine(),ready=lambda:True)) as c:
        h=headers()
        for url in ["https://api.deepseek.com.evil.example/v1","https://api.deepseek.com/v1?x=1","https://api.deepseek.com:444/v1","https://a@api.deepseek.com/v1"]:
            assert c.post(PREFIX,headers={**h,"X-Paperead-Model-Base":url},content=pdf()).status_code==400
        assert c.post(PREFIX,headers={**h,"Content-Length":str(HOSTED_BYTES+1)},content=b"").status_code==413


def test_hosted_phase_uses_verified_completed_pages_only(tmp_path,monkeypatch):
    import asyncio
    import pymupdf as fitz
    from server import hosted_pdf_engine as h
    source=tmp_path/"source.pdf";dest=tmp_path/"dest.pdf"
    with fitz.open() as doc:
        for i in range(2):
            page=doc.new_page()
            page.insert_text((60,100),f"Synthetic source page {i}",fontsize=12)
        doc.save(source)
    monkeypatch.setattr(h.Path,"symlink_to",lambda self,*a,**kw:self.mkdir())
    seen=[]
    async def process(part,out,temp,cfg,env,deadline,should_cancel,report):
        for stage in ("parse","parse","translate","translate","unknown","typeset","save"):
            report(stage,999,999)  # must not leak stage counters into page progress
        with fitz.open(part) as original, fitz.open() as translated:
            page=translated.new_page(width=original[0].rect.width,height=original[0].rect.height)
            page.insert_text((60,100),"测试译文",fontname="china-s",fontsize=12)
            translated.save(out/"part.mono.no_watermark.pdf")
    monkeypatch.setattr(h,"_process",process)
    async def run():
        await h.run(source,{"lang":"zh-Hans"},on_progress=lambda *args:seen.append(args),should_cancel=lambda:False,save_pdf=dest,timeout=30,qps=2,private_home=tmp_path/"job")
    asyncio.run(run())
    phases=["prepare","parsing","translate","typesetting","saving"]
    assert seen==[(stage,0,2) for stage in phases]+[("pages",1,2)]+[(stage,1,2) for stage in phases]+[("pages",2,2)]
