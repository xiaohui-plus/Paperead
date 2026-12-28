"""Tablet pen tray drag regression (offline synthetic PDF, isolated Vite and Edge CDP).

Run from the repository: python scripts/test-tablet-pen-drag.py
Requires a supported Python with pymupdf and websocket-client, Node/Vite
dependencies installed in web/node_modules, and Microsoft Edge on Windows.
No real PDF, synced library, API key, model, upload or production server is used.
Screenshots and measured brush results: .tmp/tablet-pen-drag-test/.
"""

import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,uuid,http.server
import websocket
import pymupdf as fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'tablet-pen-drag-test';run.mkdir(parents=True,exist_ok=True)
pdf=run/'mobile-study-test.pdf'
doc=fitz.open()
for i in range(3):
 p=doc.new_page(width=595,height=842)
 p.insert_text((65,90),f'PAPEREAD MOBILE STUDY FIXTURE - PAGE {i+1}',fontsize=19)
 for y in range(125,760,40):p.insert_text((65,y),'An original test paragraph for reading, highlighting and annotation.',fontsize=12)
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
 wait(lambda:js("!!document.querySelector('[data-library-file-import]')"),60);upload()
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')&&document.querySelector('.tablet-pen-layer')?.dataset.active==='true'"),90)
 # Let the immersive dock settle so it cannot change the tray's available bounds during measurements.
 wait(lambda:js("!!document.querySelector('.tablet-reader-actions, .reader-dock-reveal')"),15)
 time.sleep(.35)
 def box(sel):
  return js("(()=>{const e=document.querySelector("+json.dumps(sel)+");if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}})()")
 tray='.tablet-pen-tray';handle='.tablet-pen-handle';browse='.tablet-pen-browse';steel='.tablet-pen-button[data-tool=pen]';strip='.tablet-pen-strip .reader-strip-scroll'
 def state():
  return js("(()=>{const e=document.querySelector('.tablet-pen-tray');return {dock:e.dataset.dock,collapsed:e.dataset.collapsed,dragging:e.dataset.dragging}})()")
 def active():
  return js("document.querySelector('.tablet-pen-tray [aria-pressed=true]')?.dataset.tool")
 def point(sel):
  b=box(sel);assert b and b['w']>0 and b['h']>0
  return b['x']+b['w']/2,b['y']+b['h']/2
 def tap(sel):
  x,y=point(sel);touch('touchStart',[(x,y)]);time.sleep(.045);touch('touchEnd',[]);time.sleep(.2)
 def drag(sel,dx,dy,mouse=False,measure=True):
  sx,sy=point(sel);before=box(tray);errors=[]
  if mouse:cdp('Input.dispatchMouseEvent',{'type':'mousePressed','x':sx,'y':sy,'button':'left','buttons':1,'clickCount':1})
  else:touch('touchStart',[(sx,sy)])
  for i in range(1,9):
   x,y=sx+dx*i/8,sy+dy*i/8
   if mouse:cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':x,'y':y,'buttons':1})
   else:touch('touchMove',[(x,y)])
   time.sleep(.03)
   if measure and i>=2:
    # Test targets stay clear of clamps; compare the live painted rect,
    # not the stored placement or eventual snap position.
    r=box(tray);errors.append(max(abs(r['x']-before['x']-dx*i/8),abs(r['y']-before['y']-dy*i/8)))
  if mouse:cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','x':sx+dx,'y':sy+dy,'button':'left','buttons':0,'clickCount':1})
  else:touch('touchEnd',[])
  if errors:assert max(errors)<3, (sel,errors)
  time.sleep(.24)
  return errors
 assert state()['dock']=='right' and state()['collapsed']=='false'
 original=box(tray)
 # Holding near the end of a vertical tray and dragging along its current
 # edge must settle at the translated tray top, not recenter around the finger.
 e1=drag(handle,0,55)
 shifted=box(tray)
 assert state()['dock']=='right' and abs(shifted['y']-original['y']-55)<2,(original,shifted,state())
 assert active()=='hand'
 # Native axial touch scroll must move the inner strip without moving tray.
 scroll0=js("document.querySelector("+json.dumps(strip)+").scrollTop")
 start=box(tray);px,py=point(steel)
 touch('touchStart',[(px,py)])
 for i in range(1,8):touch('touchMove',[(px,py-i*13)]);time.sleep(.025)
 touch('touchEnd',[]);time.sleep(.3)
 scroll1=js("document.querySelector("+json.dumps(strip)+").scrollTop")
 end=box(tray);assert scroll1>scroll0+40 and abs(end['x']-start['x'])<1 and abs(end['y']-start['y'])<1,(scroll0,scroll1,start,end)
 assert active()=='hand'
 js("document.querySelector("+json.dumps(strip)+").scrollTop=0");time.sleep(.15)
 # Cross-axis swipe starting on pen moves expanded tray, and cannot select pen.
 e2=drag(steel,-80,0)
 assert state()['collapsed']=='false' and active()=='hand',state()
 # It will still snap to nearest right edge, but tracking before release was tested.
 assert state()['dock']=='right'
 # Mouse drag from a pen button crosses across the viewport and docks left
 # without activating that pen. The tray remains expanded.
 e3=drag(steel,-880,0,mouse=True)
 assert state()['dock']=='left' and state()['collapsed']=='false' and active()=='hand',state()
 snap('expanded-left.png')
 tap(steel);wait(lambda:active()=='pen')
 assert js("document.querySelector('.pdf-view').classList.contains('is-inking')")
 # Browse is clickable but a drag from it must not change the selected pen.
 e4=drag(browse,180,35,mouse=True)
 assert active()=='pen' and state()['collapsed']=='false'
 tap(browse);wait(lambda:active()=='hand')
 # The next click on handle after a drag is not swallowed; collapse and move.
 tap(handle);wait(lambda:state()['collapsed']=='true')
 b=box(tray);assert b['w']<=46.5 and b['h']<=46.5,b
 e5=drag(handle,960-b['x'],350-b['y'])
 assert state()['collapsed']=='true' and state()['dock']=='right',state()
 tap(handle);wait(lambda:state()['collapsed']=='false')
 # rotate and verify placement remains in viewport and persists on reload.
 size(768,1024);time.sleep(.4);r=box(tray);assert r['right']<=768 and r['bottom']<=1024 and r['x']>=0 and r['y']>=0,r
 snap('rotated-expanded.png')
 persisted=js("JSON.parse(localStorage.getItem('paperead.tabletPenDock'))")
 cdp('Page.reload');wait(lambda:js("document.querySelector('.tablet-pen-layer')?.dataset.active==='true'"),60)
 assert state()['dock']==persisted['dock'] and state()['collapsed']=='false'
 # Mouse axial scroll is still supplied by ReaderScrollStrip, not tray drag.
 js("document.querySelector("+json.dumps(strip)+").scrollTop=0");time.sleep(.1)
 start=box(tray);scroll0=js("document.querySelector("+json.dumps(strip)+").scrollTop")
 drag(steel,0,-100,mouse=True,measure=False)
 scroll1=js("document.querySelector("+json.dumps(strip)+").scrollTop")
 assert scroll1>scroll0+45 and abs(box(tray)['x']-start['x'])<1 and active()=='hand',(scroll0,scroll1)
 assert not js("!!document.querySelector('.pdf-draw-layer,.pdf-ink-layer path')"),'tray dragging accidentally inked page'
 measured={'passed':True,'max_touch_handle_error_px':max(e1),'max_touch_pen_error_px':max(e2),'max_mouse_pen_error_px':max(e3),'max_mouse_browse_error_px':max(e4),'max_collapsed_error_px':max(e5),'rotated_bounds':r,'persisted':persisted}
 (run/'results.json').write_text(json.dumps(measured,indent=2),encoding='utf-8')
 print('PASS tray live tracking, axis scroll, touch/mouse expanded and collapsed drag, click guards, rotation and persistence',measured)
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close()
 conf.unlink(missing_ok=True)