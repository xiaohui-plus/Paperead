"""Desktop ReaderView integration benchmark using synthetic 30-page PDFs.
Starts an isolated Vite and headless Edge; no production build/8010 or paid calls.
"""
import base64, json, pathlib, socket, subprocess, threading, time, urllib.request, uuid, http.server, sys
from urllib.parse import parse_qs, urlsplit
import websocket
import pymupdf as fitz

root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'desktop-translated-pdf-perf'
run.mkdir(parents=True,exist_ok=True)
pdf=run/'source.pdf'
translated=run/'translated.pdf'
with fitz.open() as doc:
    for i in range(30):
        p=doc.new_page(width=595,height=842)
        p.insert_text((65,90),f'SOURCE FIXTURE PAGE {i+1}',fontsize=19)
        for y in range(125,760,40):
            p.insert_text((65,y),'Original test paragraph for reading, highlighting and annotation.',fontsize=12)
    doc.save(pdf)
with fitz.open() as doc:
    for i in range(30):
        p=doc.new_page(width=595,height=842)
        p.insert_text((65,90),f'TRANSLATED LAYOUT FIXTURE PAGE {i+1}',fontsize=19)
        if i>=15:
            p.insert_font(fontname='CJKEmbedded',fontfile=r'C:\Windows\Fonts\simhei.ttf')
        for y in range(125,760,16):
            p.insert_text((65,y),'翻译后论文正文模拟内容。学术文章用于渲染性能测试。',fontname='CJKEmbedded' if i>=15 else 'china-s',fontsize=11)
    doc.subset_fonts()
    doc.save(translated,garbage=4,deflate=True)
with fitz.open(translated) as d:
    assert any(not d.extract_font(f[0])[3] for f in d[0].get_fonts() if f[2]=='Type0')
    assert any(d.extract_font(f[0])[3] for f in d[19].get_fonts() if f[2]=='Type0')
def wait(fn,sec=30):
    end=time.monotonic()+sec
    err=None
    while time.monotonic()<end:
        try:
            v=fn()
            if v:return v
        except Exception as e:err=e
        time.sleep(.03)
    raise AssertionError(f'timed out: {err!r}')
