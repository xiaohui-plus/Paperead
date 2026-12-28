"""Real Edge tablet workspace regression."""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket
import fitz

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('tablet-reader-workspace-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
fixtures=[]
for i,title in enumerate(('Retrieval-Augmented Generation','Vision and Language Learning','Graph Representation Learning'),1):
    doc=fitz.open()
    for j in range(3):
        page=doc.new_page(width=595,height=842)
        page.insert_text((55,74),title+' - page '+str(j+1),fontsize=21)
        for y in range(125,740,36):page.insert_text((55,y),'Original synthetic paper for offline library layout validation.',fontsize=11)
    doc.set_toc([[1,'Intro',1],[1,'Results',2],[1,'Conclusion',3]])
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
        def snap(name):
            (run / (edition + '-' + name + '.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        def size(w,h):
            cdp('Emulation.setDeviceMetricsOverride',{'width':w,'height':h,'screenWidth':w,'screenHeight':h,'deviceScaleFactor':1,'mobile':edition!='desktop'})
        def active(sel):
            return '.paper-session-reader[data-active="true"] '+sel
        cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable')
        cdp('Network.setBlockedURLs',{'urls':['https://*']})
        size(width,height)
        cdp('Emulation.setUserAgentOverride',{'userAgent':ua})
        if edition!='desktop':
            cdp('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':5})
            cdp('Page.addScriptToEvaluateOnNewDocument',{'source':"window.__TAURI_INTERNALS__={invoke:async()=>{throw new Error('fixture native call unavailable')},transformCallback:()=>0,convertFileSrc:p=>p};"})
        else:
            cdp('Page.addScriptToEvaluateOnNewDocument',{'source':'sessionStorage.setItem("paperead.dep-gate.skip","1")'})
        cdp('Page.navigate',{'url':base if edition!='desktop' else base+'?p=demo'})
        if edition=='desktop':
            wait(lambda:js("!!document.querySelector('.paper-session-tabs') && !!document.querySelector('.topbar')"))
            assert not js("!!document.querySelector('.tablet-reader-actions, .tablet-paper-session, .mobile-dock')")
            snap('reader')
            print('PASS desktop existing tabs and desktop reader chrome',flush=True)
            return
        wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
        if edition=='tablet':
            wait(lambda:js("!!document.querySelector('.mobile-library-nav[data-tablet-layout=true]')"))
            assert js("getComputedStyle(document.querySelector('.mobile-library-nav')).position==='relative'")
            size(787,1120);time.sleep(.4)
            assert js("getComputedStyle(document.querySelector('.mobile-library-nav')).position==='relative'")
            snap('portrait-library')
            size(width,height);time.sleep(.3)
        cdp('DOM.enable')
        doc_id=cdp('DOM.getDocument')['root']['nodeId']
        input_id=cdp('DOM.querySelector',{'nodeId':doc_id,'selector':'input[data-library-file-import]'})['nodeId']
        cdp('DOM.setFileInputFiles',{'nodeId':input_id,'files':fixtures if edition=='tablet' else [fixtures[0]]})
        if edition=='phone':
            wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && !!document.querySelector('.mobile-dock')"),60)
            assert not js("!!document.querySelector('.tablet-paper-session, .tablet-reader-actions')")
            snap('reader')
            click('[data-reader-dock-key=outline]')
            wait(lambda:js("!!document.querySelector('.mobile-sheet-scrim') && !!document.querySelector('.mobile-sheet[data-panel=outline]')"))
            print('PASS phone bottom reading dock unchanged',flush=True)
            return
        wait(lambda:js("document.querySelectorAll('[data-mobile-entry]').length>=3"),45)
        click('[data-mobile-entry] .paper-card')
        wait(lambda:js("!!document.querySelector('.tablet-paper-session .paper-session-tab') && !!document.querySelector('.tablet-reader-actions') && !!document.querySelector('.pdf-page-frame canvas')"),60)
        assert not js("!!document.querySelector('.mobile-dock, .reader-dock-reveal')")
        assert js("document.querySelector('.pdf-view').dataset.tool==='pen'")
        first=js("new URL(location.href).searchParams.get('p')")
        click(active('[data-tablet-action=notebook]'))
        wait(lambda:js("!!document.querySelector('.tablet-reader-side-panel[data-tablet-panel=notebook]')"))
        assert js("(()=>{const p=document.querySelector('.tablet-reader-side-panel'), d=document.querySelector('.paper-session-reader[data-active=true] .pdf-pane-chrome');const a=p.getBoundingClientRect(),b=d.getBoundingClientRect();return b.right<=a.left+1 && a.width>220 && a.height>400 && !document.querySelector('.mobile-sheet-scrim')})()")
        js("(()=>{const t=document.querySelector('[aria-label=\"论文自由笔记\"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Paper A independent notebook');t.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
        wait(lambda:js("Object.keys(localStorage).some(k=>k.startsWith('paperead.tabletNotebook.v1.')&&localStorage[k]==='Paper A independent notebook')"))
        wait(lambda:js("(()=>{const r=document.querySelector('.paper-session-reader[data-active=true] .tablet-pen-tray')?.getBoundingClientRect(),p=document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel')?.getBoundingClientRect();return !!r&&!!p&&r.width>=40&&r.height>=40&&r.right<=p.left+2})()"))
        snap('notebook-landscape')
        size(787,1120);time.sleep(.6)
        assert js("document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector('.tablet-reader-actions').getBoundingClientRect().right<=innerWidth+1")
        assert js("(()=>{const p=document.querySelector('.tablet-reader-side-panel').getBoundingClientRect(),d=document.querySelector('.pdf-pane-chrome').getBoundingClientRect();return p.left>=d.right-1&&d.width>430})()")
        wait(lambda:js("(()=>{const r=document.querySelector('.paper-session-reader[data-active=true] .tablet-pen-tray')?.getBoundingClientRect(),p=document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel')?.getBoundingClientRect();return !!r&&!!p&&r.width>=40&&r.height>=40&&r.right<=p.left+2})()"))
        snap('notebook-portrait')
        size(width,height);time.sleep(.5)
        click(active('[data-tablet-action=chat]'))
        wait(lambda:js("!!document.querySelector('.tablet-reader-side-panel[data-tablet-panel=chat] .composer')"))
        snap('ai-landscape')
        click(active('[data-tablet-action=outline]'))
        try:
            wait(lambda:js("document.querySelectorAll('.tablet-reader-side-panel .outline-item').length>=2"))
        except AssertionError:
            print('OUTLINE',js("document.querySelector('.tablet-reader-side-panel')?.innerText"),flush=True)
            snap('outline-failure')
            raise
        js("document.querySelectorAll('.tablet-reader-side-panel .outline-item')[1].click()")
        time.sleep(1.2)
        pageScroll=js("document.querySelector('.paper-session-reader[data-active=true] .pdf-view').scrollTop")
        assert pageScroll>100,pageScroll
        assert js("!!document.querySelector('.tablet-reader-side-panel[data-tablet-panel=outline]')")
        snap('outline-landscape')
        click('.paper-session-home')
        wait(lambda:js("document.querySelectorAll('.paper-session-homeview [data-mobile-entry]').length===3"))
        js("document.querySelectorAll('.paper-session-homeview [data-mobile-entry] .paper-card')[1].click()")
        wait(lambda:js("document.querySelectorAll('.paper-session-tab').length===2 && !!document.querySelector('.paper-session-reader[data-active=true] .pdf-view canvas')"),60)
        second=js("new URL(location.href).searchParams.get('p')")
        assert first!=second
        click(active('[data-tablet-action=notebook]'))
        wait(lambda:js("!!document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel[data-tablet-panel=notebook]')"))
        assert js("document.querySelector('.paper-session-reader[data-active=true] [aria-label=\"论文自由笔记\"]').value===''")
        js("document.querySelectorAll('.paper-session-select')[0].click()")
        wait(lambda:js("new URL(location.href).searchParams.get('p')==="+json.dumps(first)))
        assert js("!!document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel[data-tablet-panel=outline]')")
        assert js("document.querySelector('.paper-session-reader[data-active=true] .pdf-view').scrollTop")>100
        click(active('[data-tablet-action=notebook]'))
        wait(lambda:js("document.querySelector('.paper-session-reader[data-active=true] [aria-label=\"论文自由笔记\"]')?.value==='Paper A independent notebook'"))
        snap('tabs-independent')
        click(active('.tablet-notebook-records'))
        wait(lambda:js("!!document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel[data-tablet-panel=comments]')"))
        click(active('.tablet-note-back'))
        wait(lambda:js("!!document.querySelector('.paper-session-reader[data-active=true] textarea[aria-label=\"论文自由笔记\"]')"))
        js("document.querySelectorAll('.paper-session-close')[1].click()")
        wait(lambda:js("document.querySelectorAll('.paper-session-tab').length===1"))
        assert js("new URL(location.href).searchParams.get('p')==="+json.dumps(first))
        print('PASS tablet 1120x787 to 787x1120, side rail, permanent top tools, independent notebook, AI, outline, tabs, scroll and close',flush=True)
        assert not errors,errors[:2]
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    validate(1120,787,'tablet','Mozilla/5.0 (Linux; Android 17; iPA2556) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    validate(390,844,'phone','Mozilla/5.0 (Linux; Android 16; PHZ110) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(1366,768,'desktop','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()

