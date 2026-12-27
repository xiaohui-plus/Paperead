
import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket,fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'mobile-dock-overlay-test';run.mkdir(parents=True,exist_ok=True)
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
online=False
mock_model=False
requests=[]
ai_requests=[]
def block(i):
 return dict(id='b'+str(i),order=i,page=i,kind='para',level=0,section='',text='Synthetic study passage '+str(i),translated='Synthetic translation '+str(i),image_path=None,table_html='',caption='',translatable=True,bbox=[0,0,1,1])
class Handler(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(root/'web'/'dist'),**kwargs)
 def log_message(self,*args):pass
 def send_json(self,obj,status=200):
  body=json.dumps(obj).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers()
  if self.command!='HEAD':self.wfile.write(body)
 def api(self):
  global online
  path=self.path.split('?')[0];requests.append((self.command,path))
  if not online:return self.send_json({},503)
  if path=='/api/settings/models' and mock_model:
   return self.send_json({'settings':{'version':2,'models':[{'id':'fixture-reader','kind':'answer','label':'Fixture AI','baseUrl':'http://127.0.0.1:9999/v1','model':'fixture-reader','apiKey':'stored:model:fixture-reader','keyConfigured':True,'keySource':'file','provider':'custom'}],'active':{'answer':'fixture-reader','vision':''}}})
  if path=='/api/reading/prompt/stream':
   body=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))))
   ai_requests.append(body)
   assert self.headers.get('X-Paperead-Local-Action')=='reading-prompt'
   assert body['config']['api_key']=='stored:model:fixture-reader'
   prompt=body['messages'][0]['content']
   user=body['messages'][-1]['content']
   if 'JSON 导读' in user:
    answer=json.dumps({'summary':'Fixture local guide is complete','oneliner':'Fixture summary','overview':{'problem':'Fixture problem'},'domains':['Test']},ensure_ascii=False)
   elif '待翻译段落' in user:answer='合成译文：本机重排翻译已完成。'
   elif 'quote_en' in prompt:answer='[]'
   else:answer='Fixture local AI answer is complete.'
   data=('data: '+json.dumps({'type':'delta','text':answer},ensure_ascii=False)+'\n\n'+'data: {"type":"done"}\n\n').encode()
   self.send_response(200);self.send_header('Content-Type','text/event-stream');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data);return
  if path=='/api/translate/text':
   body=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))));ai_requests.append(body)
   if len(ai_requests)==1:return self.send_json({'detail':'Fixture temporary translation error'},503)
   return self.send_json({'ok':True,'translation':('合成划词译文：正常。 这段测试使用本地模拟结果，验证翻译工具在手机阅读时能够独立滚动，不遮挡整页正文。\n')*20,'target_lang':'zh-Hans','target_name':'简体中文'})
  if path.endswith('/reading-available'):return self.send_json({'available':path.startswith('/api/papers/testpaper/')})

  if path=='/api/papers':
   return self.send_json({'papers':[dict(id='testpaper',title='Research reading fixture',authors='Test Author',filename='test.pdf',pages=3,size=pdf.stat().st_size,created_at=100,status='ready',error='',translated=3,blocks=3,thumb_url=None,file_url='/api/papers/testpaper/file')]})
  if path=='/api/folders':return self.send_json({'folders':[dict(id='testfolder',name='Computer folder',created_at=100,paper_count=0)]})
  if path.endswith('/blocks'):return self.send_json(dict(paper_id='testpaper',title='Research reading fixture',authors='Test Author',affiliation='',page_count=3,page_sizes=[[595,842]]*3,columns=1,glossary={},translation_lang='zh-Hans',blocks=[block(i) for i in range(1,4)]))
  if path.endswith('/annotations'):return self.send_json({'annotations':[]})
  if path.endswith('/highlights'):return self.send_json({'highlights':[],'pages':{}})
  if path.endswith('/translated-pdf') or path.endswith('/file'):
   body=pdf.read_bytes();self.send_response(200);self.send_header('Content-Type','application/pdf');self.send_header('Content-Length',str(len(body)));self.end_headers()
   if self.command!='HEAD':self.wfile.write(body)
   return
  if path=='/api/health':return self.send_json({'ok':True})
  if path=='/api/toolchain/bootstrap':return self.send_json({'ready':True,'firstRun':False,'items':[],'error':'','updatedAt':0})
  if path=='/api/research/projects':return self.send_json({'items':[]})
  return self.send_json({},404)
 def do_GET(self):
  if self.path.startswith('/api/'):return self.api()
  return super().do_GET()
 def do_HEAD(self):
  if self.path.startswith('/api/'):return self.api()
  return super().do_HEAD()
 def do_POST(self):return self.api()
 def do_PUT(self):return self.api()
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
 size(390,844);cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('[data-library-file-import]')"),60)
 upload()
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"),90)
 paperid=js("new URL(location.href).searchParams.get('p')")
 online=True;mock_model=True;cdp('Page.navigate',{'url':url+'&p='+paperid})
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"),60)
 def bounds(sel):
  return js("(()=>{const e=document.querySelector("+json.dumps(sel)+");if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,display:getComputedStyle(e).display}})()")
 def visible():
  return js("!!document.querySelector('.mobile-dock:not([data-immersive=true]):not([data-assistant-hidden=true])')")
 def show():
  if not visible():click('.reader-dock-reveal')
  wait(visible)
 def assistant():
  show();click('.mobile-dock [data-reader-dock-key=chat]');wait(lambda:js("!!document.querySelector('.mobile-sheet[data-reader-assistant=true]:not([data-sheet-hidden=true])')"));time.sleep(.4)
 show()
 w1=bounds('.workspace');d1=bounds('.mobile-dock')
 assert w1['bottom']>=843 and d1['y']<w1['bottom']-40 and d1['bottom']<=844 and d1['display']=='flex',(w1,d1)
 snap('phone-dock-over-paper.png')
 wait(lambda:js("!!document.querySelector('.reader-dock-reveal')"),15)
 w2=bounds('.workspace');assert abs(w2['bottom']-w1['bottom'])<1 and abs(w2['h']-w1['h'])<1,(w1,w2)
 snap('phone-dock-hidden.png')
 assistant()
 sh=bounds('.mobile-sheet');assert sh['y']<=2 and sh['bottom']>=843 and bounds('.mobile-dock')['display']=='none',sh
 assert js("!document.querySelector('.composer-web-toggle') && !document.querySelector('.composer-box .model-select')")
 click('.composer-more')
 wait(lambda:js("document.querySelector('.mobile-chat-slot .model-menu')?.innerText.includes('Fixture AI')"),20)
 snap('phone-assistant-more-menu.png')
 click('.composer-more')
 size(320,740);time.sleep(.25)
 narrow=bounds('.composer-box textarea');plus=bounds('.composer-more');mic=bounds('.composer-tool[aria-label="语音输入"]');arrow=bounds('.composer-box .send')
 assert plus['right']<=narrow['x'] and narrow['right']<=mic['x'] and mic['right']<=arrow['x'] and narrow['w']>=145 and arrow['right']<=320,(plus,narrow,mic,arrow)
 size(390,844);time.sleep(.25)
 box=bounds('.composer-box');ta=bounds('.composer-box textarea');send=bounds('.composer-box .send')
 assert box['h']<=54 and abs(ta['y']+ta['h']/2-send['y']-send['h']/2)<8 and ta['w']>90 and send['right']<390,(box,ta,send)
 snap('phone-assistant-full-height.png')
 js("document.querySelector('.composer-box textarea').focus()")
 cdp('Input.insertText',{'text':'A longer synthetic question about the fixture, intentionally wraps for typing comfort and the composer should grow without losing any controls. The input supports multiple lines.'})
 time.sleep(.4)
 grown=bounds('.composer-box');assert grown['h']>box['h'] and grown['h']<125,(box,grown)
 snap('phone-assistant-multiline.png')
 size(390,430);time.sleep(.5)
 sh=bounds('.mobile-sheet');box=bounds('.composer-box');send=bounds('.composer-box .send')
 assert sh['y']<=2 and sh['bottom']<=431 and box['bottom']<=431 and send['bottom']<=430 and send['right']<=390,(sh,box,send)
 snap('phone-assistant-keyboard.png')
 click('.mobile-assistant-tabs [data-reader-assistant-key=guide]')
 wait(lambda:js("document.querySelector('.mobile-sheet')?.dataset.panel==='guide'"))
 assert bounds('.mobile-dock')['display']=='none'
 click('.mobile-assistant-tabs [data-reader-assistant-key=chat]')
 wait(lambda:js("document.querySelector('.composer-box textarea')?.value.includes('A longer synthetic')"))
 # Intercept only the official web request; all external traffic is blocked above.
 js("""(()=>{localStorage.setItem('paperead.reader.web-search.v1','0');window.fixtureSearch=[];const orig=window.fetch;window.fetch=(input,opts)=>{if(String(input).includes('/api/paperead/discover-v1/web/search')){const body=JSON.parse(opts.body);window.fixtureSearch.push(body);return Promise.resolve(new Response(JSON.stringify({query:body.q,results:[{title:'Fixture web evidence',url:'https://example.com/fixture',snippet:'Synthetic evidence only',source:'fixture'}],provider:'fixture',coverage:'web',error:null}),{status:200,headers:{'Content-Type':'application/json'}}))}return orig(input,opts)};return true})()""")
 click('.composer-box .send')
 wait(lambda:js("window.fixtureSearch.length===1"),30)
 assert js("window.fixtureSearch[0].q.startsWith('A longer synthetic question') && Object.keys(window.fixtureSearch[0]).sort().join(',')==='limit,q'")
 wait(lambda:js("document.body.textContent.includes('Fixture local AI answer is complete.')"),40)
 click('.mobile-sheet-close');size(390,844);show();time.sleep(.3)
 assert bounds('.workspace')['bottom']>=843
 size(1024,768);time.sleep(.3);show()
 wait(lambda:js("!!document.querySelector('.tablet-reading-mode[data-collapsed=true]')"))
 mode=bounds('.tablet-reading-mode');bar=bounds('.mobile-reader-topbar');paper=bounds('.workspace')
 assert mode['w']<=110 and mode['h']<=44 and mode['y']>=bar['bottom'] and abs(paper['y']-bar['bottom'])<2 and bar['h']<65,(mode,bar,paper)
 assert not js("!!document.querySelector('.mobile-reader-mode-row')")
 snap('tablet-reading-mode-collapsed.png')
 click('.tablet-reading-mode-handle')
 wait(lambda:js("!!document.querySelector('.tablet-reading-mode[data-collapsed=false] .mobile-reader-modes')"))
 expanded=bounds('.tablet-reading-mode')
 assert expanded['h']<=45 and expanded['w']<440,expanded
 snap('tablet-reading-mode-expanded.png')
 # Drag directly from an expanded mode button, not the handle. Each touch
 # movement must follow the contact, without selecting PDF or folding.
 grip=js("""(()=>{const e=[...document.querySelectorAll('.tablet-reading-mode .mobile-reader-modes button')].find(e=>e.textContent.includes('PDF'));const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()""")
 start=bounds('.tablet-reading-mode')
 # Chromium coalesces touchmove at vsync. Measure after actual pointer delivery,
 # not immediately after CDP acknowledges a queued hardware input.
 js("""(()=>{window.fixtureModeSamples=[];const base=BASE,grip=GRIP;window.fixtureModeListener=e=>{const el=document.querySelector('.tablet-reading-mode');if(el?.dataset.dragging!=='true')return;const r=el.getBoundingClientRect();window.fixtureModeSamples.push(Math.max(Math.abs(r.x-base.x-(e.clientX-grip.x)),Math.abs(r.y-base.y-(e.clientY-grip.y))))};document.addEventListener('pointermove',window.fixtureModeListener);return true})()""".replace('BASE',json.dumps(start)).replace('GRIP',json.dumps(grip)))
 cdp('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[grip]})
 for step in range(1,9):
  dx=step*26;dy=step*14
  cdp('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':grip['x']+dx,'y':grip['y']+dy}]})
  time.sleep(.025)
  assert js("document.querySelector('.tablet-reading-mode').dataset.dragging==='true'")
 cdp('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
 time.sleep(.15)
 settled=bounds('.tablet-reading-mode');errors_px=js("document.removeEventListener('pointermove',window.fixtureModeListener);window.fixtureModeSamples")
 assert len(errors_px)>=6 and max(errors_px)<2.5 and abs(settled['x']-start['x']-208)<3 and abs(settled['y']-start['y']-112)<3,(errors_px,start,settled)
 assert js("document.querySelector('.tablet-reading-mode').dataset.collapsed==='false' && document.querySelector('.tablet-reading-mode .mobile-reader-modes button[aria-pressed=true]').innerText==='原文'")
 snap('tablet-reading-mode-expanded-dragged.png')
 # First mouse movement can jump outside the component entirely. The original
 # button capture must still keep the expanded bar attached to the pointer.
 cdp('Emulation.setTouchEmulationEnabled',{'enabled':False})
 source=js("""(()=>{const r=document.querySelector('.tablet-reading-mode .mobile-reader-modes button[aria-pressed=true]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()""")
 start_mouse=bounds('.tablet-reading-mode')
 cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','buttons':1,'clickCount':1,**source})
 dest={'x':source['x']+140,'y':source['y']+95}
 cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','button':'left','buttons':1,**dest})
 time.sleep(.04);live_mouse=bounds('.tablet-reading-mode')
 assert abs(live_mouse['x']-start_mouse['x']-140)<2.5 and abs(live_mouse['y']-start_mouse['y']-95)<2.5,(start_mouse,live_mouse)
 cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','buttons':0,'clickCount':1,**dest})
 time.sleep(.15)
 assert js("document.querySelector('.tablet-reading-mode').dataset.collapsed==='false' && document.querySelector('.tablet-reading-mode .mobile-reader-modes button[aria-pressed=true]').innerText==='原文'")
 cdp('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':5})
 # The next genuine tap should still select immediately (no sticky click guard).
 target=js("""(()=>{const e=[...document.querySelectorAll('.tablet-reading-mode .mobile-reader-modes button')].find(e=>e.textContent.includes('重排翻译'));const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()""")
 cdp('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[target]})
 cdp('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
 wait(lambda:js("!!document.querySelector('.main-scroll') && document.querySelector('.tablet-reading-mode-handle')?.innerText.includes('重排翻译')"),40)
 assert js("document.querySelector('.tablet-reading-mode').dataset.collapsed==='true'")
 click('.tablet-reading-mode-handle')
 wait(lambda:js("!!document.querySelector('.tablet-reading-mode-content select[aria-label=重排显示方式]')"))
 clicktext('.mobile-reader-modes button','原文')
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && document.querySelector('.tablet-reading-mode-handle')?.innerText.includes('原文')"),40)
 original=bounds('.tablet-reading-mode-handle');cx=original['x']+original['w']/2;cy=original['y']+original['h']/2
 cdp('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':cx,'y':cy}]})
 for step in range(1,7):
  cdp('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':cx+step*48,'y':cy+step*30}]});time.sleep(.04)
 cdp('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
 time.sleep(.5);moved=bounds('.tablet-reading-mode')
 assert moved['x']>mode['x']+220 and moved['y']>mode['y']+100 and js("document.querySelector('.tablet-reading-mode').dataset.collapsed==='true'"),(mode,moved)
 assert js("JSON.parse(localStorage.getItem('paperead.tabletReadingMode.v1')).x>0.1")
 snap('tablet-reading-mode-dragged.png')
 size(820,1180);time.sleep(.5);rotated=bounds('.tablet-reading-mode')
 assert rotated['x']>140 and rotated['right']<=820 and rotated['bottom']<=1180,rotated
 size(1024,768);time.sleep(.5);restored=bounds('.tablet-reading-mode')
 assert abs(restored['x']-moved['x'])<4 and abs(restored['y']-moved['y'])<4,(moved,restored)
 def drag_mode_to(tx,ty,selector='.tablet-reading-mode-handle'):
  r=bounds(selector);x=r['x']+r['w']/2;y=r['y']+r['h']/2
  cdp('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
  for n in range(1,9):
   cdp('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x+(tx-x)*n/8,'y':y+(ty-y)*n/8}]});time.sleep(.035)
  cdp('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]});time.sleep(.5)
 drag_mode_to(14,340)
 assert js("document.querySelector('.tablet-reading-mode').dataset.dock==='left' && document.querySelector('.tablet-reading-mode').getAttribute('aria-orientation')==='vertical'")
 click('.tablet-reading-mode-handle')
 vertical=bounds('.tablet-reading-mode')
 assert vertical['w']<=112 and vertical['h']>=132 and js("getComputedStyle(document.querySelector('.tablet-reading-mode .mobile-reader-modes')).flexDirection==='column'"),vertical
 snap('tablet-reading-mode-vertical-left.png')
 clicktext('.mobile-reader-modes button','重排翻译')
 wait(lambda:js("document.querySelector('.tablet-reading-mode').dataset.collapsed==='true' && document.querySelector('.tablet-reading-mode-handle').innerText.includes('重排翻译')"))
 click('.tablet-reading-mode-handle')
 assert js("!!document.querySelector('.tablet-reading-mode-content select[aria-label=重排显示方式]')")
 snap('tablet-reading-mode-vertical-reflow.png')
 clicktext('.mobile-reader-modes button','原文')
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && document.querySelector('.tablet-reading-mode').dataset.collapsed==='true'"))
 drag_mode_to(1009,360)
 assert js("document.querySelector('.tablet-reading-mode').dataset.dock==='right'")
 click('.tablet-reading-mode-handle');time.sleep(.4)
 right=bounds('.tablet-reading-mode');pen=bounds('.tablet-pen-tray')
 assert right['w']<=112 and right['h']>=132 and (right['right']<=pen['x'] or right['x']>=pen['right'] or right['bottom']<=pen['y'] or right['y']>=pen['bottom']),(right,pen)
 snap('tablet-reading-mode-vertical-right.png')
 size(820,1180);time.sleep(.5);rotated=bounds('.tablet-reading-mode')
 assert js("document.querySelector('.tablet-reading-mode').dataset.dock==='right' && document.querySelector('.tablet-reading-mode').getAttribute('aria-orientation')==='vertical'") and rotated['right']<=820 and rotated['bottom']<=1180,rotated
 size(1024,768);time.sleep(.5)
 drag_mode_to(500,60,'.tablet-reading-mode .mobile-reader-modes button[aria-pressed=true]')
 assert js("document.querySelector('.tablet-reading-mode').dataset.dock==='top' && document.querySelector('.tablet-reading-mode').getAttribute('aria-orientation')==='horizontal'")
 horizontal=bounds('.tablet-reading-mode')
 assert horizontal['w']>180 and horizontal['h']<=46,horizontal
 snap('tablet-reading-mode-snap-top.png')
 click('.tablet-reading-mode-handle')
 assistant();sh=bounds('.mobile-sheet');assert sh['x']>450 and sh['w']<500 and sh['bottom']<=768
 assert bounds('.tablet-reading-mode')['w']==0
 snap('tablet-assistant.png')
 click('.mobile-sheet-close');size(844,390);time.sleep(.4);show();assistant()
 assert not js("!!document.querySelector('.tablet-reading-mode')") and js("!!document.querySelector('.mobile-reader-mode-row')")
 sh=bounds('.mobile-sheet');assert sh['x']<=1 and sh['y']<=2 and sh['right']>=843 and sh['bottom']<=391,sh
 snap('phone-landscape-assistant.png')
 print('PASS actual mobile overlay/no reserved row, full-height keyboard-safe assistant, one-row auto-grow draft, plus menu, automatic web evidence, floating tablet reading modes, side rails, pen clearance, touch/mouse drag from expanded buttons (max position error <2.5px), rotate, tabs, tablet and landscape; initial bounds',w1,d1,'composer',ta,send)
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close()
 conf.unlink(missing_ok=True)