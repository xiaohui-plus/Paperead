"""Tablet supplement pages regression (offline synthetic PDF, isolated Vite and Edge CDP).

Run from the repository: python scripts/test-tablet-supplement-pages.py
Requires a supported Python with pymupdf and websocket-client, Node/Vite
dependencies installed in web/node_modules, and Microsoft Edge on Windows.
No real PDF, synced library, API key, model, upload or production server is used.
Screenshots and measured brush results: .tmp/tablet-supplement-pages-test/.
"""

import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,uuid,http.server
import websocket
import pymupdf as fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'tablet-supplement-pages-test';run.mkdir(parents=True,exist_ok=True)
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
image=run/'study-diagram.png';scanimage.save(image)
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
 def supp():
  return js("new Promise((resolve,reject)=>{let r=indexedDB.open('paperead-tablet-supplements',1);r.onerror=reject;r.onsuccess=()=>{let tx=r.result.transaction(['pages']),m=tx.objectStore('pages').index('paperId').getAll("+json.dumps(paperid)+");tx.oncomplete=()=>{resolve(m.result.map(p=>({...p,image:p.image?{type:p.image.type,size:p.image.size}:null})));r.result.close()}}})",True)
 def selectTool(key):
  sel='.tablet-pen-button[data-tool='+key+']'
  if not js('document.querySelector('+json.dumps(sel)+')?.getAttribute("aria-pressed")==="true"'):
   tap(sel);wait(lambda:js('document.querySelector('+json.dumps(sel)+')?.getAttribute("aria-pressed")==="true"'))
 def pen(typ,x,y,force=.5):cdp('Input.dispatchMouseEvent',{'type':typ,'x':x,'y':y,'button':'left','buttons':0 if typ=='mouseReleased' else 1,'clickCount':1,'pointerType':'pen','force':force})
 def writeLine(sel,dx=130,yoff=180):
  b=boxes(sel);v=boxes('.pdf-view');x=max(b['x']+120,v['x']+100);y=max(b['y']+yoff,v['y']+110)
  pen('mousePressed',x,y,.3)
  for i in range(1,9):pen('mouseMoved',x+dx*i/8,y+(i%2)*3,.2+i*.08);time.sleep(.025)
  pen('mouseReleased',x+dx,y,0)
  return x,y,dx
 def rowselector(id):return '[data-supplement-id="'+id+'"]'
 def openDialog(page=1):
  js("window.dispatchEvent(new CustomEvent('paperead:tablet:add-supplement-page',{detail:{paperId:"+json.dumps(paperid)+",page:"+str(page)+"}}))")
  wait(lambda:js("!!document.querySelector('.tablet-supplement-dialog')"))
 def taptext(sel,phrase):
  b=js("(()=>{const n=[...document.querySelectorAll("+json.dumps(sel)+")].find(n=>n.textContent.includes("+json.dumps(phrase)+"));n?.scrollIntoView({block:'nearest'});const r=n?.getBoundingClientRect();return r?{x:r.left+r.width/2,y:r.top+r.height/2}:null})()");assert b,(sel,phrase)
  touch('touchStart',[(b['x'],b['y'])]);time.sleep(.04);touch('touchEnd',[]);time.sleep(.17)
 def add(page,position,template,count):
  if count==1:
   tap('[data-tablet-more]')
   wait(lambda:js("!!document.querySelector('.tablet-tool-popover[data-tablet-tool-screen=menu]')"))
   taptext('.tablet-tool-menu button','添加页面')
   wait(lambda:js("!!document.querySelector('.tablet-supplement-dialog')"))
  else:openDialog(page)
  taptext('.tablet-supplement-positions button',position);taptext('.tablet-supplement-templates button',template);tap('.tablet-supplement-add')
  wait(lambda:len(supp())==count);wait(lambda:js("!document.querySelector('.tablet-supplement-dialog')"));return supp()
 js("window.qaAvailability=null;window.addEventListener('paperead:tablet:tool-availability',e=>{if(e.detail.paperId==="+json.dumps(paperid)+")window.qaAvailability=e.detail.available});window.dispatchEvent(new CustomEvent('paperead:tablet:query-tools'))")
 wait(lambda:js('window.qaAvailability===true'))
 selectTool('pen');writeLine('.pdf-page-frame',100);wait(lambda:len(rows())==1)
 original=rows()[0]
 assert js("document.querySelectorAll('.pdf-page[data-page]').length") ==3
 first=add(1,'当前原页后','横线',1)[0];sid=first['id'];assert first['anchorPage']==1 and first['position']=='after' and first['template']=='ruled'
 selector=rowselector(sid);canvas=selector+' .tablet-supplement-canvas';wait(lambda:js('!!document.querySelector('+json.dumps(canvas)+')'))
 assert js("document.querySelectorAll('.pdf-page[data-page]').length")==3
 assert js("document.querySelectorAll('.tablet-supplement-template line').length")>20
 x,y,dx=writeLine(canvas)
 wait(lambda:len(supp()[0]['strokes'])==1)
 assert supp()[0]['strokes'][0]['ink']['profile']=='fountain' and len(rows())==1 and rows()[0]==original
 snap('ruled-pen.png')
 # Finger scroll and pinch on the attached sheet retain selected pen and ink.
 time.sleep(.35);top=js("document.querySelector('.pdf-view').scrollTop");touch('touchStart',[(x+10,y+80)]);touch('touchMove',[(x+10,y+10)]);touch('touchEnd',[]);time.sleep(.3)
 assert js("document.querySelector('.pdf-view').scrollTop")>=top+25 and len(supp()[0]['strokes'])==1
 width=boxes(canvas)['w'];touch('touchStart',[(x-40,y),(x+40,y)]);touch('touchMove',[(x-70,y),(x+70,y)]);touch('touchEnd',[]);wait(lambda:boxes(canvas)['w']>width*1.01)
 assert len(supp()[0]['strokes'])==1
 # Eraser splits actual stored pressure stroke rather than affecting original.
 js("document.querySelector("+json.dumps(selector)+").scrollIntoView({block:'start'})");time.sleep(.35);selectTool('eraser')
 b=boxes(canvas);stroke=supp()[0]['strokes'][0];a=stroke['points'][len(stroke['points'])//2];ex=b['x']+a[0]*b['w'];ey=b['y']+a[1]*b['h'];pen('mousePressed',ex,ey);pen('mouseReleased',ex,ey,0)
 wait(lambda:len(supp()[0]['strokes'])==2);assert rows()[0]==original
 snap('ruled-erased.png')
 # Insert the two other templates at their independent positions.
 second=next(p for p in add(2,'当前原页前','空白',2) if p['id']!=sid);third=next(p for p in add(1,'文档末尾','方格',3) if p['id'] not in [sid,second['id']])
 assert second['position']=='before' and second['anchorPage']==2 and third['position']=='end' and third['anchorPage']==3
 order=js("[...document.querySelector('.pdf-pages').children].map(n=>n.dataset.supplementId||n.querySelector('[data-page]')?.dataset.page)");assert order==['1',sid,second['id'],'2','3',third['id']],order
 endsel=rowselector(third['id']);assert js('document.querySelector('+json.dumps(endsel)+').querySelectorAll(".tablet-supplement-template line").length')>45
 # Native picker test via CDP: image is local Blob, never uploaded.
 cdp('DOM.enable');rootid=cdp('DOM.getDocument')['root']['nodeId'];fileid=cdp('DOM.querySelector',{'nodeId':rootid,'selector':endsel+' input[type=file]'})['nodeId'];cdp('DOM.setFileInputFiles',{'nodeId':fileid,'files':[str(image)]})
 wait(lambda:any(p['id']==third['id'] and p['image'] and p['image']['size']>0 for p in supp()));wait(lambda:js('!!document.querySelector('+json.dumps(endsel+' img')+')'))
 snap('grid-image.png')
 # Open the real compact overview. Mixed original/supplement numbering remains
 # distinct and all six entries are in the same order as the document.
 tap('[data-tablet-more]');tap('[data-tablet-menu-tool=overview]')
 wait(lambda:js("document.querySelectorAll('[data-overview-supplement-id]').length===3"))
 assert js("document.querySelector('.tablet-thumb-jump').innerText.includes('原文 3 页 · 附页 3 张')")
 assert js("document.querySelector('.tablet-thumb[aria-current=page]').dataset.overviewSupplementId")==third['id']
 assert js("[...document.querySelectorAll('.tablet-thumb')].map(n=>n.dataset.overviewSupplementId||n.dataset.overviewPage)")==['1',sid,second['id'],'2','3',third['id']]
 assert js("document.querySelector('[data-overview-supplement-id=\""+sid+"\"]').querySelectorAll('.tablet-thumb-supplement-ink path').length")>0
 wait(lambda:js("document.querySelector('[data-overview-supplement-id=\""+third['id']+"\"] img')?.naturalWidth>0"))
 snap('overview-mixed.png')
 size(787,1120);time.sleep(.5);snap('overview-mixed-portrait.png');size(1024,768);time.sleep(.5)
 js("document.querySelector('.tablet-thumb-viewport').scrollTop=0");time.sleep(.3)
 tap('[data-overview-supplement-id="'+sid+'"]')
 wait(lambda:js("!document.querySelector('.tablet-tool-popover')"))
 wait(lambda:0<=boxes(selector)['y']<200)
 snap('overview-jump-supplement.png')
 tap('[data-tablet-more]');tap('[data-tablet-menu-tool=overview]')
 wait(lambda:js("!!document.querySelector('[data-overview-page=\"2\"]')"))
 tap('[data-overview-page="2"]');wait(lambda:js("!document.querySelector('.tablet-tool-popover')"))
 wait(lambda:0<=boxes('.pdf-page[data-page="2"]')['y']<200)
 snap('overview-jump-original.png')

 # Jump to a specific attached page from its compact addition dialog.
 openDialog(1);taptext('.tablet-supplement-existing button','原文1页后');wait(lambda:js("!document.querySelector('.tablet-supplement-dialog')"));assert boxes(selector)['y']<200
 cdp('Page.reload');wait(lambda:js('document.querySelectorAll("[data-supplement-id]").length===3'),60)
 assert len(rows())==1 and rows()[0]==original
 persisted=supp();assert {p['id'] for p in persisted}=={sid,second['id'],third['id']} and next(p for p in persisted if p['id']==sid)['strokes']
 # Delete only the explicitly selected blank page; no accidental removal.
 target=rowselector(second['id']);js('document.querySelector('+json.dumps(target)+').scrollIntoView({block:"start"})');time.sleep(.5);tap(target+' [aria-label="删除此附页"]');wait(lambda:js('!!document.querySelector('+json.dumps(target+' .tablet-supplement-message')+')'));taptext(target+' .tablet-supplement-message button','删除附页');wait(lambda:len(supp())==2)
 assert {p['id'] for p in supp()}=={sid,third['id']} and len(rows())==1 and rows()[0]==original
 # Phone layout does not display tablet supplements; no original page changes.
 size(390,844);wait(lambda:js('document.querySelectorAll("[data-supplement-id]").length===0 && document.querySelectorAll(".pdf-page[data-page]").length===3'),60)
 size(1024,768);wait(lambda:js('document.querySelectorAll("[data-supplement-id]").length===2'));assert len(supp())==2
 snap('restored-supplements.png')
 print('PASS original PDF unchanged, three templates and placements, stable UUID, pen/finger/pinch, erase, image, mixed overview original/supplement navigation, reload/jump/delete, phone excluded',flush=True)
 (run/'results.json').write_text(json.dumps({'passed':True,'original_annotations_preserved':1,'original_pdf_pages':3,'remaining_supplements':2,'stable_ids':[sid,third['id']],'checks':['three local templates/placements','pen pressure persisted','finger pan and pinch','pixel erase on supplement only','local image Blob','reload and specific jump','delete selected page only','phone does not render supplements']},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close();conf.unlink(missing_ok=True)
