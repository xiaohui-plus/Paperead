
import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket,fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'tablet-ink-edit-test';run.mkdir(parents=True,exist_ok=True)
pdf=run/'tablet-synthetic.pdf'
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

tag=uuid.uuid4().hex[:8]
html=root/'web'/('.tmp-mobile-reader-'+tag+'.html')
tsx=root/'web'/('.tmp-mobile-reader-'+tag+'.tsx')
html.write_text('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/'+tsx.name+'"></script></body></html>',encoding='utf-8')
pdfcopy=root/'web'/('.tmp-tablet-pen-'+tag+'.pdf')
pdfcopy.write_bytes(pdf.read_bytes())
tsx.write_text('import React,{useState} from \'react\';import {createRoot} from \'react-dom/client\';import {TopBar} from \'./src/components/TopBar\';import {PdfPages} from \'./src/components/PdfPages\';import {PdfPaneChrome} from \'./src/components/PdfPaneChrome\';import {MobileDock} from \'./src/components/MobileDock\';import {isMobileShell} from \'./src/lib/mobile\';import {penPrefs} from \'./src/lib/annotationPrefs\';import \'./src/styles.css\';import \'./src/reader-toolbar.css\';import \'./src/reader-control-dock.css\';import \'./src/mobile-edition.css\';\nconst mobile=isMobileShell();if(mobile)document.documentElement.classList.add(\'mobile-shell\');\nconst paper:any={paper_id:\'demo\',title:\'Synthetic tablet stationery\',authors:\'A\',affiliation:\'\',page_count:3,columns:1,blocks:[],page_sizes:[[595,842],[595,842],[595,842]],glossary:{}};\nwindow.saved=[];window.updated=[];window.removed=[];window.prefs=penPrefs;\nfunction App(){const [tool,setTool]=useState(null),[z,setZ]=useState(1),[annotations,setAnnotations]=useState([]);window.currentTool=tool;\nconst actions={create:async payload=>{window.saved.push(payload);const row={...payload,id:\'ink\'+window.saved.length,note:\'\',created_at:0,updated_at:0};setAnnotations(prev=>[...prev,row]);return row},update:async(id,patch)=>{window.updated.push({id,patch});setAnnotations(prev=>prev.map(x=>x.id===id?{...x,...patch}:x))},remove:async(id)=>{window.removed.push(id);setAnnotations(prev=>prev.filter(x=>x.id!==id))}};\nreturn <div className={\'app\'+(mobile?\' mobile-reader-app\':\' has-floating-paper-chrome\')}>\n<TopBar paper={paper} isDemo={false} mode="en" onMode={()=>{}} scale={1} onScale={()=>{}} translated={0} total={0} showTranslationCount={false} configured onOpenSettings={()=>{}} onBack={()=>{}} page={1} onJumpPage={()=>{}} canShowPdf pdfMode pdfHref="/PDFNAME" pdfExpanded={false} onTogglePdfExpand={()=>{}} pdfReview={false} onTogglePdfReview={()=>{}} autoHighlights={false} onToggleAutoHighlights={()=>{}} autoTranslate={false} onToggleAutoTranslate={()=>{}} onDualViewMode={()=>{}} onEnterReflow={()=>{}} pdfTool={tool} onPickPdfTool={next=>setTool(prev=>prev===next?null:next)} onClearPdfTool={()=>setTool(null)}/>\n<div className="workspace is-panel-collapsed"><PdfPaneChrome side="source" page={1} pageCount={3} zoom={z} onZoom={setZ}><PdfPages active paperId="demo" pageCount={3} pageSizes={paper.page_sizes} initialPage={1} width={700} zoom={z} tool={tool} onToolChange={setTool} onPageChange={()=>{}} pdfUrl="/PDFNAME" compact={mobile} annotations={annotations} annotationActions={actions}/></PdfPaneChrome></div>\n{mobile&&<MobileDock paperId="demo" paper={paper} outline={[]} points={[]} activeId="" annotations={[]} highlights={[]} onJump={()=>{}} onUpdateAnnotation={async()=>{}} onDeleteAnnotation={async()=>{}} onOpenSettings={()=>{}}/>}</div>}\ncreateRoot(document.getElementById(\'root\')!).render(<App/>)\n'.replace('PDFNAME',pdfcopy.name),encoding='utf-8')
with socket.socket() as so:so.bind(('127.0.0.1',0));port=so.getsockname()[1]
vitelog=(run/'vite.log').open('wb')
vite=subprocess.Popen(['node',str(root/'web/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',str(port),'--strictPort'],cwd=root/'web',stdout=vitelog,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
wait(lambda:urllib.request.urlopen(f'http://127.0.0.1:{port}/'+html.name,timeout=2).status==200,30)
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
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[type=file][accept="application/pdf"]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(pdf)]})
 def touch(typ,points):
  cdp('Input.dispatchTouchEvent',{'type':typ,'touchPoints':[dict(x=x,y=y,id=i) for i,(x,y) in enumerate(points)]})
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*','http://127.0.0.1:*/api/*']})

 def box(sel):
  return js("(()=>{const e=document.querySelector("+json.dumps(sel)+");if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}})()")
 def tap(sel):
  b=box(sel);assert b and b['w']>0 and b['h']>0,(sel,b)
  x,y=b['x']+b['w']/2,b['y']+b['h']/2
  touch('touchStart',[(x,y)]);time.sleep(.06);touch('touchEnd',[]);time.sleep(.15)
 def drag_to(x,y):
  b=box('.tablet-pen-handle');sx=b['x']+b['w']/2;sy=b['y']+b['h']/2
  touch('touchStart',[(sx,sy)])
  for i in range(1,9):touch('touchMove',[(sx+(x-sx)*i/8,sy+(y-sy)*i/8)]);time.sleep(.02)
  touch('touchEnd',[]);time.sleep(.38)
 def dock():return js("document.querySelector('.tablet-pen-tray')?.dataset.dock")
 def valid():
  tr=box('.tablet-pen-tray');workspace=box('.workspace');top=box('.mobile-reader-topbar');nav=box('.mobile-dock')
  assert tr['x']>=workspace['x'] and tr['right']<=workspace['right']+1 and tr['y']>=max(workspace['y'],top['bottom']) and tr['bottom']<=min(workspace['bottom'],nav['y'])+1,(tr,workspace,top,nav)
  assert min(tr['w'],tr['h'])<=47 and max(tr['w'],tr['h'])<=301,tr
  return tr
 url=f'http://127.0.0.1:{port}/{html.name}?edition=mobile'
 cdp('Emulation.setUserAgentOverride',{'userAgent':'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/537.36 Safari/537.36'})
 size(1024,768);cdp('Page.navigate',{'url':url})
 wait(lambda:js("document.querySelector('.tablet-pen-layer')?.dataset.active==='true' && !!document.querySelector('.pdf-page-frame')"),60)
 tap('.tablet-pen-button[data-tool=pen]');wait(lambda:js("window.currentTool==='pen'"))
 frame=box('.pdf-page-frame');space=box('.workspace');sx=max(frame['x']+65,space['x']+80);sy=max(frame['y']+165,space['y']+110)
 js("window.qaPointers=[];document.querySelector('.pdf-view').addEventListener('pointerdown',e=>window.qaPointers.push({type:e.pointerType,pressure:e.pressure}),true)")
 def pen(typ,x,y,pressure,down=True):
  spec={'type':typ,'x':x,'y':y,'pointerType':'pen','force':pressure,'button':'left' if typ!='mouseMoved' else 'none','buttons':1 if down else 0,'clickCount':1 if typ!='mouseMoved' else 0}
  cdp('Input.dispatchMouseEvent',spec)
 # Use actual browser pen events through CDP with varying pressure.
 pen('mousePressed',sx,sy,.15)
 for i in range(1,15):pen('mouseMoved',sx+i*8,sy+__import__('math').sin(i*.35)*12,.15+i*.05);time.sleep(.009)
 time.sleep(.2)
 assert js("!!document.querySelector('.pdf-draw-layer[data-pdf-live-ink=pen] path[d]')"),js('window.qaPointers')
 snap('pen-live-pressure.png')
 pen('mouseReleased',sx+15*8,sy+__import__('math').sin(15*.35)*12,0,False)
 wait(lambda:js('window.saved.length===1'))
 row=js('window.saved[0]');ink=row['strokes'][0]['ink'];assert ink['mode']=='pressure' and len(ink['pressure'])==len(row['strokes'][0]['points']) and max(ink['pressure'])-min(ink['pressure'])>.4,(ink,js('window.qaPointers'))
 wait(lambda:js("!!document.querySelector('.pdf-ink-layer path[d]')"))
 snap('pen-saved-pressure.png')
 # Stylus-only switch rejects touch strokes without changing existing ink.
 tap('.tablet-pen-button[data-tool=pen]');wait(lambda:js("!!document.querySelector('.tablet-pen-settings')"))
 tap('.tablet-pen-settings [aria-label="仅手写笔落墨"]');assert js("window.prefs('pen').stylusOnly")
 snap('pen-new-settings.png');tap('.tablet-pen-settings-close');time.sleep(.75)
 touch('touchStart',[(sx,sy+45)]);touch('touchMove',[(sx+80,sy+45)]);touch('touchEnd',[]);time.sleep(.4)
 assert js('window.saved.length')==1
 top=js("document.querySelector('.pdf-view').scrollTop")
 touch('touchStart',[(sx+10,sy+80)]);touch('touchMove',[(sx+10,sy+10)]);touch('touchEnd',[]);time.sleep(.3)
 assert js("document.querySelector('.pdf-view').scrollTop")>=top+25
 assert js('window.saved.length')==1
 js("document.querySelector('.pdf-view').scrollTop="+str(top));time.sleep(.3)
 # Sparse second stroke verifies continuous erasing, not hit-only samples.
 pen('mousePressed',sx,sy+90,.25);pen('mouseReleased',sx+150,sy+90,.8,False)
 wait(lambda:js('window.saved.length===2'))
 js("document.querySelector('.tablet-pen-button[data-tool=eraser]').scrollIntoView({block:'nearest',inline:'nearest'})");time.sleep(.2);click('.tablet-pen-button[data-tool=eraser]');wait(lambda:js("window.currentTool==='eraser'"))
 pen('mousePressed',sx+75,sy+90,.5);pen('mouseReleased',sx+75,sy+90,0,False)
 wait(lambda:js('window.updated.length>0'))
 patch=js('window.updated.at(-1).patch');assert len(patch['strokes'])==2,patch
 assert all(x['ink']['mode']=='pressure' and len(x['ink']['pressure'])==len(x['points']) for x in patch['strokes']),patch
 snap('pen-continuous-eraser.png')
 # Circle two saved ink items, move as a group, then resize via the corner.
 js("document.querySelector('.tablet-pen-button[data-tool=lasso]').scrollIntoView({block:'nearest',inline:'nearest'})");time.sleep(.2);click('.tablet-pen-button[data-tool=lasso]');wait(lambda:js("window.currentTool==='lasso'"))
 def gesture(points,hold=0):
  pen('mousePressed',*points[0],.5)
  for x,y in points[1:]:pen('mouseMoved',x,y,.5);time.sleep(.02)
  if hold:time.sleep(hold)
  pen('mouseReleased',*points[-1],0,False)
 gesture([(sx-18,sy-30),(sx+174,sy-30),(sx+174,sy+110),(sx-18,sy+110),(sx-18,sy-30)])
 wait(lambda:js("document.querySelector('.pdf-ink-selection')?.dataset.inkSelectionCount==='2'"))
 snap('pen-lasso-selected.png')
 b=box('.pdf-ink-selection');cx=b['x']+b['w']/2;cy=b['y']+b['h']/2
 old=js('window.updated.length');gesture([(cx,cy),(cx+20,cy+20),(cx+45,cy+25)])
 wait(lambda:js('window.updated.length')==old+2)
 b2=box('.pdf-ink-selection');assert b2['x']>b['x']+30 and b2['y']>b['y']+15,(b,b2)
 old=js('window.updated.length');handle=box('.pdf-ink-selection-handle');hx=handle['x']+handle['w']/2;hy=handle['y']+handle['h']/2
 gesture([(hx,hy),(hx+18,hy+14),(hx+45,hy+32)])
 wait(lambda:js('window.updated.length')==old+2)
 b3=box('.pdf-ink-selection');assert b3['w']>b2['w']+20,(b2,b3)
 assert js("window.updated.slice(-2).every(a=>a.patch.strokes.every(s=>s.ink.pressure.length===s.points.length))")
 snap('pen-lasso-resized.png')
 # Enable opt-in shape snapping and hold a rough rectangle without releasing.
 js("document.querySelector('.tablet-pen-button[data-tool=pen]').scrollIntoView({block:'nearest',inline:'nearest'})");time.sleep(.2);click('.tablet-pen-button[data-tool=pen]');wait(lambda:js("window.currentTool==='pen'"));click('.tablet-pen-button[data-tool=pen]')
 wait(lambda:js("!!document.querySelector('.tablet-pen-settings')"))
 click('.tablet-pen-settings [aria-label="停笔吸附形状"]');assert js("window.prefs('pen').snapShape")
 click('.tablet-pen-settings-close')
 x,y=sx+220,sy+155
 shape=[(x,y),(x+35,y+1),(x+70,y),(x+72,y+30),(x+70,y+65),(x+35,y+64),(x,y+65),(x+1,y+30),(x,y)]
 pen('mousePressed',*shape[0],.5)
 for xx,yy in shape[1:]:pen('mouseMoved',xx,yy,.5);time.sleep(.025)
 wait(lambda:js("!!document.querySelector('[data-ink-snapped=true]')"),5)
 snap('pen-shape-snap.png')
 pen('mouseReleased',*shape[-1],0,False)
 wait(lambda:js('window.saved.length===3'))
 shapeRow=js('window.saved.at(-1)');assert len(shapeRow['strokes'][0]['points'])==5,shapeRow
 print('PASS lasso selection, move/scale persistence, preserved pressure, hold-to-fit rectangle',flush=True)
 print('PASS real tablet pen pressure input, live/saved smooth outline, stylus-only, continuous pixel erasing and matching pressure slices',json.dumps({'samples':len(ink['pressure']),'low':min(ink['pressure']),'high':max(ink['pressure']),'pointer':js('window.qaPointers')[0],'remaining':len(patch['strokes'])}),flush=True)

finally:
 browser.terminate();vite.terminate();vitelog.close();html.unlink(missing_ok=True);tsx.unlink(missing_ok=True);pdfcopy.unlink(missing_ok=True)
