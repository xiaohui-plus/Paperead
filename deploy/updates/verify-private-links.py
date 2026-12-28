import hashlib,json,sys,time,urllib.request,urllib.error
from pathlib import Path
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a,**kw):return None
opener=urllib.request.build_opener(NoRedirect)
receipt=json.loads(Path(sys.argv[1]).read_text(encoding="utf8"))
def probe(url,method="HEAD",headers=None):
    try:
        with opener.open(urllib.request.Request(url,method=method,headers=headers or {}),timeout=25) as r:
            return r.status,dict(r.headers),r.read(65) if method=="GET" else b""
    except urllib.error.HTTPError as e:
        e.close();return e.code,dict(e.headers),b""
for row,expired in zip(receipt["files"],receipt["expired_test_urls"]):
    url=row["url"];unsigned=url.split("?")[0]
    u=probe(unsigned)[0];e=probe(expired)[0]
    code,headers,data=probe(url,"GET",{"Range":"bytes=0-63","Accept-Encoding":"identity"})
    headers={k.lower():v for k,v in headers.items()}
    assert (u,e,code)==(403,410,206), (u,e,code)
    assert len(data)==64 and headers.get("content-range")=="bytes 0-63/"+str(row["size"])
    assert "no-store" in headers.get("cache-control","") and headers.get("referrer-policy")=="no-referrer"
    print(row["name"],"external unsigned/expired/range",u,e,code,"range",headers["content-range"],flush=True)
    try:
        started=time.monotonic();count=0;h=hashlib.sha256()
        with opener.open(urllib.request.Request(url,headers={"Accept-Encoding":"identity"}),timeout=30) as r:
            assert r.status==200 and int(r.headers["Content-Length"])==row["size"]
            while True:
                b=r.read(1024*1024)
                if not b:break
                count+=len(b)
                if count>row["size"] or time.monotonic()-started>900:raise RuntimeError("download bound exceeded")
                h.update(b)
        assert count==row["size"] and h.hexdigest()==row["sha256"]
        print(row["name"],"external complete",count,h.hexdigest(),"seconds",round(time.monotonic()-started,1),flush=True)
    except Exception as e:
        print("external full verify failed",type(e).__name__,flush=True);sys.exit(1)
