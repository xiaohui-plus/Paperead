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
    monkeypatch.setattr(p.httpx,"AsyncClient",lambda **kwargs:real(transport=httpx.MockTransport(respond),**{k:v for k,v in kwargs.items() if k != "transport"}))
    async def run():
        r=await p.relay({"blocks":[{"kind":"para","text":"arXiv: 2401.00001"}]},tmp_path)
        assert r.headers["cache-control"]=="no-store" and r.headers["content-length"]==str(len(BODY))
        assert b"".join([x async for x in r.body_iterator])==BODY
        await r.background()
        assert p.SLOTS._value==2
        assert list(tmp_path.iterdir())==[]
    asyncio.run(run())


@pytest.mark.parametrize("conference,url,expected",[
    ("ICML2025","https://proceedings.mlr.press/v267/example25a.html","https://proceedings.mlr.press/v267/example25a/example25a.pdf"),
    ("CVPR2026","https://openaccess.thecvf.com/content/CVPR2026/html/Example_Paper_CVPR_2026_paper.html","https://openaccess.thecvf.com/content/CVPR2026/papers/Example_Paper_CVPR_2026_paper.pdf"),
    ("ICCV2025","https://openaccess.thecvf.com/content/ICCV2025/html/Example_Paper_ICCV_2025_paper.html","https://openaccess.thecvf.com/content/ICCV2025/papers/Example_Paper_ICCV_2025_paper.pdf"),
    ("ACL2026","https://aclanthology.org/2026.acl-long.42/","https://aclanthology.org/2026.acl-long.42.pdf"),
    ("ECCV2024","https://www.ecva.net/papers/eccv_2024/papers_ECCV/papers/12345.pdf","https://www.ecva.net/papers/eccv_2024/papers_ECCV/papers/12345.pdf"),
    ("AAAI2026","https://ojs.aaai.org/index.php/AAAI/article/download/12345/23456","https://ojs.aaai.org/index.php/AAAI/article/download/12345/23456"),
])
def test_conference_expansion(tmp_path,conference,url,expected):
    candidates=p.official_candidates({"conference":conference,"blocks":[{"kind":"para","text":url}]},tmp_path)
    assert candidates[0]==expected
    if conference=="ICML2025":
        assert candidates[1]=="https://raw.githubusercontent.com/mlresearch/v267/main/assets/example25a/example25a.pdf"
    else:
        assert candidates==[expected]

def test_exact_multiconference_index(tmp_path):
    url="https://aclanthology.org/2025.acl-long.42.pdf"
    (tmp_path/p.MULTI_INDEX).write_text(json.dumps({"ACL2025":{"test paper":[url,"https://evil.test/test.pdf"]}}))
    note={"title":"Test Paper","conference":"ACL2025","blocks":[]}
    assert p.official_candidates(note,tmp_path)==[url]
    assert p.official_candidates({**note,"conference":"ACL2026"},tmp_path)==[]
    assert p.official_candidates({**note,"title":"Test Paper Extended"},tmp_path)==[]

@pytest.mark.parametrize("url",[
    "https://arxiv.org/redirect?url=http://127.0.0.1",
    "https://arxiv.org/pdf/2401.00001?url=x",
    "https://arxiv.org/pdf/../private.pdf",
    "https://aclanthology.org/%2e%2e/private.pdf",
    "https://openreview.net/pdf?id=x&url=y",
    "https://ojs.aaai.org/index.php/AAAI/article/view/123",
    "https://openaccess.thecvf.com/admin/test.pdf",
])
def test_restrict_pdf_routes(url):
    assert not p.allowed(url)

def test_dns_rejects_private_and_mixed_answers(monkeypatch):
    import socket
    async def run():
        loop=asyncio.get_running_loop()
        def dns(*addresses):
            async def resolve(*args,**kwargs):
                return [(socket.AF_INET,socket.SOCK_STREAM,6,"",(address,443)) for address in addresses]
            return resolve
        monkeypatch.setattr(loop,"getaddrinfo",dns("8.8.8.8"))
        assert await p.resolve_public_ip("arxiv.org")=="8.8.8.8"
        for addresses in [("127.0.0.1",),("169.254.169.254",),("8.8.8.8","10.0.0.1"),("100.64.0.1",)]:
            monkeypatch.setattr(loop,"getaddrinfo",dns(*addresses))
            with pytest.raises(HTTPException):
                await p.resolve_public_ip("arxiv.org")
    asyncio.run(run())

