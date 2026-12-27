import asyncio
import json
import httpx
import pytest
from fastapi import HTTPException
from server import public_note_pdf as p

PUBLIC="https://arxiv.org/pdf/2401.00001"
BODY=b"%PDF-1.7\n"+b"test contents\n"+b"%%EOF\n"

class Bytes(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield BODY

def test_exact_public_proceedings_and_unrelated_links(tmp_path):
    note={"title":"3D-aware  Test","conference":"ICLR2026","blocks":[
        {"kind":"title","text":"Example"},
        {"kind":"para","text":"**OpenReview**: https://openreview.net/forum?id=Ab123"},
        {"kind":"heading","text":"References"},
        {"kind":"para","text":"https://arxiv.org/abs/2401.00001"}]}
    target="/paper_files/paper/2026/file/"+("a"*32)+"-Paper-Conference.pdf"
    (tmp_path/p.INDEX).write_text(json.dumps({"3d-aware test":target}),encoding="utf8")
    assert p.official_candidates(note,tmp_path)==["https://proceedings.iclr.cc"+target,"https://openreview.net/pdf?id=Ab123"]
    note["title"]="A different title"
    assert p.official_candidates(note,tmp_path)==["https://openreview.net/pdf?id=Ab123"]
    assert not p.allowed("https://proceedings.iclr.cc/private.pdf")
    for url in ["http://arxiv.org/pdf/2401.00001","https://arxiv.org@127.0.0.1/pdf/x","https://arxiv.org:81/pdf/x","https://evil.example/a.pdf"]:
        assert not p.allowed(url)

@pytest.mark.parametrize("kind",["valid","redirect","html","oversize","forbidden"])
def test_open_pdf(kind,monkeypatch):
    monkeypatch.setattr(p,"NEXT_REQUEST",{})
    called=[]
    def respond(req):
        called.append(str(req.url))
        if kind=="redirect": return httpx.Response(302,headers={"location":"http://169.254.169.254/"})
        if kind=="html": return httpx.Response(200,stream=httpx.ByteStream(b"<html>blocked</html>"))
        if kind=="oversize": return httpx.Response(200,headers={"content-length":str(p.MAX_BYTES+1)},stream=Bytes())
        if kind=="forbidden": return httpx.Response(403)
        return httpx.Response(200,headers={"content-length":str(len(BODY))},stream=Bytes())
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond),follow_redirects=False) as c:
            if kind=="valid":
                response,iterator,first,length=await p.open_pdf(c,PUBLIC)
                assert first==BODY and length==len(BODY)
                assert [x async for x in iterator]==[]
                await response.aclose()
            else:
                with pytest.raises(HTTPException) as exc: await p.open_pdf(c,PUBLIC)
                assert exc.value.status_code=={"redirect":502,"html":415,"oversize":413,"forbidden":404}[kind]
            assert called==[PUBLIC]
    asyncio.run(run())

def test_relay_closes_slot_and_preserves_file(monkeypatch,tmp_path):
    monkeypatch.setattr(p,"NEXT_REQUEST",{})
    monkeypatch.setattr(p,"SLOTS",asyncio.Semaphore(2))
    def respond(req):
        assert str(req.url)==PUBLIC
        assert "authorization" not in req.headers and "cookie" not in req.headers
        return httpx.Response(200,headers={"content-length":str(len(BODY))},stream=Bytes())
    real=httpx.AsyncClient
    monkeypatch.setattr(p.httpx,"AsyncClient",lambda **kwargs:real(transport=httpx.MockTransport(respond),**kwargs))
    async def run():
        r=await p.relay({"blocks":[{"kind":"para","text":"arXiv: 2401.00001"}]},tmp_path)
        assert r.headers["cache-control"]=="no-store" and r.headers["content-length"]==str(len(BODY))
        assert b"".join([x async for x in r.body_iterator])==BODY
        await r.background()
        assert p.SLOTS._value==2
        assert list(tmp_path.iterdir())==[]
    asyncio.run(run())
