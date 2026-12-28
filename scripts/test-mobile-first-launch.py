"""Fresh native-mobile first launch: local library before optional pairing.
Run on built web/dist with disposable Edge profiles and a native detection stub.
No real user data, devices, or service credentials are used.
"""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket
import fitz

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('mobile-first-launch-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
fixtures=[]
for i,title in enumerate(('Retrieval-Augmented Generation','Vision and Language Learning','Graph Representation Learning'),1):
    doc=fitz.open();page=doc.new_page(width=595,height=842)
    page.insert_text((55,74),title,fontsize=21)
    for y in range(125,740,36):page.insert_text((55,y),'Original synthetic paper for offline library layout validation.',fontsize=11)
    doc.set_metadata({'title':title,'author':'Synthetic test author'})
    file=run/f'{title}.pdf';doc.save(file);doc.close();fixtures.append(str(file))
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
        cdp('Page.addScriptToEvaluateOnNewDocument',{'source': "window.__TAURI_INTERNALS__={invoke:async()=>{throw new Error('fixture native call unavailable')},transformCallback:()=>0,convertFileSrc:(p)=>p};"})
        cdp('Page.navigate',{'url':base})
        wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
        assert not js("!!document.querySelector('.mobile-setup, .sync-v2-panel, .sync-v2-library-indicator')")
        wait(lambda:js("!!document.querySelector('.mobile-library-start-import') && !!document.querySelector('.mobile-library-start-folder') && !document.querySelector('.library-search')"))
        assert js("localStorage.getItem('paperead.mobile.server')===null && localStorage.getItem('paperead.mobile.offline')===null")
        assert js("document.documentElement.scrollWidth<=innerWidth+1")
        assert not any(r in ('/api/papers','/api/library/papers','/api/folders') for r in requests), requests
        (run/(edition+'-library.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        cdp('DOM.enable')
        doc_id=cdp('DOM.getDocument')['root']['nodeId']
        input_id=cdp('DOM.querySelector',{'nodeId':doc_id,'selector':'input[data-library-file-import]'})['nodeId']
        cdp('DOM.setFileInputFiles',{'nodeId':input_id,'files':fixtures})
        wait(lambda:js("document.querySelectorAll('[data-mobile-entry]').length>=3 && !!document.querySelector('.library-search')"),45)
        assert not js("!!document.querySelector('.mobile-library-start')")
        if width<820:
            assert js("!!document.querySelector('.mobile-home-grid.is-list') && document.querySelectorAll('.mobile-paper-type-icon').length===3")
        else:
            assert js("!!document.querySelector('.mobile-home-grid:not(.is-list)')")
        (run/(edition+'-populated-library.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        if width<820:
            click('[aria-label="网格"]')
            wait(lambda:js("!!document.querySelector('.mobile-home-grid:not(.is-list)') && getComputedStyle(document.querySelector('.mobile-home-grid')).gridTemplateColumns.split(' ').length===3"))
            (run/(edition+'-grid-library.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
            click('[aria-label="列表"]')
            wait(lambda:js("!!document.querySelector('.mobile-home-grid.is-list') && localStorage.getItem('paperead.mobile.libraryView.v2')==='list'"))
        click('[data-nav-key=settings]');click('[data-category=sync]')
        wait(lambda:js("[...document.querySelectorAll('button')].some(e=>e.textContent.includes('打开设备同步'))"))
        js("[...document.querySelectorAll('button')].find(e=>e.textContent.includes('打开设备同步')).click()")
        wait(lambda:js("!!document.querySelector('.sync-v2-panel')"))
        assert js("!!document.querySelector('.sync-v2-panel') && document.documentElement.scrollWidth<=innerWidth+1")
        (run/(edition+'-optional-sync.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        assert not errors, errors[:2]
        print('PASS',edition,'fresh local library, explicit optional device sync, no forced onboarding',flush=True)
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    validate(390,844,'phone','Mozilla/5.0 (Linux; Android 16; PHZ110) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(820,1180,'tablet','Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()