def test_pinned_transport_keeps_tls_hostname(monkeypatch):
    async def resolve(host):
        assert host=="arxiv.org"
        return "8.8.8.8"
    async def underlying(self,request):
        assert request.url.host=="8.8.8.8"
        assert request.headers["Host"]=="arxiv.org"
        assert request.extensions["sni_hostname"]=="arxiv.org"
        return httpx.Response(200)
    monkeypatch.setattr(p,"resolve_public_ip",resolve)
    monkeypatch.setattr(httpx.AsyncHTTPTransport,"handle_async_request",underlying)
    async def run():
        async with p.PublicPDFTransport() as transport:
            request=httpx.Request("GET",PUBLIC)
            await transport.handle_async_request(request)
            assert request.url.host=="arxiv.org"
    asyncio.run(run())

def test_builder_exact_title_and_real_metadata():
    import runpy
    from pathlib import Path
    build=runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/build-public-note-pdf-index.py"))["build"]
    # Official ACL Anthology and PMLR publication metadata, no PDF downloaded.
    rows=[
        {"conference":"ACL2025","title":"Efficient Long Context Language Model Retrieval with Compression","url":"https://aclanthology.org/2025.acl-long.740/"},
        {"conference":"ICML2025","title":"Automatically Interpreting Millions of Features in Large Language Models","url":"https://raw.githubusercontent.com/mlresearch/v267/main/assets/paulo25a/paulo25a.pdf"},
        {"conference":"ACL2025","title":"Ambiguous","url":"https://aclanthology.org/2025.acl-long.1/"},
        {"conference":"ACL2025","title":"Ambiguous","url":"https://aclanthology.org/2025.acl-long.2/"},
        {"conference":"ACL2025","title":"Invalid","url":"https://raw.githubusercontent.com/other/project/main/private.pdf"},
    ]
    result=build(rows)
    assert result["ACL2025"]=={"efficient long context language model retrieval with compression":["https://aclanthology.org/2025.acl-long.740.pdf"]}
    assert result["ICML2025"]=={"automatically interpreting millions of features in large language models":["https://raw.githubusercontent.com/mlresearch/v267/main/assets/paulo25a/paulo25a.pdf"]}

def test_acl_official_xml_parser(tmp_path):
    import runpy
    from pathlib import Path
    parser=runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/build-public-note-pdf-index.py"))["acl_xml_rows"]
    xml=tmp_path/"acl.xml"
    xml.write_text('<collection id="2025.acl"><volume id="long"><paper id="0"><title>Front Matter</title><pdf/></paper><paper id="1"><title>Test <fixed-case>AI</fixed-case></title><pdf hash="abc"/></paper><paper id="2"><title>No PDF</title></paper></volume></collection>')
    assert list(parser(xml))==[{"conference":"ACL2025","title":"Test AI","url":"https://aclanthology.org/2025.acl-long.1.pdf"}]

def test_ecva_official_html_parser(tmp_path):
    import runpy
    from pathlib import Path
    parser=runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/build-public-note-pdf-index.py"))["ecva_html_rows"]
    html=tmp_path/"ecva.html"
    html.write_text('<dt class="ptitle"><a href="papers/eccv_2024/papers_ECCV/html/4_ECCV_2024_paper.php">Test <b>AI</b></a></dt><dd>Author</dd><dd><a href="papers/eccv_2024/papers_ECCV/papers/00004.pdf">pdf</a><a href="papers/eccv_2024/papers_ECCV/papers/00004-supp.pdf">supp</a></dd>')
    assert parser(html)==[{"conference":"ECCV2024","title":"Test AI","url":"https://www.ecva.net/papers/eccv_2024/papers_ECCV/papers/00004.pdf"}]
