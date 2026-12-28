"""Tablet writing regression (offline synthetic PDF, isolated Vite and Edge CDP).

Run from the repository: python scripts/test-tablet-rich-ink.py
Requires a supported Python with pymupdf and websocket-client, Node/Vite
dependencies installed in web/node_modules, and Microsoft Edge on Windows.
No real PDF, synced library, API key, model, upload or production server is used.
Screenshots and measured brush results: .tmp/tablet-rich-ink-test/.
"""

import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,uuid,http.server
import websocket
import pymupdf as fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'tablet-rich-ink-test';run.mkdir(parents=True,exist_ok=True)
pdf=run/'mobile-study-test.pdf'
doc=fitz.open()
for i in range(2):
 p=doc.new_page(width=595,height=842)
 p.insert_text((65,90),f'PAPEREAD MOBILE STUDY FIXTURE - PAGE {i+1}',fontsize=19)
 for y in range(125,760,40):p.insert_text((65,y),'An original test paragraph for reading, highlighting and annotation.',fontsize=12)
# Real image-only page: no textLayer glyphs, but all pen marks must work.
scan=fitz.open();scanpage=scan.new_page(width=595,height=842)
for y in range(100,760,40):scanpage.insert_text((65,y),'Synthetic image-only study page.',fontsize=14)
scanimage=scanpage.get_pixmap(matrix=fitz.Matrix(1.5,1.5));p=doc.new_page(width=595,height=842);p.insert_image(p.rect,stream=scanimage.tobytes('png'));scan.close()
doc.save(pdf);doc.close()
def wait(fn,sec=30):
 end=time.monotonic()+sec;err=None
 while time.monotonic()<end:
  try:
   v=fn()
   if v:return v
  except Exception as e:err=e
  time.sleep(.2)
 raise AssertionError(f'timed out: {err!r}')
