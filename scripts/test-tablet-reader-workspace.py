"""Real Edge tablet workspace regression."""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket
import fitz

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('tablet-reader-workspace-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
fixtures=[]
for i,title in enumerate(('Retrieval-Augmented Generation','Vision and Language Learning','Graph Representation Learning'),1):
    doc=fitz.open()
    for j in range(32):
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
        def js(expr,await_promise=False):
            val=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True,'awaitPromise':await_promise})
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
        # Old notebook data is deliberately retained but no longer consumes a panel.
        js("localStorage.setItem('paperead.tabletNotebook.v1.'+"+json.dumps(first)+",'Synthetic old notebook')")
        full_width=js("document.querySelector('.pdf-pane-chrome').getBoundingClientRect().width")
        assert not js("!!document.querySelector('.tablet-notebook, [data-tablet-action=notebook]')")
        click(active('[data-tablet-action=comments]'))
        wait(lambda:js("!!document.querySelector('.tablet-annotation-popup[data-tablet-annotation-popup=list]')"))
        assert js("document.querySelector('.tablet-annotation-popup').textContent.includes('还没有批注')")
        assert js("document.querySelector('.pdf-pane-chrome').getBoundingClientRect().width") == full_width
        assert not js("!!document.querySelector('.tablet-reader-side-panel, .mobile-sheet-scrim')")
        click(active('[aria-label="关闭批注列表"]'))
        wait(lambda:js("!document.querySelector('.tablet-annotation-popup')"))
        def tap(sel):
            wait(lambda:js('!!document.querySelector('+json.dumps(sel)+')'))
            js('document.querySelector('+json.dumps(sel)+').scrollIntoView({block:"nearest",inline:"nearest"})')
            time.sleep(.18)
            p=js("(()=>{const r=document.querySelector("+json.dumps(sel)+").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}})()")
            assert p['w']>10 and p['h']>10,(sel,p)
            cdp('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':p['x'],'y':p['y']}]})
            cdp('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            time.sleep(.2)
        def rows():
            expr="new Promise((resolve,reject)=>{let r=indexedDB.open('paperead-mobile-pdf-state',2);r.onerror=reject;r.onsuccess=()=>{let tx=r.result.transaction(['marks']),m=tx.objectStore('marks').index('byDocument').getAll("+json.dumps(first)+");tx.oncomplete=()=>{resolve(m.result.map(a=>a.annotation));r.result.close()}}})"
            return js(expr,True)
        def mark(tool, count, nth=0):
            t=active('.tablet-pen-button[data-tool='+tool+']')
            tap(t)
            wait(lambda:js("document.querySelector('.paper-session-reader[data-active=true] .pdf-view').dataset.tool==="+json.dumps(tool)))
            span=js("(()=>{let es=[...document.querySelectorAll('.paper-session-reader[data-active=true] .pdf-page-frame .textLayer span')].filter(n=>{let r=n.getBoundingClientRect();return n.textContent.includes('Original synthetic paper')&&r.top>150&&r.bottom<innerHeight-100});let e=es["+str(nth)+"];if(!e)return null;let r=e.getBoundingClientRect();return{x:r.left+5,y:r.bottom+2,w:r.width};})()")
            assert span,'visible synthetic text unavailable'
            x,y=span['x'],span['y'];end=x+min(160,span['w']-12)
            cdp('Input.dispatchMouseEvent',{'type':'mousePressed','x':x,'y':y,'button':'left','buttons':1,'clickCount':1,'pointerType':'pen','force':.7})
            for i in range(1,9):
                cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':x+(end-x)*i/8,'y':y,'buttons':1,'pointerType':'pen','force':.7})
                time.sleep(.015)
            cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','x':end,'y':y,'button':'left','buttons':0,'clickCount':1,'pointerType':'pen','force':0})
            wait(lambda:len(rows())==count)
        # Real stylus events create the text markup, with original stroke geometry.
        wait(lambda:js("!!document.querySelector('.tablet-pen-tray')"))
        mark('underline',1)
        mark('wavy',2,2)
        marks=rows()
        assert {m['line_style'] for m in marks}=={'underline','wavy'} and all(m['kind']=='comment' and m['strokes'] for m in marks),marks
        identifier=next(m['id'] for m in marks if m['line_style']=='underline')
        pin=active('[data-tablet-annotation-id="'+identifier+'"]')
        wait(lambda:js("document.querySelectorAll('.tablet-annotation-pin').length===2"))
        snap('collapsed-pins')
        time.sleep(.6)
        tap(pin)
        card=active('.tablet-annotation-popup[data-tablet-annotation-popup=card]')
        wait(lambda:js("!!document.querySelector("+json.dumps(card)+")"))
        assert js("document.querySelector("+json.dumps(card)+").innerText.includes('暂无批注内容')")
        assert not js("document.querySelector("+json.dumps(card)+").textContent.includes('Original synthetic paper')")
        assert js("document.querySelector('.pdf-pane-chrome').getBoundingClientRect().width")==full_width
        assert not js("!!document.querySelector('.tablet-reader-side-panel, .mobile-sheet-scrim')")
        click(active('.tablet-annotation-edit-btn'))
        wait(lambda:js("!!document.querySelector('.tablet-annotation-edit textarea')"))
        text='Paper A: important finding to revisit.'
        js("(()=>{const t=document.querySelector('[aria-label=\"批注内容\"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,"+json.dumps(text)+");t.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
        click(active('.tablet-annotation-save'))
        wait(lambda:any(m['id']==identifier and m['note']==text for m in rows()))
        wait(lambda:js("document.querySelector('.tablet-annotation-note')?.innerText==="+json.dumps(text)))
        assert not js("document.querySelector('.tablet-annotation-popup').textContent.includes('Original synthetic paper')")
        snap('annotation-card-landscape')
        size(787,1120);time.sleep(.7)
        assert js("document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector('.tablet-reader-actions').getBoundingClientRect().right<=innerWidth+1")
        def card_fits():
            return js("(()=>{const r=document.querySelector('.paper-session-reader[data-active=true] .tablet-annotation-popup')?.getBoundingClientRect(),p=document.querySelector('.paper-session-reader[data-active=true] .pdf-pane-chrome')?.getBoundingClientRect();return !!r&&!!p&&r.width<310&&r.left>=p.left&&r.right<=p.right+1&&r.top>=p.top&&r.bottom<=p.bottom+1})()")
        wait(card_fits)
        snap('annotation-card-portrait')
        size(width,height);time.sleep(.5)
        click(active('[aria-label="关闭批注"]'))
        wait(lambda:js("!document.querySelector('.tablet-annotation-popup')"))
        click(active('[data-tablet-action=comments]'))
        wait(lambda:js("document.querySelectorAll('.tablet-annotation-list-item').length===2"))
        assert js("document.querySelector('.tablet-annotation-popup').innerText.includes("+json.dumps(text)+") && !document.querySelector('.tablet-annotation-popup').textContent.includes('Original synthetic paper')")
        snap('annotation-list-landscape')
        click(active('[data-tablet-annotation-list-id="'+identifier+'"]'))
        wait(lambda:js("document.querySelector('.tablet-annotation-note')?.innerText==="+json.dumps(text)))
        click(active('[aria-label="关闭批注"]'))
        click(active('[data-tablet-action=chat]'))
        wait(lambda:js("!!document.querySelector('.tablet-reader-side-panel[data-tablet-panel=chat] .composer')"))
        tap(pin);wait(card_fits)
        wait(lambda:js("(()=>{const r=document.querySelector('.paper-session-reader[data-active=true] .tablet-pen-tray')?.getBoundingClientRect(),p=document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel')?.getBoundingClientRect();return !!r&&!!p&&r.width>=40&&r.height>=40&&r.right<=p.left+2})()"))
        snap('annotation-ai-pen-landscape')
        click(active('[aria-label="关闭批注"]'))
        click(active('[data-tablet-action=outline]'))
        wait(lambda:js("document.querySelectorAll('.tablet-reader-side-panel .outline-item').length>=2"))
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
        click(active('[data-tablet-action=comments]'))
        wait(lambda:js("document.querySelector('.paper-session-reader[data-active=true] .tablet-annotation-popup')?.innerText.includes('还没有批注')"))
        js("document.querySelectorAll('.paper-session-select')[0].click()")
        wait(lambda:js("new URL(location.href).searchParams.get('p')==="+json.dumps(first)))
        assert js("!!document.querySelector('.paper-session-reader[data-active=true] .tablet-reader-side-panel[data-tablet-panel=outline]')")
        assert js("document.querySelector('.paper-session-reader[data-active=true] .pdf-view').scrollTop")>100
        click(active('[data-tablet-action=comments]'))
        wait(lambda:js("document.querySelector('.paper-session-reader[data-active=true] .tablet-annotation-popup')?.innerText.includes("+json.dumps(text)+")"))
        snap('tabs-independent')
        js("document.querySelectorAll('.paper-session-close')[1].click()")
        wait(lambda:js("document.querySelectorAll('.paper-session-tab').length===1"))
        assert js("new URL(location.href).searchParams.get('p')==="+json.dumps(first))
        # Reload the same document and confirm both annotation note and the untouched old notebook key.
        cdp('Page.reload');wait(lambda:js("!!document.querySelector('.tablet-reader-actions') && !!document.querySelector('.pdf-page-frame canvas')"),60)
        click(active('[data-tablet-action=comments]'))
        wait(lambda:js("document.querySelector('.tablet-annotation-popup')?.innerText.includes("+json.dumps(text)+")"))
        assert js("localStorage.getItem('paperead.tabletNotebook.v1.'+"+json.dumps(first)+")==='Synthetic old notebook'")
        assert not js("!!document.querySelector('.tablet-notebook, .mobile-sheet-scrim')")
        print('PASS tablet anchored stylus annotations, compact card/list without quoted text, edit + persisted reload, AI/pen coexistence, orientation, independent tabs, outline, legacy data retained',flush=True)

        # Tools are attached to the existing ellipsis. Page selection uses the
        # original page number; the generated thumbnail is a real PDF.js canvas.
        click(active('.tablet-annotation-close'))
        click(active('[data-tablet-more]'))
        wait(lambda:js("!!document.querySelector('.tablet-tool-popover[data-tablet-tool-screen=menu]')"))
        assert not js("!!document.querySelector('.tablet-tool-menu [aria-label=添加页面]')")
        snap('tools-menu-landscape')
        click(active('[data-tablet-menu-tool=overview]'))
        wait(lambda:js("document.querySelectorAll('.tablet-thumb-paper canvas').length>=4&&document.querySelectorAll('.tablet-thumb-paper canvas').length<=12&&[...document.querySelectorAll('.tablet-thumb-paper canvas')].every(c=>c.width>0)"))
        js("document.querySelector('.tablet-thumb-viewport').scrollTop=99999")
        wait(lambda:js("!!document.querySelector('[data-overview-page=\"32\"]')&&document.querySelectorAll('.tablet-thumb').length<=12"))
        snap('page-overview-bottom')
        js("document.querySelector('.tablet-thumb-viewport').scrollTop=0")
        wait(lambda:js("!!document.querySelector('[data-overview-page=\"3\"]')"))
        snap('page-overview-landscape')
        click(active('[data-overview-page="3"]'))
        wait(lambda:js("(()=>{const r=document.querySelectorAll('.pdf-page')[2].getBoundingClientRect(),s=document.querySelector('.pdf-view').getBoundingClientRect();return r.top>=s.top-100&&r.top<s.bottom})()"))
        widthBefore=js("document.querySelector('.pdf-page-frame').getBoundingClientRect().width")
        click(active('[data-tablet-more]'));click(active('[data-tablet-menu-tool=margin]'));click(active('[data-margin=wide]'))
        wait(lambda:js("document.querySelector('.pdf-page-frame').getBoundingClientRect().width")<widthBefore-30)
        snap('wide-margin-landscape')
        click(active('[data-margin=default]'))
        wait(lambda:abs(js("document.querySelector('.pdf-page-frame').getBoundingClientRect().width")-widthBefore)<3)
        click(active('[aria-label="关闭工具菜单"]'))
        assert any(m['id']==identifier and m['note']==text for m in rows())
        click(active('[data-tablet-more]'));click(active('[data-tablet-menu-tool=focus]'))
        wait(lambda:js("document.querySelector('.app[data-tablet-focus=true]')&&getComputedStyle(document.querySelector('.paper-session-tabs')).display==='none'&&getComputedStyle(document.querySelector('.mobile-reader-topbar')).display==='none'&&document.querySelector('.pdf-view').getBoundingClientRect().height>600&&[...document.querySelectorAll('.pdf-page-frame canvas')].some(c=>{let r=c.getBoundingClientRect();return r.width>100&&r.height>100&&r.bottom>0&&r.top<innerHeight})"))
        time.sleep(.5);snap('focus-landscape')
        click(active('[aria-label="退出全屏专注"]'))
        wait(lambda:js("getComputedStyle(document.querySelector('.paper-session-tabs')).display!=='none'&&getComputedStyle(document.querySelector('.mobile-reader-topbar')).display!=='none'"))
        click(active('[data-tablet-more]'));click(active('[data-tablet-menu-tool=customize]'))
        click(active('[aria-label="移除 figures"]'));click(active('[aria-label="添加 overview"]'));click(active('[aria-label="上移 overview"]'))
        assert js("[...document.querySelectorAll('[data-tablet-action]')].map(e=>e.dataset.tabletAction).join(',')")=='chat,comments,overview,outline'
        snap('customize-landscape')
        click(active('[aria-label="关闭工具菜单"]'))
        cdp('Page.reload');wait(lambda:js("!!document.querySelector('[data-tablet-action=overview]')&&!!document.querySelector('.pdf-page-frame canvas')"),60)
        assert js("[...document.querySelectorAll('[data-tablet-action]')].map(e=>e.dataset.tabletAction).join(',')")=='chat,comments,overview,outline'
        size(787,1120);time.sleep(.5);click(active('[data-tablet-action=overview]'))
        wait(lambda:js("!!document.querySelector('.tablet-tool-popover[data-tablet-tool-screen=overview]')"))
        assert js("(()=>{let r=document.querySelector('.tablet-tool-popover').getBoundingClientRect();return r.right<=innerWidth&&r.bottom<=innerHeight&&r.width<320})()")
        snap('page-overview-portrait')
        click(active('[aria-label="关闭工具菜单"]'))
        print('PASS tablet real page thumbnails + original-page jump, page margins restore without annotation changes, focus exit and persistent editable quick toolbar',flush=True)

        assert not errors,errors[:2]
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    validate(1120,787,'tablet','Mozilla/5.0 (Linux; Android 17; iPA2556) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    validate(390,844,'phone','Mozilla/5.0 (Linux; Android 16; PHZ110) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(1366,768,'desktop','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()

