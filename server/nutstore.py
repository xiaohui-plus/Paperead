"""Local-only Nutstore WebDAV bridge. No arbitrary hosts, listing, deletes, or redirects."""
from __future__ import annotations
import base64
import binascii
import json
import re
import httpx
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

DAV_BASE = "https://dav.jianguoyun.com/dav/"
MAX_BINARY = 4 * 1024 * 1024 + 64
MAX_JSON = 6 * 1024 * 1024
ROOT = "Paperead-v1/"
GROUP = re.compile(r"Paperead-v1/[0-9a-f]{32}/")
OBJECT = re.compile(r"Paperead-v1/[0-9a-f]{32}/[0-9a-f]{64}/")
FILE = re.compile(r"Paperead-v1/[0-9a-f]{32}/[0-9a-f]{64}/(?:manifest\.bin|part[0-9]{3}\.bin)")
PROBE = b'<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>'

def validate(payload: dict):
    if not isinstance(payload,dict): raise ValueError("invalid request")
    method, path = payload.get("method"), payload.get("path")
    user, password = payload.get("account"), payload.get("password")
    if not isinstance(user,str) or not isinstance(password,str) or not 0<len(user)<=254 or not 0<len(password)<=256 or ":" in user or any(ord(c)<32 or ord(c)==127 for c in user+password):
        raise ValueError("invalid credentials")
    if not isinstance(path,str) or len(path)>180: raise ValueError("invalid path")
    if method=="PROPFIND": allowed=path==""
    elif method=="MKCOL": allowed=path==ROOT or GROUP.fullmatch(path) or OBJECT.fullmatch(path)
    elif method in ("GET","PUT"): allowed=FILE.fullmatch(path)
    else: allowed=False
    if not allowed: raise ValueError("invalid operation")
    body=payload.get("body","")
    if not isinstance(body,str) or len(body)>MAX_JSON: raise ValueError("invalid body")
    if method!="PUT" and body: raise ValueError("unexpected body")
    try: data=base64.b64decode(body,validate=True)
    except (binascii.Error,ValueError): raise ValueError("invalid ciphertext") from None
    if len(data)>MAX_BINARY or (method=="PUT" and len(data)<29): raise ValueError("invalid ciphertext")
    return method,path,user,password,data

async def request_nutstore(payload: dict, *, transport=None):
    method,path,user,password,body=validate(payload)
    headers={"Accept":"*/*"}
    if method=="PROPFIND": headers.update(Depth="0", **{"Content-Type":"application/xml"}); body=PROBE
    elif method=="PUT": headers["Content-Type"]="application/octet-stream"
    # Read only the response code for non-downloads; never return WebDAV XML or server error bodies.
    async with httpx.AsyncClient(transport=transport,timeout=httpx.Timeout(45,connect=10),follow_redirects=False,trust_env=False) as client:
        async with client.stream(method,DAV_BASE+path,auth=httpx.BasicAuth(user,password),headers=headers,content=body) as response:
            status=response.status_code
            data=bytearray()
            if method=="GET" and status==200:
                async for chunk in response.aiter_bytes():
                    if len(data)+len(chunk)>MAX_BINARY: raise ValueError("cloud object exceeds limit")
                    data.extend(chunk)
            return {"status":status,"body":base64.b64encode(data).decode("ascii")}

async def nutstore_endpoint(request: Request):
    if not request.client or request.client.host not in {"127.0.0.1","::1","localhost","testclient"} or request.headers.get("X-Paperead-Local-Action")!="nutstore":
        raise HTTPException(403,"local access only")
    body=bytearray()
    async for chunk in request.stream():
        if len(body)+len(chunk)>MAX_JSON+4096: raise HTTPException(413,"request too large")
        body.extend(chunk)
    try:
        payload=json.loads(body)
        result=await request_nutstore(payload)
    except (ValueError,TypeError,UnicodeError):
        raise HTTPException(400,"invalid Nutstore request") from None
    except httpx.HTTPError:
        raise HTTPException(502,"Nutstore unavailable") from None
    return JSONResponse(result,headers={"Cache-Control":"no-store"})