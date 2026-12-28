"""Real Edge regression: native mobile public notes do not show or poll catalog sync; desktop retains it."""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('mobile-notes-server-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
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
        mobile = edition != 'desktop'
        cdp('Emulation.setDeviceMetricsOverride',{'width':width,'height':height,'deviceScaleFactor':1,'mobile':mobile})
        cdp('Emulation.setUserAgentOverride',{'userAgent':ua})
        stub = r"""
sessionStorage.setItem("paperead.dep-gate.skip","1"); window.__requests=[]; window.__unavailable=false;
const originalFetch=window.fetch.bind(window);
const group={name:'强化学习与决策',count:401,fields:[{name:'reinforcement_learning',label:'强化学习',count:401}]};
const card={name:'ICLR2026',count:401,fieldCount:1,groups:[group]};
const overview={status:{state:'loading',phase:'fetching',percent:5,total:21361,stale:false,error:''},total:21361,conferenceCount:1,fieldCount:1,groups:[group],conferences:[card]};
const makeRow=(n)=>({path:`docs/ICLR2026/reinforcement_learning/paper-${n}.md`,title:`Paper ${n} for reinforcement learning`,conference:'ICLR2026',field:'reinforcement_learning',label:'强化学习',slug:`paper-${n}`,description:'公开笔记示例'});
window.fetch=async(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);const isPublic=url.origin==='https://paperead.cn';const p=isPublic?url.pathname.replace('/api/paperead/discover-v1','/api'):url.pathname;if(!p.startsWith('/api/notes/'))return originalFetch(input,init);window.__requests.push({p,method:init?.method||'GET',public:isPublic,offset:url.searchParams.get('offset')});if(window.__unavailable)throw new TypeError('offline');let data;if(p.endsWith('/overview'))data=overview;else if(p.endsWith('/field')){const offset=Number(url.searchParams.get('offset')||0);data={items:[makeRow(offset+1)],matched:401,offset,limit:30,across:[{name:'ICLR2026',count:401}],themes:[]};}else if(p.endsWith('/descriptions'))data={descriptions:{}};else if(p.endsWith('/catalog'))data={items:[makeRow(1)],matched:1,conferences:[],fields:[],state:'ready'};else return new Response('{}',{status:404});return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});};
"""
        if mobile:stub="window.__TAURI_INTERNALS__={invoke:async()=>{throw new Error('fixture native call unavailable')},transformCallback:()=>0,convertFileSrc:p=>p};"+stub
        cdp('Page.addScriptToEvaluateOnNewDocument',{'source':stub})
        cdp('Page.navigate',{'url':base+'?view=notes'+('' if mobile else '&edition=desktop')})
        try: wait(lambda:js("!!document.querySelector('.notes-field-main .notes-paper-title')"))
        except AssertionError:
            print("DIAGNOSTIC",edition,js("document.body.innerText.slice(0,1000)"),js("window.__requests"),flush=True)
            raise
        assert js("document.body.innerText.includes('强化学习') && document.body.innerText.includes('Paper 1')")
        if mobile:
            assert not js("!!document.querySelector('.notes-progress, .notes-building')")
            assert js("!document.body.innerText.includes('正在获取笔记目录') && !document.body.innerText.includes('5%')")
            time.sleep(5.8)
            assert js("window.__requests.filter(r=>r.p.endsWith('/overview')).length===1 && window.__requests.filter(r=>r.p.endsWith('/field')).length===1 && window.__requests.every(r=>r.public && r.method==='GET')"),js('window.__requests')
            click('[aria-label="刷新"]');wait(lambda:js("window.__requests.filter(r=>r.p.endsWith('/field')).length===2"))
            assert not js("!!document.querySelector('.notes-progress, .notes-building')")
            click('[title="加载更多"]');wait(lambda:js("document.querySelectorAll('.notes-paper-title').length===2"))
            assert js("window.__requests.some(r=>r.p.endsWith('/field') && r.offset==='1')")
            js('window.__unavailable=true');click('[aria-label="刷新"]')
            wait(lambda:js("!!document.querySelector('.public-discovery-notice')"))
            assert not js("!!document.querySelector('.notes-progress')")
            assert js("document.body.innerText.includes('Paper 1')")
        else:
            wait(lambda:js("!!document.querySelector('.notes-progress[aria-valuenow=\"5\"]')"))
            wait(lambda:js("window.__requests.filter(r=>r.p.endsWith('/overview')).length>=2"))
            assert js("window.__requests.every(r=>!r.public)")
        (run/(edition+'.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        assert not errors, errors[:2]
        print('PASS',edition,'server direct, pagination, cache fallback' if mobile else 'desktop progress and polling retained',flush=True)
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    if os.environ.get('PAPEREAD_NOTES_TEST_DESKTOP_ONLY')!='1':validate(390,844,'phone','Mozilla/5.0 (Linux; Android 16; PHZ110) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    if os.environ.get('PAPEREAD_NOTES_TEST_DESKTOP_ONLY')!='1':validate(820,1180,'tablet','Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148')
    validate(1366,768,'desktop','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()