fallback='--fallback' in sys.argv
requests=[]
def block(i):
    return dict(id='b'+str(i),order=i,page=i,kind='para',level=0,section='',text='Synthetic study passage '+str(i),translated='Synthetic translation '+str(i),image_path=None,table_html='',caption='',translatable=True,bbox=[0,0,1,1])
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send_data(self,data,mime,status=200):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        if self.command!='HEAD':self.wfile.write(data)
    def send_json(self,obj,status=200):
        self.send_data(json.dumps(obj).encode(),'application/json',status)
    def api(self):
        path=urlsplit(self.path).path
        requests.append((self.command,path))
        if path=='/api/papers':
            return self.send_json({'papers':[dict(id='testpaper',title='Research reading fixture',authors='Test Author',filename='test.pdf',pages=30,size=pdf.stat().st_size,created_at=100,status='ready',error='',translated=30,blocks=30,thumb_url=None,file_url='/api/papers/testpaper/file')]})
        if path=='/api/folders':return self.send_json({'folders':[]})
        if path.endswith('/blocks'):
            return self.send_json(dict(paper_id='testpaper',title='Research reading fixture',authors='Test Author',affiliation='',page_count=30,page_sizes=[[595,842]]*30,columns=1,glossary={},translation_lang='zh-Hans',blocks=[block(i) for i in range(1,31)]))
        if path.endswith('/annotations'):return self.send_json({'annotations':[]})
        if path.endswith('/highlights'):return self.send_json({'highlights':[],'pages':{}})
        if '/translated-page/' in path:
            n=int(path.split('/')[-1].split('.')[0])
            width=int(parse_qs(urlsplit(self.path).query).get('width',['1800'])[0])
            with fitz.open(translated) as d:
                p=d[n-1]
                body=p.get_pixmap(matrix=fitz.Matrix(width/p.rect.width,width/p.rect.width),alpha=False).tobytes('png')
            # Model an uncached local raster response; no external service.
            time.sleep(.07)
            return self.send_data(body,'image/png')
        if path.endswith('/translated-pdf') and fallback and self.command=='GET':
            return self.send_data(b'Invalid translated artifact for fallback test','application/pdf')
        if path.endswith('/translated-pdf') or path.endswith('/file'):
            return self.send_data((translated if path.endswith('/translated-pdf') else pdf).read_bytes(),'application/pdf')
        if path=='/api/health':return self.send_json({'ok':True})
        if path=='/api/toolchain/bootstrap':return self.send_json({'ready':True,'firstRun':False,'items':[],'error':'','updatedAt':0})
        if path=='/api/research/projects':return self.send_json({'items':[]})
        return self.send_json({},404)
    do_GET=api
    do_HEAD=api
    do_POST=api
    do_PUT=api
    do_PATCH=api
    do_DELETE=api
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
port=server.server_address[1]
api_port=port
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
config=root/'web'/('.tmp-pdf-translation-'+uuid.uuid4().hex[:8]+'.config.mjs')
config.write_text("import {defineConfig} from 'vite';import react from '@vitejs/plugin-react';import {pdfjsSupportAssets} from './vite.pdfjs-support';export default defineConfig({plugins:[react(),pdfjsSupportAssets()],server:{host:'127.0.0.1',hmr:false,proxy:{'/api':'http://127.0.0.1:"+str(api_port)+"'}}})",encoding='utf-8')
vlog=(run/'vite.log').open('wb')
vite=subprocess.Popen(['node',str(root/'web/node_modules/vite/bin/vite.js'),'--config',str(config),'--port',str(port),'--strictPort'],cwd=root/'web',stdout=vlog,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
wait(lambda:urllib.request.urlopen(f'http://127.0.0.1:{port}/',timeout=1).status==200)

with socket.socket() as s:s.bind(('127.0.0.1',0));bp=s.getsockname()[1]
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
browser=subprocess.Popen([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(bp),'--remote-allow-origins=*','--user-data-dir='+str(run/('profile-'+uuid.uuid4().hex[:8])),'--no-proxy-server','--window-size=1200,900','about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
try:
 target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{bp}/json/list',timeout=1))) if x['type']=='page')
 ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=30)
 req=0;errors=[]
 def cdp(method,params=None):
  global req
  req+=1;ws.send(json.dumps({'id':req,'method':method,'params':params or {}}))
  while True:
   d=json.loads(ws.recv())
   if d.get('method')=='Runtime.exceptionThrown':errors.append(d.get('params',{}))
   if d.get('id')==req:
    if 'error' in d:raise RuntimeError(d)
    return d.get('result',{})
 def js(expr,await_promise=False):
  r=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True,'awaitPromise':await_promise})
  if 'exceptionDetails' in r:raise RuntimeError(r['exceptionDetails'])
  return r['result'].get('value')
 def click(sel):
  if 'data-reader-dock-key' in sel:
   if js("!!document.querySelector('.reader-dock-reveal')"):js("document.querySelector('.reader-dock-reveal').click()")
   assert not js("!!document.querySelector('.mobile-dock[data-assistant-hidden=true]')"),"assistant sheet must be closed before the dock can be clicked"
  assert js("(()=>{const n=document.querySelector("+json.dumps(sel)+");if(!n)return false;n.click();return true})()"),sel
 def clicktext(sel,phrase):
  assert js("(()=>{const n=[...document.querySelectorAll("+json.dumps(sel)+")].find(n=>n.textContent.includes("+json.dumps(phrase)+"));if(!n)return false;n.click();return true})()"),(sel,phrase)
 def snap(name):(run/name).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})['data']))
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*']})


 cdp('Emulation.setDeviceMetricsOverride',{'width':1440,'height':900,'deviceScaleFactor':1,'mobile':False})
 cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?p=testpaper'})
 wait(lambda:js("!!document.querySelector('.pdf-view') || document.body.innerText.includes('PDF')"),90)
 print("MODE BUTTONS",js("[...document.querySelectorAll('button')].map(n=>({text:n.innerText,title:n.title,cls:n.className})).filter(x=>x.text.includes('PDF')||x.title.includes('PDF'))"),flush=True)
 start=time.perf_counter()
 click('[data-key=dual]')
 def state(page):
  return js("""(()=>{const p=document.querySelector('.dual-pane-zh [data-page="'+"""+str(page)+"""+'"]');if(!p)return null;const img=p.querySelector('img.pdf-page-raster');const can=p.querySelector('canvas');return {display:p.getBoundingClientRect().width,img:img?.complete&&img.naturalWidth||0,canvas:can?.width||0,canvasHeight:can?.height||0,canvasVisible:can&&getComputedStyle(can).visibility==='visible',text:!!p.querySelector('.textLayer span'),canvases:document.querySelectorAll('.dual-pane-zh canvas').length,raster:document.querySelectorAll('.dual-pane-zh img.pdf-page-raster').length}})()""")
 if fallback:
  def fallback_page(n):
   return js(f"document.querySelector('.dual-pane-zh [data-page=\"{n}\"] .pdf-page-frame img')?.naturalWidth||0")
  wait(lambda:fallback_page(1),60)
  js("document.querySelector('.dual-pane-zh [data-page=\"20\"]').scrollIntoView({block:'start'})")
  wait(lambda:fallback_page(20),30)
  pngs=[p for method,p in requests if method=='GET' and 'translated-page/' in p]
  assert not any(method=='GET' and '/api/papers/testpaper/page/' in p for method,p in requests),requests
  assert len(pngs)<=7,pngs
  print('PASS invalid translated PDF falls back to bounded true translated raster, never original PDF',pngs,flush=True)
  sys.exit(0)
 first_visual=wait(lambda:js("!![...document.querySelectorAll('.dual-pane-zh img.pdf-page-raster')].find(n=>n.complete&&n.naturalWidth>0)||!![...document.querySelectorAll('.dual-pane-zh canvas')].find(n=>n.width>0&&getComputedStyle(n).visibility==='visible')"),60)
 visual_ms=1000*(time.perf_counter()-start)
 first=wait(lambda:(x if ((x:=state(1)) and (x["img"] or x["canvasVisible"]) and x["text"]) else None),60)
 first_ms=1000*(time.perf_counter()-start)
 first=wait(lambda:(x if ((x:=state(1)) and x['canvasVisible'] and x['canvas']>=600 and x['canvasHeight']>=600 and not x['img'] and x['text']) else None),50)
 vector_ms=1000*(time.perf_counter()-start)
 time.sleep(.4)
 paths=lambda: [b for a,b in requests if a=='GET' and ('translated-pdf' in b or 'translated-page/' in b)]
 print("FIRST_VISUAL_MS",round(visual_ms,1),"FIRST_SELECTABLE_MS",round(first_ms,1),"FIRST_VECTOR_MS",round(vector_ms,1),first,"requests",paths(),flush=True)
 def chinese_ink(n):
  return js(f'''(()=>{{const root=document.querySelector('.dual-pane-zh [data-page="{n}"]');const c=root?.querySelector('canvas');if(!c||c.width<600||getComputedStyle(c).visibility!=='visible')return null;const ctx=c.getContext('2d');const x=Math.round(c.width*.1),y=Math.round(c.height*.15),w=Math.round(c.width*.8),h=Math.round(c.height*.7);const p=ctx.getImageData(x,y,w,h).data;let ink=0,k=0;for(let i=0;i<p.length;i+=16){{k++;if(p[i]<160&&p[i+1]<160&&p[i+2]<160)ink++}}return {{density:ink/k,selectable:root.querySelector('.textLayer')?.textContent.includes('翻译后论文正文')}}}})()''')
 nonembedded=chinese_ink(1)
 assert nonembedded and nonembedded['density']>.004 and nonembedded['selectable'],nonembedded
 print('NONEMBEDDED CJK canvas ink',nonembedded,flush=True)
 snap('desktop-first.png')

 if '--scroll-sync' in sys.argv:
  # Trusted CDP wheel events mimic real mouse/trackpad input, not scrollTop
  # assignments or synthetic events that bypass Chromium's scrolling default.
  def metrics():
   return js("""(()=>{const a=document.querySelector('.dual-pane-pdf .pdf-view'),b=document.querySelector('.dual-pane-zh .pdf-view');const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return {a:a.scrollTop,b:b.scrollTop,am:a.scrollHeight-a.clientHeight,bm:b.scrollHeight-b.clientHeight,left:[ar.left+ar.width*.45,ar.top+ar.height*.45],right:[br.left+br.width*.45,br.top+br.height*.45]}})()""")
  def exercise(side, delta):
   before=metrics(); x,y=before[side]
   js("""(()=>{const a=document.querySelector('.dual-pane-pdf .pdf-view'),b=document.querySelector('.dual-pane-zh .pdf-view');window.__scrollSamples=[];window.__collectScroll=true;const tick=()=>{if(!window.__collectScroll)return;const am=a.scrollHeight-a.clientHeight,bm=b.scrollHeight-b.clientHeight;window.__scrollSamples.push({a:a.scrollTop,b:b.scrollTop,error:Math.abs(a.scrollTop/am*bm-b.scrollTop)});requestAnimationFrame(tick)};requestAnimationFrame(tick)})()""")
   for _ in range(12):
    cdp('Input.dispatchMouseEvent',{'type':'mouseWheel','x':x,'y':y,'deltaX':0,'deltaY':delta})
    time.sleep(.018)
   time.sleep(.25)
   samples=js("window.__collectScroll=false;window.__scrollSamples")
   after=metrics(); moved=abs(after['a']-before['a'])
   moving=[s for i,s in enumerate(samples) if i and (abs(s['a']-samples[i-1]['a'])>.1 or abs(s['b']-samples[i-1]['b'])>.1)]
   stats={'side':side,'moved':round(moved,1),'frames':len(moving),'maxError':round(max([s['error'] for s in moving] or [0]),2),'lagFrames':sum(s['error']>2 for s in moving),'finalError':round(abs(after['a']/after['am']*after['bm']-after['b']),2)}
   print('SYNC_SCROLL',stats,flush=True)
   assert moved>200,stats
   if '--baseline-scroll' not in sys.argv:
    assert stats['lagFrames']<=1 and stats['finalError']<=2,stats
   return stats
  exercise('left',85)
  exercise('right',70)
  exercise('left',-60)
  exercise('right',-70)
  if '--baseline-scroll' not in sys.argv:
   # Tiny touchpad samples should accumulate rather than round to zero.
   small_before=metrics()
   x,y=small_before['left']
   for _ in range(20):
    cdp('Input.dispatchMouseEvent',{'type':'mouseWheel','x':x,'y':y,'deltaX':0,'deltaY':0.5})
    time.sleep(.012)
   time.sleep(.2)
   small_after=metrics()
   assert small_after['a']-small_before['a']>=3,(small_before,small_after)
   assert abs(small_after['a']/small_after['am']*small_after['bm']-small_after['b'])<=2,small_after
   print('PASS accumulated fractional touchpad deltas',round(small_after['a']-small_before['a'],2),flush=True)
   # Toggle sync using the real top-bar control; only the chosen pane moves.
   click('.topbar-dual-actions .dual-source-toggle')
   wait(lambda:js("!document.querySelector('.dual-reader[data-scroll-linked=true]')"))
   before=metrics();x,y=before['right']
   for _ in range(5):
    cdp('Input.dispatchMouseEvent',{'type':'mouseWheel','x':x,'y':y,'deltaX':0,'deltaY':80})
   time.sleep(.3)
   after=metrics()
   assert abs(after['a']-before['a'])<=2 and after['b']-before['b']>200,(before,after)
   click('.topbar-dual-actions .dual-source-toggle')
   wait(lambda:js("!!document.querySelector('.dual-reader[data-scroll-linked=true]')"))
   time.sleep(.2)
   exercise('right',60)
   print('PASS independent-scroll toggle and re-link',flush=True)
   # Preserve Ctrl+wheel PDF zoom. It must not be treated as scrolling.
   visible=js("document.querySelector('.dual-pane-zh .pdf-pages').getBoundingClientRect().width")
   x,y=metrics()['right']
   cdp('Input.dispatchMouseEvent',{'type':'mouseWheel','x':x,'y':y,'deltaX':0,'deltaY':-100,'modifiers':2})
   wait(lambda:js("document.querySelector('.dual-pane-zh .pdf-pages').getBoundingClientRect().width")>visible+4,10)
   time.sleep(.6)
   exercise('left',60)
   print('PASS Ctrl+wheel zoom and linked scroll at unequal zoom',flush=True)
   # The hand tool also commits the linked pane during pointermove instead
   # of waiting for the native scroll event.
   click('.pdf-browse-toggle[data-tool=hand]')
   wait(lambda:js("!!document.querySelector('.dual-pane-zh .pdf-view[data-tool=hand]')"))
   before=metrics();x,y=before['right'];errors_pan=[]
   cdp('Input.dispatchMouseEvent',{'type':'mousePressed','x':x,'y':y,'button':'left','buttons':1,'clickCount':1})
   for i in range(1,9):
    cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':x,'y':y-i*20,'button':'none','buttons':1})
    now=metrics();errors_pan.append(abs(now['a']/now['am']*now['bm']-now['b']))
   cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','x':x,'y':y-160,'button':'left','buttons':0,'clickCount':1})
   after=metrics()
   assert after['b']-before['b']>100 and max(errors_pan)<=2,(before,after,errors_pan)
   print('PASS linked hand drag',round(max(errors_pan),2),flush=True)
  print('PASS paired desktop wheel sequence',flush=True)
  sys.exit(0)
 def goto(page):
  start=time.perf_counter()
  js(f"document.querySelector('.dual-pane-zh [data-page=\"{page}\"]').scrollIntoView({{block:'start'}})")
  v=wait(lambda:(x if ((x:=state(page)) and (x['img'] or (x['canvasVisible'] and x['canvas']>=600 and x['canvasHeight']>=600)) and x['text']) else None),50)
  return round(1000*(time.perf_counter()-start),1),v
 assert first['canvas']>0 and first['text'],first
 print("NEXT",goto(2),"requests",paths(),flush=True)
 print("FAR",goto(20),flush=True)
 embedded=chinese_ink(20)
 assert embedded and embedded['density']>.004 and embedded['selectable'],embedded
 print('EMBEDDED CJK canvas ink',embedded,flush=True)
 snap('desktop-embedded-cjk.png')
 print("BACK",goto(2),flush=True)
 print("ZOOM BUTTONS",js("[...document.querySelectorAll('.dual-pane-zh button')].map(n=>({text:n.innerText,title:n.title,cls:n.className}))"),flush=True)
 cdp('Runtime.evaluate',{'expression':"document.querySelector('.dual-pane-zh .pdf-view').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-100,bubbles:true,cancelable:true}))"})
 for _ in range(3):js("document.querySelector('.dual-pane-zh .pdf-view').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-100,bubbles:true,cancelable:true}))")
 time.sleep(1.5)
 zoomed=state(2)
 print("ZOOM",zoomed,flush=True)
 assert zoomed['canvas']>first['canvas'] and zoomed['canvas']*zoomed['canvasHeight']<=8_010_000,zoomed
 assert zoomed['canvases']<=4,zoomed
 assert len([p for p in paths() if 'translated-page/' in p])<=1,paths()
 assert len([p for p in paths() if p.endswith('translated-pdf')])==1,paths()
 zoomink=chinese_ink(2)
 assert zoomink and zoomink['density']>.004 and zoomink['selectable'],zoomink
 snap('desktop-zoom.png')
 print("FINAL REQUESTS",paths(),flush=True)
 # Document version and translated pages must be actual translated content,
 # not source imagery. Text remains selectable in the vector layer.
 assert js("document.querySelector('.dual-pane-zh .textLayer')?.innerText.includes('TRANSLATED LAYOUT')")
 print("PASS desktop translated PDF first paint, selectable vector page, near/far navigation, bounded requests and adaptive zoom")
finally:
 browser.terminate();vite.terminate();vlog.close();config.unlink(missing_ok=True);server.shutdown()
