"""Real Edge reader-to-export with a mock OS file chooser, actual emitted PDF."""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket
import pymupdf as fitz, hashlib

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('annotated-export-edge-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
fixture=run/'source.pdf'
doc=fitz.open();page=doc.new_page(width=600,height=800);page.insert_text((60,80),'Synthetic original searchable PDF');doc.set_metadata({'title':'Export Fixture'})
doc.save(fixture);doc.close()
source_sha=hashlib.sha256(fixture.read_bytes()).hexdigest()
with_supplement=(root/'web/src/lib/tabletSupplementPages.ts').exists()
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
        stub=r"""
window.__exportAvailable=[];window.__exportCalls=[];window.__exportData='';window.__exportSize=0;
window.addEventListener('paperead:tablet:tool-availability',e=>window.__exportAvailable.push(e.detail))
window.__TAURI_INTERNALS__={
 invoke:async(cmd,args)=>{
  if(cmd!=='android_annotated_export')throw new Error('fixture native call unavailable');
  window.__exportCalls.push(args.operation);
  if(args.operation==='begin'){window.__exportData='';window.__exportSize=args.size;return {token:'11111111-2222-3333-4444-555555555555'};}
  if(args.operation==='append'){if(args.offset!==window.__exportData.length)throw new Error('offset mismatch');window.__exportData+=atob(args.data);return {offset:window.__exportData.length};}
  if(args.operation==='finish'){if(window.__exportSize!==window.__exportData.length)throw new Error('size mismatch');return {status:args.mode==='save'?'saved':'chooser'};}
  if(args.operation==='cancel')return {ok:true};
  throw new Error('unexpected export operation');
 },transformCallback:()=>0,convertFileSrc:p=>p};
"""
        cdp('Page.addScriptToEvaluateOnNewDocument',{'source':stub})
        cdp('Page.navigate',{'url':base})
        wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
        cdp('DOM.enable')
        doc_id=cdp('DOM.getDocument')['root']['nodeId']
        input_id=cdp('DOM.querySelector',{'nodeId':doc_id,'selector':'input[data-library-file-import]'})['nodeId']
        cdp('DOM.setFileInputFiles',{'nodeId':input_id,'files':[str(fixture)]})
        wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"),45)
        paper=js("new URL(location.href).searchParams.get('p')")
        assert paper
        wait(lambda:js("window.__exportAvailable.some(x=>x.available&&x.tool==='export-annotated-pdf')"))
        mark={'id':'fixture-mark','block_id':'','source':'en','start':0,'end':0,'quote':'','color':'yellow','note':'真实导出批注','kind':'highlight','page':1,'rects':[{'x':.15,'y':.30,'w':.35,'h':.04}],'pdf_side':'source','created_at':1,'updated_at':1}
        # Set a synthetic persisted original-page mark; actual exporter reads its own IndexedDB.
        expr="new Promise((resolve,reject)=>{const q=indexedDB.open('paperead-mobile-pdf-state',2);q.onerror=reject;q.onsuccess=()=>{const db=q.result,tx=db.transaction('marks','readwrite');tx.objectStore('marks').put("+json.dumps({'documentId':paper,'markId':mark['id'],'annotation':mark})+");tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=reject}})"
        ret=cdp('Runtime.evaluate',{'expression':expr,'awaitPromise':True,'returnByValue':True})
        assert ret['result'].get('value') is True,ret
        if with_supplement:
            supplement={'id':'share-fixture','paperId':paper,'anchorPage':1,'position':'after','createdAt':1,'template':'grid','width':595,'height':842,'strokes':[]}
            expr="new Promise((resolve,reject)=>{const q=indexedDB.open('paperead-tablet-supplements',1);q.onupgradeneeded=()=>{const store=q.result.createObjectStore('pages',{keyPath:'id'});store.createIndex('paperId','paperId',{unique:false})};q.onerror=reject;q.onsuccess=()=>{const db=q.result,tx=db.transaction('pages','readwrite');tx.objectStore('pages').put("+json.dumps(supplement)+");tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=reject}})"
            ret=cdp('Runtime.evaluate',{'expression':expr,'awaitPromise':True,'returnByValue':True});assert ret['result'].get('value') is True,ret
        # Exercise the actual integrated toolbar, not merely its internal event.
        js("document.querySelector('[data-tablet-more]').click()")
        wait(lambda:js("[...document.querySelectorAll('.tablet-tool-menu button')].some(x=>x.textContent.includes('导出带笔迹 PDF'))"))
        js("[...document.querySelectorAll('.tablet-tool-menu button')].find(x=>x.textContent.includes('导出带笔迹 PDF')).click()")
        wait(lambda:js("!!document.querySelector('.tablet-annotated-export')"))
        assert js("document.body.innerText.includes('导出带标记 PDF')")
        (run/'confirm.png').write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        assert js('window.__exportCalls.length')==0 # no native copies until explicit choice
        js("[...document.querySelectorAll('.tablet-annotated-export button')].find(x=>x.textContent==='保存到文件').click()")
        wait(lambda:js("document.body.innerText.includes('已保存')"),45)
        saved=base64.b64decode(js("btoa(window.__exportData)"))
        target=run/'marked.pdf';target.write_bytes(saved)
        with fitz.open(target) as d:
            assert len(d)==(2 if with_supplement else 1)
            assert 'Synthetic original searchable PDF' in d[0].get_text()
            assert any(x.info['content']=='真实导出批注' for x in d[0].annots())
            pix=d[0].get_pixmap(annots=False);color=pix.pixel(int(pix.width*.25),int(pix.height*.32));assert color[2]<210 and color[0]>230,color
            if with_supplement:assert len(d[1].get_drawings())>50
        assert hashlib.sha256(fixture.read_bytes()).hexdigest()==source_sha
        assert js('window.__exportCalls[0]==="begin" && window.__exportCalls.at(-1)==="finish"')
        assert not any(r.startswith('/api/papers') for r in requests),requests
        assert not errors,errors[:2]
        (run/'saved.png').write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        print('PASS real Edge tablet reader -> native mocked save, searchable PDF, accurate mark and Chinese note, original unchanged; supplement',with_supplement,flush=True)
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    validate(1120,786,'tablet','Mozilla/5.0 (Linux; Android 17; iPA2556) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()
