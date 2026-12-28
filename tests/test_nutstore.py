import asyncio
import base64
import httpx
import pytest
from server.nutstore import validate,request_nutstore,DAV_BASE,MAX_BINARY

G="a"*32
O="b"*64
F=f"Paperead-v1/{G}/{O}/part000.bin"
P={"account":"synthetic@example.invalid","password":"synthetic-app-password","method":"GET","path":F}

@pytest.mark.parametrize("method,path",[("DELETE",F),("GET","../secret"),("GET","https://example.com"),("GET","Paperead-v1/%2e%2e/secret"),("PROPFIND","Paperead-v1/"),("MKCOL",F),("GET",f"Paperead-v1/{G}/{O}/other.pdf")])
def test_reject_outside_vault(method,path):
    with pytest.raises(ValueError):validate(dict(P,method=method,path=path))

def test_restrict_bodies_and_credentials():
    with pytest.raises(ValueError):validate(dict(P,body=base64.b64encode(b"data").decode()))
    with pytest.raises(ValueError):validate(dict(P,account="evil:name"))
    with pytest.raises(ValueError):validate(dict(P,method="PUT",body="not base64"))
    with pytest.raises(ValueError):validate(dict(P,method="PUT",body=base64.b64encode(b"x"*(MAX_BINARY+1)).decode()))
    assert validate(dict(P,method="PUT",body=base64.b64encode(b"x"*32).decode()))[-1]==b"x"*32

def test_fixed_host_tls_auth_no_redirect_and_no_listing():
    captured=[]
    def handler(req):
        captured.append((str(req.url),req.method,req.headers.get("depth")))
        assert req.url.host=="dav.jianguoyun.com" and req.url.scheme=="https"
        assert req.headers["authorization"].startswith("Basic ")
        return httpx.Response(302,headers={"Location":"https://example.com/steal"},content=b"secret")
    r=asyncio.run(request_nutstore(P,transport=httpx.MockTransport(handler)))
    assert r=={"status":302,"body":""} and captured==[(DAV_BASE+F,"GET",None)]
    def probe(req):
        assert str(req.url)==DAV_BASE and req.headers["depth"]=="0"
        return httpx.Response(207,content=b"<private-other-files/>")
    r=asyncio.run(request_nutstore(dict(P,method="PROPFIND",path=""),transport=httpx.MockTransport(probe)))
    assert r=={"status":207,"body":""}

def test_encrypted_bytes_transfer_and_response_cap():
    payload=b"ciphertext"*32
    def handler(req):
        if req.method=="PUT":
            assert req.content==payload
            return httpx.Response(201)
        return httpx.Response(200,content=payload)
    tr=httpx.MockTransport(handler)
    assert asyncio.run(request_nutstore(dict(P,method="PUT",body=base64.b64encode(payload).decode()),transport=tr))["status"]==201
    assert base64.b64decode(asyncio.run(request_nutstore(P,transport=tr))["body"])==payload
    with pytest.raises(ValueError):
        asyncio.run(request_nutstore(P,transport=httpx.MockTransport(lambda r:httpx.Response(200,content=b"x"*(MAX_BINARY+1)))))