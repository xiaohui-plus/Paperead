"""Local-only Nutstore WebDAV bridge: user-directed read browsing and encrypted vault writes."""
from __future__ import annotations
import base64
import binascii
import json
import re
from urllib.parse import quote
import httpx
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

DAV_BASE = "https://dav.jianguoyun.com/dav/"
MAX_BINARY = 4 * 1024 * 1024 + 64
MAX_JSON = 6 * 1024 * 1024
MAX_FILE = 200 * 1024 * 1024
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

def validate_browse(payload: dict):
    """Paths are decoded segment arrays, never URLs or server-supplied hrefs."""
    method=payload.get("method")
    _,_,user,password,_=validate(dict(payload,method="PROPFIND",path="",body=""))
    segments=payload.get("segments")
    if payload.get("body") or not isinstance(segments,list) or len(segments)>32:
        raise ValueError("invalid browse path")
    for part in segments:
        if not isinstance(part,str) or not part or part in (".","..") or len(part.encode("utf8"))>255 or re.search(r"%[0-9a-fA-F]{2}",part) or any(ord(c)<32 or ord(c)==127 or c in "/\\" for c in part):
            raise ValueError("invalid browse path")
    if segments and segments[0].casefold()=="paperead-v1": raise ValueError("reserved encrypted vault")
    path="/".join(quote(part,safe="") for part in segments)
    if len(path)>4096: raise ValueError("path too long")
    if method=="LIST":return "PROPFIND",path+("/" if path else ""),user,password,None
    if method!="READ" or not segments or not segments[-1].lower().endswith((".pdf",".md",".markdown")):raise ValueError("unsupported file")
    offset,length=payload.get("offset"),payload.get("length")
    if type(offset) is not int or type(length) is not int or offset<0 or not 1<=length<=4*1024*1024 or offset+length>MAX_FILE:raise ValueError("invalid range")
    return "GET",path,user,password,f"bytes={offset}-{offset+length-1}"

LIST_QUERY=b'<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/><displayname/><getcontentlength/><getlastmodified/><getetag/></prop></propfind>'

async def request_nutstore(payload: dict, *, transport=None):
    mode=payload.get("method") if isinstance(payload,dict) else None
    browse=mode in ("LIST","READ")
    headers={"Accept":"*/*","Accept-Encoding":"identity"}
    if browse:
        method,path,user,password,byte_range=validate_browse(payload)
        body=b""
        if mode=="LIST":headers.update(Depth="1",**{"Content-Type":"application/xml"});body=LIST_QUERY
        else:
            headers["Range"]=byte_range
            tag=payload.get("ifMatch")
            if tag is not None:
                if not isinstance(tag,str) or len(tag)>256 or not re.fullmatch(r'"[^"\x00-\x1f\x7f]+"',tag):raise ValueError("invalid etag")
                headers["If-Match"]=tag
    else:
        method,path,user,password,body=validate(payload)
        if method=="PROPFIND":headers.update(Depth="0", **{"Content-Type":"application/xml"});body=PROBE
        elif method=="PUT":headers["Content-Type"]="application/octet-stream"
    # Only explicitly requested folder metadata or ciphertext/file chunks return to the client.
    async with httpx.AsyncClient(transport=transport,timeout=httpx.Timeout(45,connect=10),follow_redirects=False,trust_env=False) as client:
        async with client.stream(method,DAV_BASE+path,auth=httpx.BasicAuth(user,password),headers=headers,content=body) as response:
            status=response.status_code
            data=bytearray()
            should_read=(mode=="LIST" and status==207) or (method=="GET" and status in ((200,206) if browse else (200,)))
            if should_read:
                async for chunk in response.aiter_bytes():
                    if len(data)+len(chunk)>MAX_BINARY:raise ValueError("cloud response exceeds limit")
                    data.extend(chunk)
            result={"status":status,"body":base64.b64encode(data).decode("ascii")}
            if mode=="READ":result["range"]=response.headers.get("content-range","")
            return result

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