# The synthetic PDF is imported from disk and stays local. Disable API service
# entirely: this regression must never depend on real credentials or model calls.
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def unavailable(self):
  body=b'{"detail":"Offline tablet pen regression"}'
  self.send_response(503)
  self.send_header('Content-Type','application/json')
  self.send_header('Content-Length',str(len(body)))
  self.end_headers()
  if self.command!='HEAD':self.wfile.write(body)
 do_GET=do_HEAD=do_POST=do_PUT=do_PATCH=do_DELETE=unavailable
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
port=server.server_address[1]
backend_port=port
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
conf=root/'web'/('.tmp-selection-translate-'+uuid.uuid4().hex[:8]+'.mjs')
conf.write_text("import {defineConfig} from 'vite'; import react from '@vitejs/plugin-react'; export default defineConfig({plugins:[react()],server:{host:'127.0.0.1',port:"+str(port)+",proxy:{'/api':'http://127.0.0.1:"+str(backend_port)+"'}}})",encoding='utf-8')
vitelog=(run/'vite.log').open('wb')
vite=subprocess.Popen(['node',str(root/'web/node_modules/vite/bin/vite.js'),'--config',str(conf),'--strictPort'],cwd=root/'web',stdout=vitelog,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
wait(lambda:urllib.request.urlopen(f'http://127.0.0.1:{port}/',timeout=2).status==200,30)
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
  assert js("(()=>{const n=document.querySelector("+json.dumps(sel)+");if(!n)return false;n.click();return true})()"),sel
 def clicktext(sel,phrase):
  assert js("(()=>{const n=[...document.querySelectorAll("+json.dumps(sel)+")].find(n=>n.textContent.includes("+json.dumps(phrase)+"));if(!n)return false;n.click();return true})()"),(sel,phrase)
 def snap(name):(run/name).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})['data']))
 def size(w,h):
  cdp('Emulation.setDeviceMetricsOverride',{'width':w,'height':h,'deviceScaleFactor':1,'mobile':True,'screenWidth':w,'screenHeight':h})
  cdp('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':5})
 def upload():
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[type=file][data-library-file-import]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(pdf)]})
 def touch(typ,points):
  cdp('Input.dispatchTouchEvent',{'type':typ,'touchPoints':[dict(x=x,y=y,id=i) for i,(x,y) in enumerate(points)]})
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*']})
 url=f'http://127.0.0.1:{port}/?edition=mobile'
 cdp('Emulation.setUserAgentOverride',{'userAgent':'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/537.36 Safari/537.36'})
 size(1024,768);cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('[data-library-file-import]')"),60)
 upload()
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')&&document.querySelector('.tablet-pen-layer')?.dataset.active==='true'"),90)
 paperid=js("new URL(location.href).searchParams.get('p')")
 def boxes(sel):
  return js("(()=>{const e=document.querySelector("+json.dumps(sel)+");if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}})()")
 def tap(sel):
  js("document.querySelector("+json.dumps(sel)+").scrollIntoView({block:'nearest',inline:'nearest'})")
  time.sleep(.15)
  b=boxes(sel);assert b and b['w']>0 and b['h']>0,(sel,b)
  x,y=b['x']+b['w']/2,b['y']+b['h']/2
  touch('touchStart',[(x,y)]);time.sleep(.04);touch('touchEnd',[]);time.sleep(.18)
 def brush(key):
  sel='.tablet-pen-button[data-brush='+key+']'
  tap(sel)
  wait(lambda:js("document.querySelector("+json.dumps(sel)+")?.getAttribute('aria-pressed')==='true'"))
  return sel
 def rows():
  return js("new Promise((resolve,reject)=>{let r=indexedDB.open('paperead-mobile-pdf-state',2);r.onerror=reject;r.onsuccess=()=>{let tx=r.result.transaction(['marks']),m=tx.objectStore('marks').index('byDocument').getAll("+json.dumps(paperid)+");tx.oncomplete=()=>{resolve(m.result.map(a=>a.annotation));r.result.close()}}})",True)
 def stroke(yidx,mouse=False):
  page=boxes('.pdf-page-frame');view=boxes('.pdf-view')
  x=max(page['x']+42,view['x']+30);y=max(page['y']+65,view['y']+65)+yidx*30
  pressures=[.16,.28,.46,.83,.92,.72,.39,.24]
  if mouse:
   touch('touchStart',[(x,y)])
   for i in range(1,8):touch('touchMove',[(x+i*14,y+(i%3)*5)]);time.sleep(.03)
   touch('touchEnd',[])
  else:
   cdp('Input.dispatchMouseEvent',{'type':'mousePressed','x':x,'y':y,'button':'left','buttons':1,'clickCount':1,'pointerType':'pen','force':pressures[0]})
   for i,p in enumerate(pressures[1:],1):
    cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':x+i*14,'y':y+(i%3)*5,'buttons':1,'pointerType':'pen','force':p});time.sleep(.035)
   cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','x':x+112,'y':y,'button':'left','buttons':0,'clickCount':1,'pointerType':'pen','force':0})
 wait(lambda:js("document.querySelectorAll('.tablet-pen-button[data-brush]').length===6"))
 snap('tablet-six-pens.png')
 js("(()=>{window.qaInkTiming=[];let latest=null;document.addEventListener('pointermove',e=>{if(e.pointerType==='pen'&&e.buttons)latest=performance.now()},true);new MutationObserver(rows=>{if(latest===null)return;for(const r of rows)if(r.target.matches?.('.pdf-draw-layer[data-pdf-live-ink=pen] path')&&r.attributeName==='d'){window.qaInkTiming.push(performance.now()-latest);latest=null;break}}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['d']});return true})()" )
 classic=brush('tablet-pen')
 if not js("!!document.querySelector('.tablet-pen-settings')"):tap(classic)
 wait(lambda:js("!!document.querySelector('.tablet-pen-settings')"))
 tap('.tablet-pen-settings [aria-label=粉色]')
 tap('.tablet-pen-settings [aria-label=增大粗细]')
 tap('.tablet-pen-settings-close')
 stroke(0);wait(lambda:len(rows())==1)
 classicRow=rows()[0]['strokes'][0];assert classicRow['ink']['mode']=='pressure' and len(classicRow['ink']['pressure'])==len(classicRow['points']),classicRow
 ball=brush('tablet-ballpoint');stroke(1);wait(lambda:len(rows())==2)
 pencil=brush('tablet-pencil');stroke(2);wait(lambda:len(rows())==3)
 soft=brush('tablet-brush');tap(soft);wait(lambda:js("!!document.querySelector('.tablet-pen-settings')"))
 tap('.tablet-pen-settings [aria-label=深红]')
 tap('.tablet-pen-settings [aria-label=增大粗细]')
 snap('tablet-brush-settings.png')
 tap('.tablet-pen-settings-close')
 stroke(3);wait(lambda:len(rows())==4)
 gel=brush('tablet-gel');stroke(4);wait(lambda:len(rows())==5)
 fine=brush('tablet-fineliner');stroke(5);wait(lambda:len(rows())==6)
 strokes=[a['strokes'][0] for a in rows()]
 measured=[dict(color=s['color'],width=s['width'],opacity=s['opacity'],mode=s['ink']['mode'],profile=s['ink'].get('profile'),points=len(s['points']),pressure_min=min(s['ink']['pressure']) if s['ink'].get('pressure') else None,pressure_max=max(s['ink']['pressure']) if s['ink'].get('pressure') else None) for s in strokes]
 print('saved strokes',measured,flush=True)
 assert any(s['ink']['mode']=='uniform' and abs(s['width']-1.6)<.01 and s['opacity']==1 for s in strokes)
 assert any(s['ink']['mode']=='pressure' and s['color']=='#666b73' and s['opacity']==.58 for s in strokes)
 assert any(s['ink']['mode']=='pressure' and s['color']=='#b83f4a' and s['width']>5.4 for s in strokes)
 assert classicRow['width']>2.6 and min(classicRow['ink']['pressure'])<.4 and max(classicRow['ink']['pressure'])>.7
 assert {s['ink'].get('profile') for s in strokes}=={'fountain','ballpoint','pencil','brush','gel','fineliner'},strokes
 timing=sorted(js('window.qaInkTiming'));assert len(timing)>=6,timing
 measuredTiming={'samples':len(timing),'median_ms':round(timing[len(timing)//2],2),'p95_ms':round(timing[min(len(timing)-1,int(len(timing)*.95))],2),'max_ms':round(timing[-1],2)}
 print('browser pointermove-to-live-SVG mutation ms (not physical latency)',measuredTiming,flush=True)
 snap('tablet-six-strokes.png')
 # Finger is navigation by default for every tool; a pen stroke stays on the
 # page and the original tool remains selected. Touch-only pinch changes PDF zoom.
 time.sleep(.35)
 view=boxes('.pdf-view');x=max(view['x']+200,180);y=view['y']+280
 top=js("document.querySelector('.pdf-view').scrollTop")
 touch('touchStart',[(x,y)]);touch('touchMove',[(x,y-80)]);touch('touchEnd',[]);time.sleep(.3)
 assert len(rows())==6 and js("document.querySelector('.pdf-view').scrollTop")>=top+40,(top,js("document.querySelector('.pdf-view').scrollTop"))
 width=js("document.querySelector('.pdf-page-frame').getBoundingClientRect().width")
 touch('touchStart',[(x-50,y),(x+50,y)]);touch('touchMove',[(x-82,y),(x+82,y)]);touch('touchEnd',[])
 wait(lambda:js("document.querySelector('.pdf-page-frame').getBoundingClientRect().width")>width*1.01,15)
 assert len(rows())==6
 js("document.querySelector('.pdf-view').scrollTop=0");time.sleep(.6)
 # Actual pen inputs with underscore/wave tools on PDF text. No native
 # selection or floating note editor is needed; marks retain editable ink geometry.
 span=js("(()=>{let e=[...document.querySelectorAll('.pdf-page-frame .textLayer span')].find(n=>{let r=n.getBoundingClientRect();return n.textContent.includes('original test paragraph')&&r.top>100&&r.bottom<620});if(!e)return null;let r=e.getBoundingClientRect();return{x:r.left+8,y:r.bottom+3,w:r.width};})()")
 assert span, 'visible text fixture not found'
 def mark(which,count,dy=0):
  sel='.tablet-pen-button[data-tool='+which+']';tap(sel);wait(lambda:js("document.querySelector("+json.dumps(sel)+")?.getAttribute('aria-pressed')==='true'"))
  x=span['x'];y=span['y']+dy;end=x+min(130,span['w']-14)
  cdp('Input.dispatchMouseEvent',{'type':'mousePressed','x':x,'y':y,'button':'left','buttons':1,'clickCount':1,'pointerType':'pen','force':.7})
  for i in range(1,8):cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':x+(end-x)*i/8,'y':y,'buttons':1,'pointerType':'pen','force':.7});time.sleep(.02)
  cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','x':end,'y':y,'button':'left','buttons':0,'clickCount':1,'pointerType':'pen','force':0})
  wait(lambda:len(rows())==count)
 mark('underline',7);mark('wavy',8,7)
 marks=[a for a in rows() if not a['strokes'][0].get('ink')]
 assert len(marks)==2 and all(a['block_id']=='__draw_stroke__' and a['kind']=='comment' for a in marks),marks
 assert {a['line_style'] for a in marks}=={'underline','wavy'},marks
 lines=sorted([a['strokes'][0]['points'] for a in marks],key=len)
 assert len(lines[0])==2 and abs(lines[0][0][1]-lines[0][1][1])<1e-7 and len(lines[1])>8 and max(p[1] for p in lines[1])-min(p[1] for p in lines[1])>.001,lines
 assert not js("!!document.querySelector('.selection-toolbar')")
 snap('tablet-mark-tools.png')
 # Finger never erases or draws with a marking tool active.
 time.sleep(.35);touch('touchStart',[(x,y)]);touch('touchMove',[(x,y-55)]);touch('touchEnd',[]);time.sleep(.3);assert len(rows())==8
 # Real scan page has no PDF text glyphs. Direct marks retain raw page geometry.
 js("document.querySelector('.pdf-page[data-page=\"3\"]').scrollIntoView({block:'start'})")
 wait(lambda:js("!!document.querySelector('.pdf-page[data-page=\"3\"] canvas')"),30)
 time.sleep(.5)
 assert js("document.querySelectorAll('.pdf-page[data-page=\"3\"] .textLayer span').length===0")
 scanframe=boxes('.pdf-page[data-page=\"3\"] .pdf-page-frame');view=boxes('.pdf-view')
 span={'x':max(scanframe['x']+100,view['x']+150),'y':max(scanframe['y']+160,view['y']+150),'w':200}
 mark('underline',9);mark('wavy',10,24);mark('highlight',11,55)
 scanmarks=[a for a in rows() if a['page']==3]
 assert len(scanmarks)==3 and all(a['block_id']=='__draw_stroke__' for a in scanmarks),scanmarks
 assert sorted(len(a['strokes'][0]['points']) for a in scanmarks)[:2]==[2,2]
 assert any(a['kind']=='highlight' and a['strokes'][0]['opacity']<.5 for a in scanmarks)
 assert {a['line_style'] for a in scanmarks if a['kind']=='comment'}=={'underline','wavy'},scanmarks
 snap('tablet-scan-marks.png')

 # Undo and redo via real app controls, then confirm hardware pressure storage survives reload.
 click('.mobile-reader-heading [aria-label=撤销]');wait(lambda:len(rows())==10)
 # Redo may be exposed through the more menu. Verify saved remaining rows across reload.
 cdp('Page.reload');wait(lambda:js("document.querySelector('.tablet-pen-layer')?.dataset.active==='true'&&!!document.querySelector('.pdf-page-frame canvas')"),60)
 assert len(rows())==10 and len([a for a in rows() if a['page']==3])==2
 assert js("localStorage.getItem('paperead.tabletInkBrush')")== 'tablet-fineliner'
 assert js("JSON.parse(localStorage.getItem('paperead.penPrefs.tablet-brush')).inkHex")=='#b83f4a'
 assert js("!localStorage.getItem('paperead.penPrefs.pen')") # desktop pen never mutated
 # Reflow selection tools remain text-only (no unsupported freehand on HTML blocks).
 if not js("!!document.querySelector('.mobile-reader-modes')"):tap('.tablet-reading-mode-handle')
 wait(lambda:js("[...document.querySelectorAll('.mobile-reader-modes button')].some(e=>e.textContent.includes('重排'))"),45)
 clicktext('.mobile-reader-modes button','重排')
 wait(lambda:js("!!document.querySelector('.main-scroll')"),45)
 assert js("!document.querySelector('.tablet-pen-button[data-brush]')")
 size(390,844);time.sleep(.4)
 assert js("!document.querySelector('.tablet-pen-tray')")
 (run/'results.json').write_text(json.dumps({'passed':True,'paper_fixture':pdf.name,'device':'Edge CDP tablet/phone simulation','strokes':measured,'undo_remaining':10,'browser_event_to_live_svg_ms':measuredTiming,'checks':['six distinct nib profiles', 'finger navigation and pinch', 'stylus underline and wave','image-only PDF marks and highlighter','real pressure and uniform lines','independent settings','undo','reload persistence','text-only reflow','phone tray absent','desktop pen preference unchanged']},ensure_ascii=False,indent=2),encoding='utf-8')
 print('PASS six nibs, finger pan/pinch, stylus underline/wave, undo, persistence, phone and reflow')
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close()
 conf.unlink(missing_ok=True)