
import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket,fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'mobile-edition-test';run.mkdir(parents=True,exist_ok=True)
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
   return self.send_json({'ok':True,'translation':'合成划词译文：正常。','target_lang':'zh-Hans','target_name':'简体中文'})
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
 def element_box(sel):
  return js("(()=>{const e=document.querySelector("+json.dumps(sel)+");if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}})()")
 def tablet_tap(sel):
  b=element_box(sel)
  assert b and b['w']>0 and b['h']>0,(sel,b)
  touch('touchStart',[(b['x']+b['w']/2,b['y']+b['h']/2)])
  time.sleep(.05)
  touch('touchEnd',[])
  time.sleep(.15)
 def tablet_drag(x,y,dock):
  b=element_box('.tablet-pen-handle')
  sx,sy=b['x']+b['w']/2,b['y']+b['h']/2
  touch('touchStart',[(sx,sy)])
  for i in range(1,10):
   touch('touchMove',[(sx+(x-sx)*i/9,sy+(y-sy)*i/9)])
   time.sleep(.02)
  touch('touchEnd',[])
  wait(lambda:js("document.querySelector('.tablet-pen-tray').dataset.dock") == dock)
  time.sleep(.36)
  assert not js("document.querySelector('.tablet-pen-tray').dataset.collapsed==='true'")
 def tablet_bounds():
  tr=element_box('.tablet-pen-tray')
  view=element_box('.workspace')
  header=element_box('.mobile-reader-topbar')
  nav=element_box('.mobile-dock')
  assert tr and min(tr['w'],tr['h'])<=47 and max(tr['w'],tr['h'])<=301,tr
  assert tr['x']>=view['x']-1 and tr['right']<=view['right']+1 and tr['y']>=max(header['bottom'],view['y'])-1 and tr['bottom']<=min(view['bottom'],nav['y'])+1,(tr,view,header,nav)
  return tr
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*']})
 url=f'http://127.0.0.1:{port}/?edition=mobile'
 size(390,844)
 cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('.mobile-library-nav') && !!document.querySelector('.library-notice')"),60)
 assert not js("document.body.innerText.includes('写综述报告')")
 assert js("document.querySelector('.mobile-library-nav').getBoundingClientRect().bottom <= innerHeight+1")
 snap('phone-empty.png')
 # Notes and library share the four navigation buttons, with no empty folder tab.
 clicktext('.mobile-library-nav nav button','笔记')
 wait(lambda:js("new URL(location.href).searchParams.get('view')==='notes' && !!document.querySelector('.mobile-library-nav')"))
 assert js("[...document.querySelectorAll('.mobile-library-nav nav button')].map(n=>n.innerText.trim()).join('|')")=='文献|笔记|检索|设置'
 assert not js("!!document.querySelector('.mobile-folder-trigger,.mobile-tablet-folders')")
 snap('phone-notes-nav.png')
 clicktext('.mobile-library-nav nav button','文献')
 wait(lambda:js("!!document.querySelector('.mobile-new-folder')"))
 print('PASS mobile notes bottom nav without folder entry')
 # All mobile settings categories use full-height drill-in pages, not a
 # scaled desktop panel, and model editor stays reachable with keyboard.
 clicktext('.mobile-library-nav nav button','设置')
 wait(lambda:js("!!document.querySelector('.settings-compact-index [data-category=models]')"))
 snap('phone-settings-index.png')
 for category in ('reading','scholar','sync','general','feedback','reward'):
  click('.settings-compact-index [data-category='+category+']')
  wait(lambda:js("!!document.querySelector('.settings-main[data-settings-tab="+category+"]')"))
  wait(lambda:js("(()=>{const r=document.querySelector('.settings-main').getBoundingClientRect();return r.left>=-1 && r.right<=391})()"))
  bounds=js("(()=>{const e=document.querySelector('.settings-main');const r=e.getBoundingClientRect();return {left:r.left,right:r.right,scroll:e.scrollWidth,width:e.clientWidth}})()")
  assert bounds['left']>=-1 and bounds['right']<=391 and bounds['scroll']<=bounds['width']+3,(category,bounds)
  if category in ('reading','sync','general'):snap('phone-settings-'+category+'.png')
  click('.settings-page [aria-label="返回设置首页"]')
  wait(lambda:js("!!document.querySelector('.settings-compact-index [data-category=models]')"))
 click('.settings-compact-index [data-category=models]')
 wait(lambda:js("!!document.querySelector('.settings-main[data-settings-tab=models]')"))
 clicktext('.settings-main button','自定义模型')
 wait(lambda:js("!!document.querySelector('.settings-main[data-model-editor=true] input[type=password]')"))
 js("document.querySelector('.settings-main input[type=password]').focus()")
 size(390,440);time.sleep(.35)
 js("document.querySelector('.settings-main input[type=password]').scrollIntoView({block:'center'})")
 wait(lambda:js("(()=>{const r=document.querySelector('.settings-main input[type=password]').getBoundingClientRect();return r.top>=0 && r.bottom<=visualViewport.height+2})()"))
 snap('phone-settings-model-keyboard.png')
 size(390,844);time.sleep(.35)
 click('.settings-page [aria-label="返回模型列表"]')
 wait(lambda:js("!!document.querySelector('.settings-main[data-model-editor=false]')"))
 click('.settings-page [aria-label="返回设置首页"]')
 wait(lambda:js("!!document.querySelector('.settings-compact-index')"))
 click('.settings-page [aria-label="返回主界面"]')
 wait(lambda:js("!document.querySelector('.settings-page[role=dialog]')"))

 click('.mobile-new-folder')
 wait(lambda:js("!!document.querySelector('.mobile-library-edit input')"))
 js("document.querySelector('.mobile-library-edit input').focus()")
 cdp('Input.insertText',{'text':'Course notes'})
 js("document.querySelector('.mobile-library-edit form').requestSubmit()")
 wait(lambda:js("!![...document.querySelectorAll('.mobile-folder-tile')].find(n=>n.innerText.includes('Course notes'))"))
 clicktext('.mobile-folder-tile','Course notes')
 wait(lambda:js("!!document.querySelector('.mobile-folder-preview-panel h2') && document.querySelector('.mobile-folder-preview-panel h2').innerText.includes('Course notes')"))
 upload()
 wait(lambda:js("!!document.querySelector('.mobile-reader-topbar') && !!document.querySelector('.pdf-page-frame canvas')"),90)
 paperid=js("new URL(location.href).searchParams.get('p')")
 assert paperid.startswith('localpdf-')
 assert js("document.querySelectorAll('.pdf-page-frame').length")>=3
 snap('phone-reader.png')
 # Compact PDF lens: mobile has no step buttons, tap percentage for a preset.
 assert not js("document.querySelector('.pdf-pane-zoom .pdf-zoom-step')")
 bounds=js("(()=>{const r=document.querySelector('.pdf-pane-zoom').getBoundingClientRect();return [r.width,r.height]})()")
 assert bounds[0]<60 and bounds[1]<34,bounds
 assert not js("document.querySelector('.pdf-pane-zoom .pdf-pane-page')")
 click('.pdf-pane-zoom .pdf-zoom-value')
 wait(lambda:js("document.querySelectorAll('.pdf-zoom-menu-mobile [role=menuitemradio]').length===7"))
 clicktext('.pdf-zoom-menu-mobile [role=menuitemradio]','125%')
 wait(lambda:js("document.querySelector('.pdf-zoom-value').innerText==='125%'"))
 click('.pdf-pane-zoom .pdf-zoom-value')
 clicktext('.pdf-zoom-menu-mobile [role=menuitemradio]','100%')
 wait(lambda:js("document.querySelector('.pdf-zoom-value').innerText==='100%'"))
 assert js("document.querySelector('.mobile-reader-topbar').getBoundingClientRect().height")<115
 assert not js("document.querySelector('.tablet-pen-tray')")
 print('reader bounds',js("[...document.querySelectorAll('.mobile-reader-heading,.mobile-reader-heading>button,.mobile-reader-mode-row,.tablet-pen-tray,.pdf-view')].map(n=>[n.className||n.getAttribute('aria-label'),n.getBoundingClientRect().x,n.getBoundingClientRect().right,n.getBoundingClientRect().height])"))
 assert js("document.querySelector('.mobile-reader-heading [aria-label=\"阅读设置和导出\"]').getBoundingClientRect().right <= innerWidth+1")
 assert js("document.querySelector('.pdf-view').getBoundingClientRect().height")>400
 assert js("document.documentElement.scrollWidth <= innerWidth+2")
 # Tablet retains handwriting; phone intentionally has no permanent pen tray.
 size(1024,768);time.sleep(.35)
 wait(lambda:js("document.querySelector('.tablet-pen-layer')?.dataset.active==='true'"))
 tablet_bounds()
 assert element_box('.mobile-reader-topbar')['h']<115
 view=element_box('.workspace')
 tablet_drag(view['x']+view['w']/2,view['y']+12,'top')
 tablet_bounds()
 tablet_drag(view['x']+12,view['y']+view['h']/2,'left')
 tablet_bounds()
 tablet_drag(view['x']+view['w']/2,view['bottom']-12,'bottom')
 tablet_bounds()
 tablet_drag(view['right']-12,view['y']+view['h']/2,'right')
 tablet_bounds()
 tablet_tap('.tablet-pen-handle')
 wait(lambda:js("document.querySelector('.tablet-pen-tray').dataset.collapsed==='true'"))
 time.sleep(.35)
 r=tablet_bounds()
 assert r['w']<=46.5 and r['h']<=46.5,r
 size(768,1024);time.sleep(.4)
 assert js("document.querySelector('.tablet-pen-tray').dataset.dock==='right' && document.querySelector('.tablet-pen-tray').dataset.collapsed==='true'")
 tablet_bounds()
 snap('tablet-pen-collapsed.png')
 tablet_tap('.tablet-pen-handle')
 wait(lambda:js("document.querySelector('.tablet-pen-tray').dataset.collapsed==='false'"))
 time.sleep(.35)
 size(1024,768);time.sleep(.4)
 tablet_bounds()
 snap('tablet-pen-dock.png')
 tablet_tap('.tablet-pen-button[data-tool=pen]')
 wait(lambda:js("document.querySelector('.pdf-view').classList.contains('is-inking')"))
 tablet_tap('.tablet-pen-button[data-tool=pen]')
 wait(lambda:js("!!document.querySelector('.tablet-pen-settings')"))
 tablet_tap('.tablet-pen-settings [aria-label=粉色]')
 tablet_tap('.tablet-pen-settings [aria-label=增大粗细]')
 snap('tablet-pen-settings.png')
 tablet_tap('.tablet-pen-settings-close')
 wait(lambda:js("!document.querySelector('.tablet-pen-settings')"))
 assert js("JSON.parse(localStorage.getItem('paperead.tabletPenDock')).dock==='right'")
 box=js("(()=>{let r=document.querySelector('.pdf-page-frame').getBoundingClientRect();return {x:r.left+40,y:Math.max(r.top+120,document.querySelector('.pdf-view').getBoundingClientRect().top+90)}})()")
 x,y=box['x'],box['y']
 touch('touchStart',[(x,y)])
 for i in range(1,12):touch('touchMove',[(x+i*5,y+(i%3)*4)])
 touch('touchEnd',[])
 wait(lambda:js("!document.querySelector('.mobile-reader-heading [aria-label=撤销]').disabled"),15)
 snap('tablet-ink.png')
 size(844,390);time.sleep(.35)
 wait(lambda:js("!document.querySelector('.tablet-pen-tray') && !document.querySelector('.pdf-view').classList.contains('is-inking')"))
 size(390,844);time.sleep(.35)
 wait(lambda:js("!document.querySelector('.tablet-pen-tray') && !document.querySelector('.pdf-view').classList.contains('is-inking')"))
 snap('phone-ink.png')
 click('[aria-label="返回文献库"]')
 wait(lambda:js("!!document.querySelector('.mobile-library-nav') && !!document.querySelector('.paper-card[data-paper-id]')"))
 assert js("document.querySelector('.paper-card[data-paper-id]').innerText.includes('本机')")
 time.sleep(.3);snap('phone-library.png')
 # local folder metadata persists and real local PDF can reopen
 if not js("!!document.querySelector('.mobile-folder-preview-panel')"):clicktext('.mobile-folder-tile','Course notes')
 wait(lambda:js("!!document.querySelector('.mobile-folder-preview-panel .paper-card[data-paper-id]')"))
 click('.mobile-folder-preview-panel .paper-card[data-paper-id]')
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"))
 ann=js("new Promise((resolve,reject)=>{let r=indexedDB.open('paperead-mobile-pdf-state',2);r.onsuccess=()=>{let tx=r.result.transaction(['documents','marks']),q=tx.objectStore('documents').get("+json.dumps(paperid)+"),m=tx.objectStore('marks').index('byDocument').getAll("+json.dumps(paperid)+");tx.oncomplete=()=>resolve({...q.result,annotations:m.result.map(a=>a.annotation)})}})",True)
 assert len(ann['annotations'])==1 and ann['folderId'].startswith('localfolder-'),ann
 assert ann['annotations'][0]['strokes']
 assert ann['annotationCount']==1
 # native selection changes produce Paperead selection toolbar, no duplicate automatic marks
 assert not js("document.querySelector('.tablet-pen-tray')")
 wait(lambda:js("!!document.querySelector('.textLayer span')"))
 time.sleep(.7) # wait for the settled high-resolution PDF text layer
 js("(()=>{const n=[...document.querySelectorAll('.textLayer span')].find(x=>x.textContent.length>15);let r=document.createRange();r.selectNodeContents(n);getSelection().removeAllRanges();getSelection().addRange(r)})()")
 wait(lambda:js("!!document.querySelector('.hl-toolbar')"),10)
 snap('phone-selection.png')
 click('.hl-toolbar [aria-label="荧光笔"]')
 wait(lambda:js("!document.querySelector('.hl-toolbar')"))
 # actual page jump and pinch zoom (in-pane only).
 click('.mobile-reader-page-link')
 wait(lambda:js("!!document.querySelector('.mobile-page-jump-dialog input')"))
 js("(()=>{let n=document.querySelector('.mobile-page-jump-dialog input');n.focus();n.select()})()")
 cdp('Input.insertText',{'text':'2'})
 js("document.querySelector('.mobile-page-jump-dialog form').requestSubmit()")
 wait(lambda:js("document.querySelector('.mobile-reader-title small').textContent.includes('2 / 3')"))
 # two actual touch points grow apart: pinch changes PDF zoom, not device scale.
 touch('touchStart',[(100,350),(200,350)])
 for i in range(1,6):touch('touchMove',[(100-i*5,350),(200+i*5,350)])
 touch('touchEnd',[])
 wait(lambda:js("document.querySelector('.pdf-zoom-value').innerText!=='100%'"))
 snap('phone-pinch.png')
 # Intelligent reading drawer keeps the real chat composer and draft across tabs.
 clicktext('.mobile-dock button','提问')
 wait(lambda:js("!!document.querySelector('.mobile-chat-slot .composer textarea')"))
 js("document.querySelector('.mobile-chat-slot textarea').focus()")
 cdp('Input.insertText',{'text':'Fixture reading question'})
 wait(lambda:js("document.querySelector('.mobile-chat-slot textarea').value.includes('Fixture reading question')"))
 # Simulate Android keyboard / short visual viewport: composer and send stay visible.
 size(390,480);time.sleep(.35)
 visible=js("(()=>{const c=document.querySelector('.mobile-chat-slot .composer').getBoundingClientRect(),send=document.querySelector('.mobile-chat-slot .send').getBoundingClientRect();return {bottom:c.bottom,sendBottom:send.bottom,vh:visualViewport.height,top:c.top};})()")
 assert visible['bottom']<=visible['vh']+2 and visible['sendBottom']<=visible['vh']+2 and visible['top']>=0,visible
 snap('phone-ai-keyboard.png')
 size(390,844);time.sleep(.35)
 clicktext('.mobile-assistant-tabs button','导读')
 wait(lambda:js("document.querySelector('.mobile-sheet').dataset.panel==='guide' && document.querySelector('.mobile-chat-slot').hidden"))
 clicktext('.mobile-assistant-tabs button','提问')
 wait(lambda:js("document.querySelector('.mobile-chat-slot textarea').value==='Fixture reading question'"))
 click('.mobile-sheet-close')
 wait(lambda:js("document.querySelector('.mobile-sheet').dataset.sheetHidden==='true'"))
 clicktext('.mobile-dock button','提问')
 wait(lambda:js("document.querySelector('.mobile-chat-slot textarea').value==='Fixture reading question' && !document.querySelector('.mobile-chat-slot').hidden"))
 wait(lambda:js("(()=>{const r=document.querySelector('.mobile-sheet').getBoundingClientRect();return r.left>=-1 && r.right<=innerWidth+1})()"))
 time.sleep(.25);snap('phone-ai-drawer.png')
 # Enter settings directly from the reading chat. Closing returns to the
 # original conversation/draft without a navigation or network reload.
 click('.mobile-chat-slot .model-select.is-empty')
 wait(lambda:js("!!document.querySelector('.settings-page[role=dialog] [data-settings-tab=models]')"))
 wait(lambda:js("(()=>{const e=document.querySelector('.settings-page [aria-label=返回阅读]');if(!e)return false;const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})()"))
 snap('phone-ai-settings.png')
 click('.settings-page [aria-label="返回阅读"]')
 wait(lambda:js("!document.querySelector('.settings-page[role=dialog]') && document.querySelector('.mobile-chat-slot textarea').value==='Fixture reading question'"))
 click('.mobile-sheet-close')
 # tablet layout
 size(1024,768);time.sleep(1)
 snap('tablet-reader.png')
 assert js("document.querySelector('.pdf-view').getBoundingClientRect().width")>800
 click('[aria-label="返回文献库"]')
 wait(lambda:js("!!document.querySelector('.mobile-library-nav') && !document.querySelector('.mobile-tablet-folders')"))
 time.sleep(.3);snap('tablet-library.png')
 clicktext('.mobile-library-nav nav button','设置')
 wait(lambda:js("!!document.querySelector('.settings-page[data-layout=tablet] .settings-sidebar')"))
 clicktext('.settings-sidebar .library-nav-item','阅读界面')
 wait(lambda:js("!!document.querySelector('.settings-main[data-settings-tab=reading]')"))
 snap('tablet-settings-reading.png')
 click('.settings-main [aria-label="返回主界面"]')
 wait(lambda:js("!document.querySelector('.settings-page[role=dialog]')"))

 # Verify the real mobile local-file reading UI can use a paired/same-origin
 # stored model reference; the mock supplies SSE, not a real paid provider.
 online=True;mock_model=True
 size(390,844)
 cdp('Page.navigate',{'url':url+'&p='+paperid})
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && [...document.querySelectorAll('.mobile-reader-modes button')].some(e=>e.textContent.includes('重排翻译'))"),50)
 clicktext('.mobile-dock button','提问')
 wait(lambda:js("document.querySelector('.mobile-chat-slot .model-select')?.innerText.includes('Fixture AI')"))
 js("document.querySelector('.mobile-chat-slot textarea').focus()")
 cdp('Input.insertText',{'text':'What is this synthetic PDF about?'})
 wait(lambda:js("!document.querySelector('.mobile-chat-slot .send').disabled"))
 click('.mobile-chat-slot .send')
 wait(lambda:js("document.querySelector('.mobile-chat-slot .turn-text')?.innerText.includes('Fixture local AI answer is complete')"),30)
 assert any('PAPEREAD MOBILE STUDY FIXTURE' in item['messages'][-1]['content'] for item in ai_requests if 'messages' in item)
 snap('phone-ai-answer.png')
 clicktext('.mobile-assistant-tabs button','导读')
 wait(lambda:js("document.querySelector('.mobile-sheet-body')?.innerText.includes('Fixture local guide is complete')"),30)
 snap('phone-ai-guide.png')
 click('.mobile-sheet-close')
 assert not js("document.querySelector('.tablet-pen-tray')")
 wait(lambda:js("!!document.querySelector('.textLayer span')"))
 js("(()=>{const n=[...document.querySelectorAll('.textLayer span')].find(x=>x.textContent.length>15);let r=document.createRange();r.selectNodeContents(n);getSelection().removeAllRanges();getSelection().addRange(r)})()")
 wait(lambda:js("!![...document.querySelectorAll('.hl-toolbar button')].find(e=>e.getAttribute('aria-label')==='翻译选中的文字')"))
 click('[aria-label="翻译选中的文字"]')
 wait(lambda:js("document.body.innerText.includes('合成划词译文：正常')"),20)
 snap('phone-ai-selection.png')
 # Reflow with local text uses the same configured model transport.
 clicktext('.mobile-reader-modes button','重排翻译')
 wait(lambda:js("!!document.querySelector('.main-scroll')"))
 wait(lambda:js("document.body.innerText.includes('合成译文：本机重排翻译已完成')"),30)
 snap('phone-local-reflow-ai.png')
 print('PASS real mobile local-file chat, guide, selection, reflow through synthetic model HTTP/SSE')
 # online synthetic cached translated PDF, no real model requests
 mock_model=False
 js("localStorage.removeItem('paperead.models')")
 size(1024,768)

 js("sessionStorage.removeItem('paperead.mobile.activeFolder')")
 cdp('Page.navigate',{'url':url})
 wait(lambda:js("!![...document.querySelectorAll('.paper-card')].find(n=>n.textContent.includes('Research reading fixture'))"))
 clicktext('.paper-card','Research reading fixture')
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"))
 clicktext('.mobile-reader-modes button','PDF 翻译')
 wait(lambda:js("!!document.querySelector('.dual-pane-pdf canvas') && !!document.querySelector('.dual-pane-zh canvas')"),40)
 snap('tablet-dual.png')
 assert js("!!document.querySelector('.tablet-pen-tray')")
 assert js("document.querySelectorAll('.pdf-pane-zoom .pdf-zoom-step').length===0")
 assert js("[...document.querySelectorAll('.pdf-pane-zoom')].every(n=>n.getBoundingClientRect().width<60 && !n.querySelector('.pdf-pane-page'))")
 clicktext('.mobile-dock button','提问')
 wait(lambda:js("document.querySelector('.mobile-sheet').dataset.panel==='chat'"))
 pane=js("(()=>{let r=document.querySelector('.mobile-sheet').getBoundingClientRect();return [r.left,r.right,r.width]})()")
 assert pane[0]>500 and pane[1]<=1024 and pane[2]<460,pane
 assert element_box('.tablet-pen-tray')['w']==0
 snap('tablet-ai-drawer.png')
 click('.mobile-sheet-close')
 wait(lambda:element_box('.tablet-pen-tray')['w']>0)
 size(390,844);time.sleep(.8)
 snap('phone-translated.png')
 assert not js("document.querySelector('.tablet-pen-tray')")
 assert js("document.querySelector('.dual-pane-zh').getBoundingClientRect().width")>300
 assert not js("!!document.querySelector('.dual-pane-pdf')")
 clicktext('.mobile-reader-modes button','重排翻译')
 wait(lambda:js("!!document.querySelector('.main-scroll') && document.body.innerText.includes('Synthetic study passage')"))
 snap('phone-reflow.png')
 # forbidden research deep links fall back to library
 cdp('Page.navigate',{'url':url+'&view=research'})
 wait(lambda:js("!!document.querySelector('.mobile-library-nav')"))
 assert not js("!!document.querySelector('.research-workspace-shell')")
 assert not any('/api/research/' in path for method,path in requests),requests
 assert not any(method=='POST' and 'localpdf-' in path for method,path in requests),requests
 assert not errors, errors
 # Desktop keeps its actual research and review route after code splitting.
 cdp('Emulation.clearDeviceMetricsOverride');cdp('Emulation.setTouchEmulationEnabled',{'enabled':False})
 cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=desktop'})
 wait(lambda:js("!!document.querySelector('.library-side') && document.querySelector('.library-side').innerText.includes('写综述报告')"))
 cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=desktop&p=testpaper'})
 wait(lambda:js("document.querySelectorAll('.pdf-pane-zoom .pdf-zoom-step').length===2"),40)
 cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=desktop&view=research'})
 wait(lambda:js("document.body.innerText.includes('Research with Paperead')"),40)
 cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=desktop&view=review'})
 wait(lambda:js("document.body.innerText.includes('Review with Paperead')"),40)
 assert not errors, errors
 print('PASS desktop research and review routes')
 print('PASS mobile: offline import, folders, touch ink, selection, compact zoom preset, AI drawer/keyboard/draft persistence, tablet AI panel, dual/translated PDF, no research request')
 print('local-only fixture id:',paperid, 'exceptions:',len(errors))
 legacy=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
 threading.Thread(target=legacy.serve_forever,daemon=True).start()
 try:
  lp=legacy.server_address[1];size(390,844)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{lp}/favicon.svg'})
  wait(lambda:js("location.pathname==='/favicon.svg'"))
  js("""(async()=>{
    await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline',2);r.onupgradeneeded=()=>{r.result.createObjectStore('papers',{keyPath:'id'});r.result.createObjectStore('chats',{keyPath:'paperId'})};r.onsuccess=()=>{const tx=r.result.transaction('papers','readwrite');tx.objectStore('papers').put({id:'localpdf-legacy',title:'Legacy import',authors:'Fixture',payload:{page_count:2,blocks:[{text:'legacy'}]},pdf:new Blob(['legacy fixture']),thumb:null,assets:[],bytes:20,updatedAt:1,source:'paper'});tx.oncomplete=resolve;tx.onerror=reject}})
    await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-mobile-pdf-state',1);r.onupgradeneeded=()=>r.result.createObjectStore('documents',{keyPath:'id'});r.onsuccess=()=>{const tx=r.result.transaction('documents','readwrite');tx.objectStore('documents').put({id:'localpdf-legacy',progress:{pct:50,page:1,block_id:''},annotations:[{id:'legacy-mark',kind:'ink',created_at:1,strokes:[{points:[[.1,.2],[.3,.4]],color:'blue',width:2,opacity:1}]}]});tx.oncomplete=resolve;tx.onerror=reject}})
    return true})()""",True)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{lp}/?edition=mobile'})
  wait(lambda:js("!!document.querySelector('[data-paper-id=localpdf-legacy]')"))
  migrated=js("""(async()=>{
    const open=(n,v)=>new Promise((res,rej)=>{const r=indexedDB.open(n,v);r.onsuccess=()=>res(r.result);r.onerror=rej});
    const q=(r)=>new Promise((res,rej)=>{r.onsuccess=()=>res(r.result);r.onerror=rej});
    const db=await open('paperead-offline',4), meta=await q(db.transaction('paperSummaries').objectStore('paperSummaries').get('localpdf-legacy'));
    const marksDb=await open('paperead-mobile-pdf-state',2), tx=marksDb.transaction(['documents','marks']), result=await Promise.all([q(tx.objectStore('documents').get('localpdf-legacy')),q(tx.objectStore('marks').index('byDocument').getAll('localpdf-legacy'))]);
    return {meta,document:result[0],marks:result[1]};})()""",True)
  assert 'pdf' not in migrated['meta'] and 'payload' not in migrated['meta']
  assert migrated['document']['annotationCount']==1 and 'annotations' not in migrated['document']
  assert migrated['marks'][0]['annotation']['strokes'][0]['points']==[[.1,.2],[.3,.4]]
  print('PASS legacy offline DB migration: metadata and ink preserved, no duplicated PDF or strokes in summaries, reading AI store available')
 finally:legacy.shutdown()
 print('screenshots:',run)
finally:
 browser.terminate();server.shutdown()
