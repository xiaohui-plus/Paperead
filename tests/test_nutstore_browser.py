import asyncio
import base64
import httpx
import pytest
from server.nutstore import validate_browse,request_nutstore,DAV_BASE

BASE={"account":"synthetic@example.invalid","password":"fixture","path":"","body":""}

@pytest.mark.parametrize("path", [[".."],["资料","../secret"],["%2e%2e"],["a/b"],["a\\b"],["Paperead-v1"],["paperead-v1","x"],["a\n"],[""],["https://wrong"]])
def test_browser_rejects_unsafe_segments(path):
    with pytest.raises(ValueError):validate_browse(dict(BASE,method="LIST",segments=path))

def test_browse_quoting_and_read_only_range():
    calls=[]
    def handler(req):
        calls.append(req)
        assert req.url.host=="dav.jianguoyun.com" and req.url.scheme=="https"
        if req.method=="PROPFIND":
            assert req.headers["depth"]=="1"
            return httpx.Response(207,content=b"<DAV/>")
        assert req.headers["range"]=="bytes=0-3" and req.headers["if-match"]=='"fixture"'
        return httpx.Response(206,content=b"%PDF",headers={"Content-Range":"bytes 0-3/10"})
    tr=httpx.MockTransport(handler)
    listed=asyncio.run(request_nutstore(dict(BASE,method="LIST",segments=["研究 资料"]),transport=tr))
    assert base64.b64decode(listed["body"])==b"<DAV/>"
    value=asyncio.run(request_nutstore(dict(BASE,method="READ",segments=["研究 资料","文章.pdf"],offset=0,length=4,ifMatch='"fixture"'),transport=tr))
    assert value["status"]==206 and value["range"]=="bytes 0-3/10"
    assert "%E7" in str(calls[0].url) and "%20" in str(calls[0].url)
    assert base64.b64decode(value["body"])==b"%PDF"

@pytest.mark.parametrize("path,offset,length",[(["private.txt"],0,4),(["file.pdf"],-1,4),(["file.pdf"],0,0),(["file.pdf"],0,5*1024*1024),(["file.pdf"],200*1024*1024,1)])
def test_browse_rejects_non_document_and_bad_ranges(path,offset,length):
    with pytest.raises(ValueError):validate_browse(dict(BASE,method="READ",segments=path,offset=offset,length=length))