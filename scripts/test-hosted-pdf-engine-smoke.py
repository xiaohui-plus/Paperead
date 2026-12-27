import asyncio, json, os, re, shutil, sys, threading, time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import pymupdf
import tempfile
root = Path(__file__).resolve().parent
sys.path.insert(0,str(root))
run = Path(tempfile.mkdtemp(prefix='hosted-smoke-',dir=os.environ.get('PAPEREAD_PDF_SMOKE_DIR','/var/lib/paperead-pdf-worker')))
from server import hosted_pdf_engine as engine
os.environ['HTTP_PROXY']='http://127.0.0.1:9'
os.environ['HTTPS_PROXY']='http://127.0.0.1:9'
os.environ['ALL_PROXY']='http://127.0.0.1:9'
os.environ['NO_PROXY']='127.0.0.1,localhost'
source = run/'synthetic.pdf'
pdf = pymupdf.open()
page=pdf.new_page(width=595,height=842)
page.insert_text((72,72),'A synthetic experiment',fontsize=18)
page.insert_textbox(pymupdf.Rect(72,108,500,250),'A research team examines the translation of a short paragraph. This synthetic document contains no personal or confidential information. A local translation service responds with deterministic test text.',fontsize=12)
pdf.save(source)
pdf.close()
requests=[]
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))))
        prompt='\n'.join(str(x.get('content','')) for x in data.get('messages',[]))
        requests.append(prompt)
        # Native engine may choose batch JSON or per-paragraph translation.
        # Parse the input JSON array iteratively and respond per id.
        found=[]
        dec=json.JSONDecoder()
        for m in re.finditer(r'\[',prompt):
            try:
                v,_=dec.raw_decode(prompt[m.start():])
            except ValueError: continue
            if isinstance(v,list) and v and all(isinstance(i,dict) for i in v) and any('id' in i for i in v):
                found=v
        zh='\u8fd9\u662f\u4e00\u6bb5\u5408\u6210\u7684\u4e2d\u6587\u6d4b\u8bd5\u8bd1\u6587\u3002'
        if found:
            content=json.dumps([dict(id=x.get('id'),output=zh,translation=zh,text=zh) for x in found],ensure_ascii=False)
        elif 'json' in prompt.lower() and 'id' in prompt.lower():
            ids=re.findall(r'"id"\s*:\s*(\d+)',prompt)
            content=json.dumps([dict(id=int(i),output=zh,translation=zh,text=zh) for i in dict.fromkeys(ids)],ensure_ascii=False) if ids else zh
        else:
            content=zh
        result={"id":"chatcmpl-local","object":"chat.completion","created":int(time.time()),"model":"local-fake-synth","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":content}}],"usage":{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150}}
        raw=json.dumps(result,ensure_ascii=False).encode()
        self.send_response(200); self.send_header('content-type','application/json'); self.send_header('content-length',str(len(raw)));self.end_headers();self.wfile.write(raw)
http=ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=http.serve_forever,daemon=True).start()
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.testclient import TestClient
from server.mobile_pdf_translation import MobilePdfTranslation
import secrets
jobs=MobilePdfTranslation(run/("jobs-"+secrets.token_hex(6)),
  lambda: dict(api_key="synthetic-local-test",base_url=f"http://127.0.0.1:{http.server_port}/v1",model="local-fake-synth"),
  paired_token="synthetic-paired-secret",engine=engine,qps=2)
@asynccontextmanager
async def lifespan(app):
    await jobs.start()
    try:yield
    finally:await jobs.close()
app=FastAPI(lifespan=lifespan)
app.include_router(jobs.router)
h={"X-Paperead-Token":"synthetic-paired-secret","X-Paperead-Local-Action":"pdf-translate","X-Paperead-Request-Id":secrets.token_hex(16),"X-Paperead-Job-Token":secrets.token_hex(32),"Content-Type":"application/pdf"}
url="/api/mobile/pdf-translate"
id=h["X-Paperead-Request-Id"]
try:
    with TestClient(app) as client:
        capability=client.get(url,headers=h)
        print('CAPABILITY',capability.json(),flush=True)
        assert capability.json()["ready"]
        result=client.post(url,headers=h,content=source.read_bytes())
        print('JOB CREATED',result.status_code,result.json(),flush=True)
        assert result.status_code==202
        last=''
        start=time.monotonic()
        while time.monotonic()-start <540:
            row=client.get(url+"/"+id,headers=h).json()
            if row["stage"]!=last:
                print("STAGE",row["stage"],row["current"],row["total"],flush=True)
                last=row["stage"]
            if row["status"] not in ("running","uploading","canceling"):break
            time.sleep(.2)
        assert row["status"]=="ready",row
        artifact=client.get(url+"/"+id+"/pdf",headers=h)
        assert artifact.status_code==200
        with pymupdf.open(stream=artifact.content,filetype="pdf") as d:
            text=d[0].get_text()
            print("PAGES",d.page_count,"CHINESE",sum("\u4e00"<=c<="\u9fff" for c in text),"MOCK CALLS",len(requests),flush=True)
            assert d.page_count==1 and any("\u4e00"<=c<="\u9fff" for c in text)
        assert not (jobs.root/id/"source.pdf").exists()
        assert not (jobs.root/id/"engine-home").exists()
        assert "synthetic-local-test" not in (jobs.root/id/"status.json").read_text()
        client.delete(url+"/"+id,headers=h)
        assert not (jobs.root/id/"result.pdf").exists()
        print("REAL NATIVE END-TO-END SUCCESS",time.monotonic()-start)
finally:
    http.shutdown()
    shutil.rmtree(run,ignore_errors=True)
