"""Real Edge regression with synthetic native share inbox and real PDF.js local import."""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket
import fitz, hashlib

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('android-share-edge-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
doc=fitz.open();page=doc.new_page();page.insert_text((60,80),'Synthetic Android shared PDF');doc.set_metadata({'title':'Shared PDF Fixture'})
fixture=doc.tobytes();doc.close()
digest=hashlib.sha256(fixture).hexdigest()
invalid=b'not a PDF'; invalid_digest=hashlib.sha256(invalid).hexdigest()
dist = pathlib.Path(os.environ.get('PAPEREAD_TEST_WEB_DIST', root / 'web' / 'dist'))
assert (dist / 'index.html').is_file(), 'build frontend first'
requests = []
class Handler(http.server.SimpleHTTPRequestHandler):
    # Windows registry MIME mappings can label .mjs as text/plain; production Paperead explicitly serves JavaScript.
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript'}
    def __init__(self,*args,**kwargs): super().__init__(*args,directory=str(dist),**kwargs)
    def log_message(self,*args): pass
    def do_GET(self):
        if self.path.startswith('/api/'):
            requests.append(self.path.split('?')[0]); self.send_error(404); return
        super().do_GET()
    def do_POST(self): self.send_error(404)
server = http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
base=f'http://127.0.0.1:{server.server_address[1]}/'
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
def wait(fn, timeout=25):
    deadline=time.monotonic()+timeout; error=None
    while time.monotonic()<deadline:
        try:
            result=fn()
            if result:return result
        except Exception as exc:error=exc
        time.sleep(.15)
    raise AssertionError(f'timed out: {error!r}')

def free_port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]

def validate(width,height,edition,ua):
    p=free_port(); errors=[]; seq=0
    proc=subprocess.Popen([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(p),'--remote-allow-origins=*','--no-proxy-server','--user-data-dir='+str(run/edition),'about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{p}/json/list',timeout=1))) if x['type']=='page' and x['url']=='about:blank')
        ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=25)
        def cdp(method,params=None):
            nonlocal seq
            seq+=1;ws.send(json.dumps({'id':seq,'method':method,'params':params or {}}))
            while True:
                msg=json.loads(ws.recv())
                if msg.get('method')=='Runtime.exceptionThrown':errors.append(msg.get('params',{}))
                if msg.get('id')==seq:
                    if 'error' in msg:raise RuntimeError(msg['error'])
                    return msg.get('result',{})
        def js(expr):
            val=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True})
            if 'exceptionDetails' in val:raise RuntimeError(str(val['exceptionDetails'])[:500])
            return val['result'].get('value')
        def click(sel):
            wait(lambda:js('!!document.querySelector('+json.dumps(sel)+')'))
            js('document.querySelector('+json.dumps(sel)+').click()')
        cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable')
        cdp('Network.setBlockedURLs',{'urls':['https://*']})
        cdp('Emulation.setDeviceMetricsOverride',{'width':width,'height':height,'deviceScaleFactor':1,'mobile':True})
        cdp('Emulation.setUserAgentOverride',{'userAgent':ua})
        data={digest:base64.b64encode(fixture).decode(),invalid_digest:base64.b64encode(invalid).decode()}
        row={'id':digest,'name':'共享测试.pdf','size':len(fixture)}
        bad={'id':invalid_digest,'name':'损坏文件.pdf','size':len(invalid)}
        stub='window.__sharedRows='+json.dumps([row])+';window.__mockBytes='+json.dumps(data)+';window.__sharedCalls=[];'
        stub+=r"""
window.__TAURI_INTERNALS__={
 invoke: async(cmd,args)=>{
   if(cmd!=='android_shared_pdf')throw new Error('fixture native call unavailable');
   window.__sharedCalls.push(args);
   if(args.operation==='list')return {items:window.__sharedRows,staging:false,errors:0};
   if(args.operation==='read')return {data:btoa(atob(window.__mockBytes[args.id]).slice(args.offset,args.offset+args.size))};
   if(args.operation==='discard'){window.__sharedRows=window.__sharedRows.filter(r=>r.id!==args.id);return {ok:true}};
   if(args.operation==='clearErrors')return {ok:true};
   throw new Error('unexpected fixture operation');
 },
 transformCallback:()=>0,convertFileSrc:p=>p};
"""
        cdp('Page.addScriptToEvaluateOnNewDocument',{'source':stub})
        cdp('Page.navigate',{'url':base})
        wait(lambda:js("!!document.querySelector('.android-share-panel .android-share-files li')"))
        assert js("document.body.innerText.includes('导入共享 PDF') && document.body.innerText.includes('共享测试.pdf')")
        assert js("document.documentElement.scrollWidth<=innerWidth+1")
        (run/(edition+'-confirm.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        js("[...document.querySelectorAll('.android-share-panel button')].find(b=>b.textContent==='取消').click()")
        wait(lambda:js("window.__sharedRows.length===0 && !document.querySelector('.android-share-panel')"))
        assert js("!window.__sharedCalls.some(r=>r.operation==='read')")
        js('window.__sharedRows='+json.dumps([row]))
        wait(lambda:js("!!document.querySelector('.android-share-primary')"))
        click('.android-share-primary')
        wait(lambda:js("document.body.innerText.includes('已导入 1 篇')"),45)
        click('.android-share-primary')
        wait(lambda:js("document.body.innerText.includes('Shared PDF Fixture') && !document.querySelector('.android-share-panel')"))
        assert js("window.__sharedRows.length===0")
        count=js("window.__sharedCalls.filter(r=>r.operation==='read').length")
        js('window.__sharedRows='+json.dumps([row]))
        wait(lambda:js("!!document.querySelector('.android-share-primary')"))
        click('.android-share-primary')
        wait(lambda:js("document.body.innerText.includes('跳过重复 1 篇')"))
        assert js("window.__sharedCalls.filter(r=>r.operation==='read').length") == count
        click('.android-share-primary')
        js('window.__sharedRows='+json.dumps([bad]))
        wait(lambda:js("document.body.innerText.includes('损坏文件.pdf')"))
        click('.android-share-primary')
        wait(lambda:js("document.body.innerText.includes('1 篇未导入')"),45)
        assert js("window.__sharedRows.length===1")
        js("[...document.querySelectorAll('.android-share-panel button')].find(b=>b.textContent==='取消').click()")
        wait(lambda:js("!document.querySelector('.android-share-panel')"))
        assert js("document.body.innerText.includes('Shared PDF Fixture') && !document.body.innerText.includes('损坏文件')")
        assert not any(r.startswith('/api/papers') for r in requests),requests
        assert not errors, errors[:2]
        print('PASS',edition,'share confirmation, cancel, genuine PDF.js import, repeat, damaged-file retry; local library only',flush=True)
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    validate(390,844,'phone','Mozilla/5.0 (Linux; Android 17; PHZ110) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(1120,786,'tablet','Mozilla/5.0 (Linux; Android 17; iPA2556) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()
