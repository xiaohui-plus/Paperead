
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
doc.set_toc([[1,"Introduction",1],[1,"Methods",2],[1,"Conclusion",3]])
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
feedback_personal_requests=[]
docx_requests=[]
merge_server_folders=[]
merge_server_folder_id=None
merge_transfers=[]
cover_folders=[dict(id="testfolder",name="Computer folder",created_at=100,paper_count=0)]
def block(i):
 return dict(id='b'+str(i),order=i,page=i,kind='para',level=0,section='',text='Synthetic study passage '+str(i),translated='Synthetic translation '+str(i),image_path=None,table_html='',caption='',translatable=True,bbox=[0,0,1,1])
class Handler(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(root/'web'/'dist'),**kwargs)
 def log_message(self,*args):pass
 def send_json(self,obj,status=200):
  body=json.dumps(obj).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers()
  if self.command!='HEAD':self.wfile.write(body)
 def api(self):
  global online,merge_server_folder_id
  path=self.path.split('?')[0];requests.append((self.command,path))
  if '--settings-layout-only' in sys.argv and path=='/api/settings/models':
   return self.send_json({'settings':{'version':2,'models':[{'id':'fixture-reader','kind':'answer','label':'DeepSeek V4.1 Flash','baseUrl':'http://127.0.0.1:9999/v1','model':'deepseek-flash','apiKey':'stored:model:fixture-reader','keyConfigured':True,'keySource':'file','provider':'custom','keyUrl':'https://example.invalid'}],'active':{'answer':'fixture-reader','vision':''}}})
  if '--settings-layout-only' in sys.argv and path=='/api/storage':
   return self.send_json(dict(path=r'D:\Agent\paperead\data',configured=True,configured_path='',fallback=False,writable=True))
  if '--settings-layout-only' in sys.argv and path=='/api/storage/relocate/active':return self.send_json({'job':None})
  if path=='/api/feedback/status':
   return self.send_json({'configured':True,'source':'user','owner':'deng_xiaohui','repo':'paperead_issue','issue_page':'https://gitee.com/deng_xiaohui/paperead_issue/issues','max_images':6,'max_image_bytes':8388608})
  if path=='/api/feedback' and self.command=='POST':
   feedback_personal_requests.append(json.loads(self.rfile.read(int(self.headers.get('Content-Length','0')))))
   return self.send_json({'number':'FIXTUREPERSONAL','issue_url':'https://gitee.com/deng_xiaohui/paperead_issue/issues/FIXTUREPERSONAL','images':0})
  if '--docx-import-only' in sys.argv and self.command=='POST' and path in {'/api/papers/upload','/api/papers/convert-docx'}:
   body=self.rfile.read(int(self.headers.get('Content-Length','0')))
   assert b'filename="article.docx"' in body and b'PK' in body, 'missing DOCX multipart'
   docx_requests.append(path)
   if path.endswith('convert-docx'):
    blob=pdf.read_bytes()
    self.send_response(200);self.send_header('Content-Type','application/pdf');self.send_header('Content-Length',str(len(blob)));self.end_headers();self.wfile.write(blob);return
   return self.send_json({'added':[dict(id='testpaper',title='Research reading fixture',authors='Test Author',filename='article.pdf',pages=3,size=pdf.stat().st_size,created_at=100,status='ready',error='',translated=3,blocks=3,thumb_url=None,file_url='/api/papers/testpaper/file')],'failed':[]})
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
   if '文件夹命名助手' in prompt:
    time.sleep(1.7)
    answer='研究方法'
    assert len(user)<550 and '论文标题' in user
   elif 'JSON 导读' in user:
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

  if '--cover-only' in sys.argv and (path=='/api/papers/testpaper/thumb' or path=='/api/papers/testpaper/page/1.png'):
   with fitz.open(pdf) as cover:
    page=cover[0];width=420 if path.endswith('/thumb') else 720
    body=page.get_pixmap(matrix=fitz.Matrix(width/page.rect.width,width/page.rect.width),alpha=False).tobytes('png')
   self.send_response(200);self.send_header('Content-Type','image/png');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
  if path=='/api/papers':
   return self.send_json({'papers':[dict(id='testpaper',title='Research reading fixture',authors='Test Author',filename='test.pdf',pages=3,size=pdf.stat().st_size,created_at=100,status='ready',error='',translated=3,blocks=3,thumb_url='/api/papers/testpaper/thumb' if '--cover-only' in sys.argv else None,file_url='/api/papers/testpaper/file',folder_id=merge_server_folder_id if '--drag-merge-only' in sys.argv else None)]})
  if '--drag-merge-only' in sys.argv and path=='/api/folders':
   if self.command=='POST':
    data=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))))
    folder=dict(id='merge-shared-'+str(len(merge_server_folders)+1),name=data['name'],created_at=100,paper_count=0)
    merge_server_folders.append(folder);return self.send_json(folder,201)
   return self.send_json({'folders':merge_server_folders})
  if '--drag-merge-only' in sys.argv and path.startswith('/api/folders/merge-shared-') and self.command=='PATCH':
   name=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))))['name']
   folder=next(f for f in merge_server_folders if f['id']==path.rsplit('/',1)[-1])
   folder['name']=name;return self.send_json(folder)
  if '--drag-merge-only' in sys.argv and path=='/api/papers/testpaper/folder' and self.command=='PATCH':
   data=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))))
   merge_server_folder_id=data['folder_id'];merge_transfers.append(data)
   return self.send_json({'id':'testpaper','folder_id':merge_server_folder_id})
  if '--cover-only' in sys.argv and path=='/api/folders':
   if self.command=='POST':
    data=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))))
    folder=dict(id='testshared',name=data['name'],created_at=101,paper_count=0)
    cover_folders.append(folder)
    return self.send_json(folder,201)
   return self.send_json({'folders':cover_folders})
  if '--cover-only' in sys.argv and self.command=='DELETE' and path=='/api/folders/testshared':
   cover_folders[:]=[f for f in cover_folders if f['id']!='testshared']
   return self.send_json({'ok':True,'moved':0})
  if path=='/api/folders':return self.send_json({'folders':[dict(id='testfolder',name='Computer folder',created_at=100,paper_count=0)]})
  if path.endswith('/blocks'):
   result=dict(paper_id='testpaper',title='Research reading fixture',authors='Test Author',affiliation='',page_count=3,page_sizes=[[595,842]]*3,columns=1,glossary={},translation_lang='zh-Hans',blocks=[block(i) for i in range(1,4)])
   if '--reader-metadata-only' in sys.argv:
    result.update(title_zh='合成论文标题',authors='Test Author; Second Author',affiliation='Fixture University',bibliography={'doi':'10.5555/fixture','year':'2026','venue':'Fixture Proceedings','keywords':['Synthetic','Metadata']})
   return self.send_json(result)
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
 def do_PATCH(self):return self.api()
 def do_DELETE(self):return self.api()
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
  if 'data-reader-dock-key' in sel:
   if js("!!document.querySelector('.reader-dock-reveal')"):js("document.querySelector('.reader-dock-reveal').click()")
   assert not js("!!document.querySelector('.mobile-dock[data-assistant-hidden=true]')"),"assistant sheet must be closed before the dock can be clicked"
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
 cdp('Page.addScriptToEvaluateOnNewDocument',{'source':"""(()=>{
 const original=window.fetch.bind(window);window.__feedbackOfficialRequests=[];
 window.fetch=(input,init)=>{const url=typeof input==='string'?input:input?.url;
 if(url==='https://paperead.cn/api/paperead/feedback/status')return Promise.resolve(new Response(JSON.stringify({available:true,issue_page:'https://gitee.com/deng_xiaohui/paperead_issue/issues',max_images:6,max_image_bytes:8388608,max_total_image_bytes:12582912}),{status:200}));
 if(url==='https://paperead.cn/api/paperead/feedback/submit'){window.__feedbackOfficialRequests.push(JSON.parse(init.body));return Promise.resolve(new Response(JSON.stringify({accepted:true,feedback_id:'fixture-queued-123',images:0}),{status:202}));}
 return original(input,init)
 };})()"""})
 if '--drag-merge-only' in sys.argv:
  online=False
  size(390,844)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile'})
  wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
  first=run/'merge-paper-a.pdf';second=run/'merge-paper-b.pdf'
  first.write_bytes(pdf.read_bytes());second.write_bytes(pdf.read_bytes())
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[data-library-file-import]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(first),str(second)]})
  wait(lambda:js("document.querySelectorAll('.mobile-home-grid .paper-card[data-paper-id]').length===2"),60)
  js("document.querySelector('[aria-label=\"网格\"]').click()")
  wait(lambda:js("!!document.querySelector('.mobile-home-grid:not(.is-list)')"))
  ids=js("[...document.querySelectorAll('.mobile-home-grid .paper-card[data-paper-id]')].map(e=>e.dataset.paperId)")
  time.sleep(.6)
  def coords(sel,offset=.32):
   return js("(()=>{const r=document.querySelector("+json.dumps(sel)+").getBoundingClientRect();return {x:r.x+r.width*.5,y:r.y+r.height*"+str(offset)+"}})()")
  def drag_start(source,target):
   a=coords(source);b=coords(target)
   print('drag',a,b,flush=True)
   touch('touchStart',[(a['x'],a['y'])]);time.sleep(.48)
   wait(lambda:js("!!document.querySelector('.mobile-library-drag-ghost')"))
   for i in range(1,9):
    touch('touchMove',[(a['x']+(b['x']-a['x'])*i/8,a['y']+(b['y']-a['y'])*i/8)])
    time.sleep(.035)
   time.sleep(.65)
   return b
  drag_start('[data-mobile-entry='+ids[0]+']','[data-mobile-entry='+ids[1]+']')
  state=js("(()=>{const e=document.querySelector('[data-mobile-entry="+ids[1]+"]');return {hover:e.dataset.hover,armed:e.dataset.armed,preview:!!e.querySelector('.mobile-merge-preview'),ghost:document.querySelector('.mobile-library-drag-ghost')?.style.transform}})()")
  print('hover state',state,flush=True);snap('drag-merge-before-drop.png')
  assert state['hover']=='merge' and state['armed']=='true' and state['preview'],state
  touch('touchEnd',[])
  wait(lambda:js("document.querySelectorAll('.mobile-folder-preview-panel .paper-card').length===2"),30)
  time.sleep(.35)
  snap('drag-merge-after-drop.png')
  print('PASS touch merge into folder and immediately open two papers',flush=True)
  assert js("document.querySelectorAll('.mobile-folder-preview-panel [data-folder-landing=done]').length===2")
  assert '新建文件夹' not in js("document.querySelector('.mobile-folder-preview-header h2').textContent")
  # Drag one member outside, then add it to the existing folder again.
  a=coords('.mobile-folder-preview-panel [data-mobile-entry='+ids[0]+']')
  touch('touchStart',[(a['x'],a['y'])]);time.sleep(.48)
  wait(lambda:js("!!document.querySelector('.mobile-library-drag-ghost')"))
  for i in range(1,9):
   touch('touchMove',[(a['x'],a['y']+(40-a['y'])*i/8)]);time.sleep(.04)
  time.sleep(.4);touch('touchEnd',[])
  wait(lambda:js("!document.querySelector('.mobile-folder-preview-panel') && !!document.querySelector('.mobile-home-grid [data-paper-id="+ids[0]+"]')"))
  print('PASS drag out of folder',flush=True)
  folderid=js("document.querySelector('.mobile-folder-tile').closest('[data-mobile-entry]').dataset.mobileEntry")
  # Hover and release before spring-open: metadata move into existing folder.
  def move_existing():
   a=coords('[data-mobile-entry='+ids[0]+']');b=coords('[data-mobile-entry='+folderid+']')
   touch('touchStart',[(a['x'],a['y'])]);time.sleep(.48)
   for i in range(1,9):
    touch('touchMove',[(a['x']+(b['x']-a['x'])*i/8,a['y']+(b['y']-a['y'])*i/8)]);time.sleep(.02)
   wait(lambda:js("!!document.querySelector('.mobile-drop-label')"),.65)
   wait(lambda:js("!!document.querySelector('.mobile-folder-preview-panel [data-folder-landing=preview]')"),3)
   assert js("document.querySelectorAll('.mobile-folder-preview-overlay:not([data-held=true])').length===1")
   time.sleep(.32)
   snap('drag-merge-existing-preview.png')
   touch('touchEnd',[])
  move_existing()
  wait(lambda:js("document.querySelectorAll('.mobile-folder-preview-panel .paper-card').length===2"))
  wait(lambda:js("!!document.querySelector('.mobile-folder-preview-panel [data-folder-landing=done]')"))
  time.sleep(.35)
  print('PASS existing folder drop preview and move',flush=True)
  # Pull one out again with actual touch events; connect the synthetic server.
  a=coords('.mobile-folder-preview-panel [data-mobile-entry='+ids[0]+']')
  touch('touchStart',[(a['x'],a['y'])]);time.sleep(.48)
  for i in range(1,9):
   touch('touchMove',[(a['x'],a['y']+(40-a['y'])*i/8)]);time.sleep(.04)
  time.sleep(.4);touch('touchEnd',[])
  wait(lambda:js("!document.querySelector('.mobile-folder-preview-panel')"))
  online=True;mock_model=True
  size(820,1180)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile'})
  wait(lambda:js("!!document.querySelector('[data-mobile-entry=testpaper]') && !!document.querySelector('[data-mobile-entry="+ids[0]+"]')"))
  js("localStorage.setItem('paperead.models', JSON.stringify({version:2,models:[{id:'fixture-reader',kind:'answer',label:'Fixture AI',baseUrl:'http://127.0.0.1:9999/v1',model:'fixture-reader',apiKey:'stored:model:fixture-reader',keyConfigured:true,provider:'custom',createdAt:1,updatedAt:1}],active:{answer:'fixture-reader',vision:''}}))")
  time.sleep(.6)
  drag_start('[data-mobile-entry='+ids[0]+']','[data-mobile-entry=testpaper]')
  assert js("!!document.querySelector('[data-mobile-entry=testpaper] .mobile-merge-preview')"),'mixed cover merge blocked'
  touch('touchEnd',[])
  wait(lambda:js("document.querySelectorAll('.mobile-folder-preview-panel .paper-card').length===2"))
  assert merge_transfers and merge_transfers[-1]['folder_id'].startswith('merge-shared-')
  wait(lambda:js("document.querySelector('.mobile-folder-preview-header h2')?.textContent==='研究方法'"),20)
  assert sum('文件夹命名助手' in req.get('messages',[{}])[0].get('content','') for req in ai_requests)==1
  snap('drag-merge-ai-name.png')
  print('PASS connected + device-local mixed document merge; only folder metadata transferred',flush=True)
  # Desktop has an independent native HTML drag path. Exercise it via actual
  # drag events and the same dwell timeout with two Markdown cards.
  size(1440,900)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=desktop'})
  wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
  ma=run/'merge-a.md';mb=run/'merge-b.md'
  ma.write_text('# Merge A\\nFirst article',encoding='utf-8');mb.write_text('# Merge B\\nSecond article',encoding='utf-8')
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[data-library-file-import]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(ma),str(mb)]})
  wait(lambda:js("document.querySelectorAll('.paper-grid [data-paper-id^=localmd-]').length===2"))
  time.sleep(.5)
  js("""(()=>{const cards=[...document.querySelectorAll('.paper-grid [data-paper-id^=localmd-]')];window.__dragSource=cards[0];window.__dragTarget=cards[1];window.__dragData=new DataTransfer();cards[0].dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:window.__dragData}));return true})()""")
  time.sleep(.15)
  js("""(()=>{const t=window.__dragTarget,r=t.getBoundingClientRect();t.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:window.__dragData,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));return true})()""")
  wait(lambda:js("!!document.querySelector('.paper-card[data-merge-ready=true] .mobile-merge-preview')"))
  snap('drag-merge-desktop.png')
  js("""(()=>{const t=window.__dragTarget,r=t.getBoundingClientRect();t.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.__dragData,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));window.__dragSource.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:window.__dragData}));return true})()""")
  wait(lambda:js("document.querySelectorAll('.paper-grid [data-paper-id^=localmd-]').length===2 && !!document.querySelector('.folder-row[data-active=true]') && !document.querySelector('.folder-all[data-active=true]')"))
  print('PASS desktop card hover merge and folder selection',flush=True)
  wait(lambda:js("document.querySelector('.workspace-library-heading h1')?.textContent.startsWith('研究方法')"),20)
  print('PASS asynchronous AI folder name on desktop',flush=True)
  # Sidebar spring preview is a single provisional card, not a second drop zone.
  assert js("""(()=>{const c=document.querySelector('.paper-grid [data-paper-id^=localmd-]');const row=[...document.querySelectorAll('.folder-row:not(.folder-all)')].find(r=>r.dataset.active!=='true'&&r.querySelector('.folder-name')?.textContent.startsWith('研究方法'));window.__dragSource=c;window.__dragData=new DataTransfer();c.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:window.__dragData}));window.__dropRow=row;return !!row})()""")
  time.sleep(.15)
  js("""(()=>{const r=window.__dropRow,box=r.getBoundingClientRect();r.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:window.__dragData,clientX:box.x+12,clientY:box.y+12}));return true})()""")
  wait(lambda:js("!!document.querySelector('.paper-grid [data-folder-landing=preview]')"))
  assert js("!document.querySelector('.folder-out-rail') && !document.querySelector('.library-main[data-drop=true]') && !document.querySelector('.folder-row[data-drop=true]')")
  snap('drag-merge-desktop-folder-preview.png')
  js("""(()=>{const m=document.querySelector('.library-main');m.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.__dragData}));window.__dragSource.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:window.__dragData}));return true})()""")
  wait(lambda:js("!!document.querySelector('.paper-grid [data-paper-id^=localmd-][data-folder-landing=done]')"))
  print('PASS desktop sidebar spring preview and confirmed release',flush=True)
  assert not errors,errors
  sys.exit(0)
 if '--cover-only' in sys.argv:
  online=True
  md=run/'cover-fixture.md'
  md.write_text('# Research notes: graph learning\n\n## Key observation\nThe opening paragraph of the document is real content.\n\n- Compare structures and graph features.\n- Record evidence and conclusions.\n\n## Method\nStudy the baselines and verify the results.',encoding='utf-8')
  def library(w,h,edition):
   size(w,h)
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition={edition}'})
   wait(lambda:js("!!document.querySelector('[data-paper-id=testpaper] .document-cover-image')"))
  library(1440,900,'desktop')
  wait(lambda:js("document.querySelector('[data-paper-id=testpaper] img').naturalWidth>0"))
  # Seed a real pre-upgrade Markdown record with no thumbnail.
  js("""(async()=>{let db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const tx=db.transaction(['papers','paperSummaries'],'readwrite');const text='# Legacy Markdown title\\n\\n## Existing content\\nThis opening section must appear on the cover.\\n\\nA second paragraph is visible as well.';const id='localmd-coverlegacy';const title='Legacy Markdown title';const source='markdown';const blob=new Blob([text],{type:'text/markdown'});const updatedAt=123;tx.objectStore('papers').put({id,title,authors:'',payload:{title,filename:'legacy.md',paper_id:id,page_count:0,blocks:[]},pdf:null,thumb:null,assets:[{path:'markdown-original',blob}],bytes:blob.size,updatedAt,source});tx.objectStore('paperSummaries').put({id,title,authors:'',bytes:blob.size,updatedAt,hasPdf:false,pages:0,source,filename:'legacy.md',thumb:null});await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=reject});db.close();return true})()""",True)
  library(1440,900,'desktop')
  wait(lambda:js("document.querySelector('[data-paper-id=localmd-coverlegacy] img')?.naturalWidth===640"))
  # Geometry checks: page spans most of card, unscaled page extends under the clipped cover.
  def check_cards():
   rows=js("""[...document.querySelectorAll('.paper-card:not(.is-list) .document-cover-image')].filter(e=>e.naturalWidth>0).map(e=>{const p=e.closest('.paper-card'),cover=e.closest('.paper-cover'),body=p.querySelector('.paper-body'),a=e.getBoundingClientRect(),b=cover.getBoundingClientRect(),c=body.getBoundingClientRect();return {id:p.dataset.paperId,n:e.naturalWidth,w:a.width/b.width,top:a.top-b.top,cropped:a.bottom>b.bottom+4,clipped:getComputedStyle(cover).overflow==='hidden',bodyBelow:c.top>=b.bottom-1,fit:getComputedStyle(e).objectFit}})""")
   assert len(rows)>=2,rows
   assert js("!document.querySelector('[data-paper-id^=localmd-] .paper-local-badge,[data-paper-id^=localpdf-] .paper-local-badge')"), 'local badge should not be displayed'
   assert all(.82<=r['w']<=.91 and 0<=r['top']<=22 and r['cropped'] and r['clipped'] and r['bodyBelow'] and r['fit']=='contain' for r in rows),rows
   return rows
  print('PASS desktop existing Markdown regenerated and PDF enlarged',check_cards())
  snap('cover-desktop.png')
  assert js("document.querySelector('.folders-head').querySelectorAll('button').length===1"),'duplicate create-folder controls'
  click('.folders-head button')
  wait(lambda:js("!!document.querySelector('.folder-create input')"))
  js("(()=>{const input=document.querySelector('.folder-create input');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Unified folder');input.dispatchEvent(new Event('input',{bubbles:true}));return input.value})()")
  time.sleep(.25)
  js("document.querySelector('.folder-create').requestSubmit()")
  wait(lambda:js("document.querySelector('.library-folders').textContent.includes('Unified folder')"))
  click('[data-paper-id=localmd-coverlegacy] .paper-more-btn')
  clicktext('[role=menuitem]','移动到文件夹')
  clicktext('[role=menuitem]','Unified folder')
  wait(lambda:js("!document.querySelector('[data-paper-id=localmd-coverlegacy]')"))
  clicktext('.library-folders [data-folder-id],.library-folders .folder-row','Unified folder')
  wait(lambda:js("!!document.querySelector('[data-paper-id=localmd-coverlegacy]')"))
  # Return it to unfiled so it is also visible in the mobile cover assertions.
  click('[data-paper-id=localmd-coverlegacy] .paper-more-btn')
  clicktext('[role=menuitem]','移动到文件夹')
  clicktext('[role=menuitem]','未归档')
  wait(lambda:js("!document.querySelector('[data-paper-id=localmd-coverlegacy]')"))
  print('PASS one desktop new-folder entry, local Markdown moves to regular folder and back')
  cover_folders[:]=[f for f in cover_folders if f['id']!='testshared']

  # Newly imported Markdown and PDF on mobile. Both should persist real covers.
  library(390,844,'mobile')
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[data-library-file-import]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(md),str(pdf)]})
  wait(lambda:js("document.querySelectorAll('.paper-card .document-cover-image').length>=4"),60)
  wait(lambda:js("[...document.querySelectorAll('.paper-card .document-cover-image')].every(e=>e.naturalWidth>0)"),60)
  print('PASS mobile new Markdown/PDF enlarged',check_cards())
  assert js("""[...document.querySelectorAll('.mobile-home-grid .paper-card:not(.is-list)')].every(p=>{const m=p.querySelector('.paper-actions'),cover=p.querySelector('.paper-cover');return !m||m.getBoundingClientRect().top>=cover.getBoundingClientRect().bottom})"""),'mobile menu obscures document cover'

  snap('cover-phone.png')
  result=js("""(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const rows=await new Promise((resolve,reject)=>{const q=db.transaction('paperSummaries').objectStore('paperSummaries').getAll();q.onsuccess=()=>resolve(q.result);q.onerror=reject});db.close();return rows.filter(r=>r.id.startsWith('local')).map(r=>({id:r.id,version:r.coverRevision,bytes:r.thumb?.size||0,source:r.source}))})()""",True)
  assert len(result)>=3 and all(r['version']==1 and r['bytes']>1000 for r in result),result
  print('PASS persistent cover thumbnails for existing and newly imported docs',result)
  library(820,1180,'mobile')
  wait(lambda:js("[...document.querySelectorAll('.paper-card .document-cover-image')].filter(e=>e.naturalWidth>0).length>=4"),60)
  print('PASS tablet cards',check_cards())
  snap('cover-tablet.png')
  assert not errors,errors
  sys.exit(0)
 if '--docx-import-only' in sys.argv:
  from docx import Document
  docx=run/'article.docx'
  fixture=Document();fixture.add_heading('Sample Word article',0);fixture.add_paragraph('Article import fixture');fixture.save(docx)
  online=True
  cdp('Page.addScriptToEvaluateOnNewDocument',{'source':'window.confirm = () => true'})
  def import_docx(edition,w,h):
   size(w,h)
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition={edition}'})
   wait(lambda:js("!!document.querySelector('[data-library-file-import]') && !!document.querySelector('[data-paper-id=testpaper]')"))
   assert '.docx' in js("document.querySelector('[data-library-file-import]').accept")
   root_node=cdp('DOM.getDocument')['root']['nodeId']
   node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[data-library-file-import]'})['nodeId']
   cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(docx)]})
  import_docx('desktop',1440,900)
  wait(lambda:docx_requests==['/api/papers/upload'])
  wait(lambda:js("new URLSearchParams(location.search).get('p')==='testpaper'"))
  print('PASS desktop DOCX file picker sends multipart to library import')
  import_docx('mobile',390,844)
  wait(lambda:docx_requests==['/api/papers/upload','/api/papers/convert-docx'])
  wait(lambda:js("(new URLSearchParams(location.search).get('p')||'').startsWith('localpdf-')"))
  wait(lambda:js("!!document.querySelector('canvas')"))
  paperid=js("new URLSearchParams(location.search).get('p')")
  saved=js("""(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const r=await new Promise((resolve,reject)=>{const q=db.transaction('papers').objectStore('papers').get(PAPER_ID);q.onsuccess=()=>resolve(q.result);q.onerror=reject});db.close();return {name:r.pdf.name,type:r.pdf.type,bytes:r.pdf.size,pages:r.payload.page_count}})()""".replace('PAPER_ID',json.dumps(paperid)),True)
  assert saved['type']=='application/pdf' and saved['bytes']==pdf.stat().st_size and saved['pages']==3,saved
  snap('docx-import-mobile-reader.png')
  print('PASS mobile DOCX conversion returns local PDF; persisted in IndexedDB and opened with PDF reader',saved)
  assert not errors,errors
  sys.exit(0)
 if '--reader-reflow-public-only' in sys.argv or '--reader-reflow-quality-v4' in sys.argv:
  online=False
  public_file=root/'.tmp'/'mobile-reflow-quality'/'acl-public-test.pdf'
  assert public_file.is_file()
  size(390,844)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile'})
  wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[data-library-file-import]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(public_file)]})
  wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && (new URLSearchParams(location.search).get('p')||'').startsWith('localpdf-')"),60)
  paperid=js("new URLSearchParams(location.search).get('p')")
  payload=wait(lambda:js("""(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const r=await new Promise((resolve,reject)=>{const q=db.transaction('papers').objectStore('papers').get(PAPER_ID);q.onsuccess=()=>resolve(q.result);q.onerror=reject});db.close();if(!r?.payload?.text_index_ready||Number(r.payload.text_index_version||0)<3)return null;const p=r.payload,bs=p.blocks;return {title:p.title,authors:p.authors,affiliation:p.affiliation,bibliography:p.bibliography,indexed:p.text_index_pages,artworkIncomplete:p.text_index_artwork_incomplete,counts:bs.reduce((m,b)=>(m[b.kind]=(m[b.kind]||0)+1,m),{}),images:bs.filter(b=>b.image_path).map(b=>({id:b.id,page:b.page,kind:b.kind,caption:b.caption||''})),inline:bs.flatMap(b=>(b.inline_math||[]).map(m=>({page:b.page,crop:!!m.image_path}))).length,sha:[...new Uint8Array(await crypto.subtle.digest('SHA-256',await r.pdf.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('')} })()""".replace('PAPER_ID',json.dumps(paperid)),True),160)
  if '--reader-reflow-quality-v4' in sys.argv:
   quality=wait(lambda:js("""(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const r=await new Promise((resolve,reject)=>{const q=db.transaction('papers').objectStore('papers').get(PAPER_ID);q.onsuccess=()=>resolve(q.result);q.onerror=reject});db.close();const p=r?.payload;if(!p||p.text_index_version<4)return null;const bs=p.blocks;const math=bs.find(b=>b.kind==='para'&&b.page===3&&b.text.includes('semantic similarity')&&b.text.includes('precision'));const related=bs.find(b=>b.kind==='para'&&b.text.includes('documents containing information needed'));return {version:p.text_index_version,math:{id:math?.id,records:math?.inline_math??[],text:math?.text},related:{id:related?.id,text:related?.text,bboxes:related?.bboxes},tables:bs.filter(b=>b.kind==='table').map(b=>({id:b.id,caption:b.caption,structured:!!b.table_html,text:b.text,bbox:b.bbox})),stray:bs.filter(b=>b.kind==='para'&&(/^ments containing information/.test(b.text)||b.text.includes('Runx2 mutation can cause bone deformities'))).length}})()""".replace('PAPER_ID',json.dumps(paperid)),True),160)
   assert quality['version']>=4 and quality['stray']==0,quality
   assert 'documents containing information needed' in quality['related']['text'] and len(quality['related']['bboxes'])>=2,quality['related']
   real_math=quality['math']['records']
   assert len(real_math)>=15 and sum(bool(m.get('latex')) and not m.get('fallback') for m in real_math)>=15,real_math
   assert any('frac' in m.get('latex','') and 'm}' in m.get('latex','') for m in real_math),real_math
   assert any('frac' in m.get('latex','') and 'n}' in m.get('latex','') for m in real_math),real_math
   table1=next(t for t in quality['tables'] if t['caption'].startswith('Table 1:'))
   assert 'Query:' in table1['text'] and 'Manually Extracted Nuggets' in table1['text'] and 'LLM' in table1['text'] and 'dental problems' in table1['text'],table1
   print('READER V4',json.dumps({'version':quality['version'],'mathCount':len(real_math),'tables':[(t['caption'],t['structured']) for t in quality['tables']],'continuationPages':[b[0] for b in quality['related']['bboxes']]},ensure_ascii=True),flush=True)
  print('PUBLIC READING INDEX',json.dumps(payload,ensure_ascii=True),flush=True)
  assert payload['indexed']==15 and payload['sha']=='ce38e37231da72d40c73211a2011b3ca111d595a8e8b8fee175615c2ad995976'
  assert payload['counts'].get('para',0)>10 and payload['counts'].get('heading',0)>2
  assert any(x['kind']=='figure' and x['page']==4 for x in payload['images']),payload
  assert any(x['kind']=='table' for x in payload['images']),payload
  assert payload['counts'].get('equation',0)>0 or payload['inline']>0,payload
  clicktext('.mobile-reader-modes button','重排翻译')
  wait(lambda:js("!!document.querySelector('.reader-mobile-hero') && !!document.querySelector('.reader .para-en')"),45)
  assert not js("!!document.querySelector('.reader-bibliography[open]') || !!document.querySelector('.reader-mobile-hero .hero-meta')")
  assert js("!!document.querySelector('.reader-bibliography')")
  snap('public-reflow-top-collapsed.png')
  click('.reader-bibliography summary')
  wait(lambda:js("!!document.querySelector('.reader-bibliography[open]')"))
  metadata=js("document.querySelector('.bibliography-fields').innerText")
  assert 'Davis Bartles' in metadata and 'Dina Demner-Fushman' in metadata and 'National Library of Medicine' in metadata,metadata
  snap('public-reflow-metadata.png')
  click('.reader-bibliography summary')
  figure=next(x for x in payload['images'] if x['kind']=='figure' and x['page']==4)
  js("document.getElementById("+json.dumps(figure['id'])+").scrollIntoView({block:'center'})")
  wait(lambda:js("(()=>{const n=document.getElementById(FIG).querySelector('img');return n&&n.complete&&n.naturalWidth>0})()".replace('FIG',json.dumps(figure['id']))),35)
  snap('public-reflow-figure.png')
  if '--reader-reflow-quality-v4' in sys.argv:
   mathid=quality['math']['id']
   js("document.getElementById("+json.dumps(mathid)+").scrollIntoView({block:'center'})")
   rendered=wait(lambda:js("(()=>{let n=document.getElementById(MATH_ID);return n&&n.querySelectorAll('.reader-inline-math .katex').length>=15?{tex:n.querySelectorAll('.reader-inline-math .katex').length,crops:n.querySelectorAll('.reader-inline-math img').length,fractions:n.querySelectorAll('.reader-inline-math .mfrac').length}:null})()".replace('MATH_ID',json.dumps(mathid))),35)
   assert rendered['fractions']>=2 and rendered['crops']==0,rendered
   snap('public-reflow-v4-formulas.png')
   js("document.getElementById("+json.dumps(table1['id'])+").scrollIntoView({block:'center'})")
   wait(lambda:js("(()=>{let n=document.getElementById(TABLE_ID);return n&&(n.querySelector('.reflow-table-scroll table')||n.querySelector('img')?.naturalWidth>0)?true:false})()".replace('TABLE_ID',json.dumps(table1['id']))),35)
   snap('public-reflow-v4-table1.png')
   if table1['structured']:
    assert js("document.getElementById(TABLE_ID).querySelector('.reflow-table-scroll').innerText.includes('Runx2')".replace('TABLE_ID',json.dumps(table1['id'])))
    click('#'+table1['id']+' .reflow-table-source')
    wait(lambda:js("document.getElementById(TABLE_ID).querySelector('img')?.naturalWidth>0".replace('TABLE_ID',json.dumps(table1['id']))),35)
    click('#'+table1['id']+' .reflow-table-source')
   table2=next(t for t in quality['tables'] if t['caption'].startswith('Table 2:'))
   assert table1['structured'] and table2['structured'],quality['tables'][:2]
   js("document.getElementById("+json.dumps(table2['id'])+").scrollIntoView({block:'center'})")
   t2=wait(lambda:js("(()=>{const n=document.getElementById(TABLE_ID)?.querySelector('table');const wrap=n?.closest('.reflow-table-scroll');return n&&wrap?{rows:n.rows.length,firstData:[...n.rows[2].cells].map(c=>c.textContent),spans:[...n.rows[0].cells].map(c=>c.colSpan),overflow:wrap.scrollWidth>wrap.clientWidth}:null})()".replace('TABLE_ID',json.dumps(table2['id']))),35)
   assert t2['rows']==19 and len(t2['firstData'])==13 and 'DeepSeek-R1' in t2['firstData'][0] and t2['firstData'][1]=='17.28' and t2['firstData'][-1]=='5.61',t2
   assert t2['spans']==[1,2,2,4,4] and t2['overflow'],t2
   snap('public-reflow-v4-table2.png')
   print('PASS formula math typeset (not screenshots), tables 1–2 including numeric cells and source toggle',rendered,flush=True)
   # On this isolated browser only, emulate a v3 cache with an existing v1
   # archive, an unchanged translated paragraph and math that was mistranslated.
   seed=js("""(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const tx=db.transaction('papers','readwrite');const store=tx.objectStore('papers');const r=await new Promise((resolve,reject)=>{const q=store.get(PAPER_ID);q.onsuccess=()=>resolve(q.result);q.onerror=reject});r.payload.text_index_version=3;r.payload.legacy_text_index={version:1,blocks:[{text:'Previous migration snapshot'}]};const math=r.payload.blocks.find(b=>b.id===MATH_ID),unchanged=r.payload.blocks.find(b=>b.kind==='para'&&b.page===1&&!b.inline_math?.length&&b.text.length>80);math.id='local-v3-qa-formula';math.translated='Old mistranslated fraction QA';math.inline_math=math.inline_math.map(m=>({...m,latex:'',fallback:true}));unchanged.id='local-v3-qa-unchanged';unchanged.translated='Existing unchanged translation QA';store.put(r);await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=reject});db.close();return true})()""".replace('PAPER_ID',json.dumps(paperid)).replace('MATH_ID',json.dumps(mathid)),True)
   assert seed
   cdp('Page.reload',{'ignoreCache':True})
   migrated=wait(lambda:js("""(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-offline');r.onsuccess=()=>resolve(r.result);r.onerror=reject});const r=await new Promise((resolve,reject)=>{const q=db.transaction('papers').objectStore('papers').get(PAPER_ID);q.onsuccess=()=>resolve(q.result);q.onerror=reject});db.close();let p=r?.payload;if(p?.text_index_version!==4)return null;return {unchanged:p.blocks.find(b=>b.id==='local-v3-qa-unchanged')?.translated,oldFormulaOnPage:p.blocks.some(b=>b.translated==='Old mistranslated fraction QA'),archived:p.legacy_text_index?.blocks?.some(b=>b.translated==='Old mistranslated fraction QA'),previousArchive:p.legacy_text_index_history?.some(x=>x.version===1)}})()""".replace('PAPER_ID',json.dumps(paperid)),True),160)
   assert migrated=={'unchanged':'Existing unchanged translation QA','oldFormulaOnPage':False,'archived':True,'previousArchive':True},migrated
   print('PASS reindex preserves unchanged translation and both old archives, rejects outdated math translation',flush=True)
   assert not errors,errors
   sys.exit(0)
  eq=next((x for x in payload['images'] if x['kind']=='equation'),None)
  if eq:
   js("document.getElementById("+json.dumps(eq['id'])+").scrollIntoView({block:'center'})")
   wait(lambda:js("(()=>{const n=document.getElementById(EQ).querySelector('img,.katex');return n&&(n.tagName!=='IMG'||(n.complete&&n.naturalWidth>0))})()".replace('EQ',json.dumps(eq['id']))),35)
   snap('public-reflow-equation.png')
  assert js("document.documentElement.scrollWidth <= innerWidth+1")
  print('PASS actual ACL public local PDF: source identical, real visual assets, bibliography collapse, reflow',flush=True)
  assert not errors,errors
  sys.exit(0)
 if '--reader-metadata-only' in sys.argv:
  online=True
  for w,h in [(360,792),(820,1180)]:
   size(w,h)
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile&p=testpaper&view=reflow'})
   wait(lambda:js("!!document.querySelector('.reader-mobile-hero .reader-bibliography')"),45)
   assert js("document.querySelector('.reader-mobile-hero h1').innerText")== 'Research reading fixture'
   assert js("document.querySelector('.hero-title-zh').innerText")=='合成论文标题'
   assert not js("!!document.querySelector('.reader-mobile-hero .hero-meta') || document.querySelector('.reader-bibliography').open")
   snap('reader-metadata-collapsed-'+str(w)+'.png')
   click('.reader-bibliography summary')
   wait(lambda:js("document.querySelector('.reader-bibliography').open"))
   meta=js("document.querySelector('.bibliography-fields').innerText")
   assert 'Test Author; Second Author' in meta and 'Fixture University' in meta and '10.5555/fixture' in meta and '2026' in meta and 'Fixture Proceedings' in meta
   assert js("document.documentElement.scrollWidth<=innerWidth+1")
   snap('reader-metadata-expanded-'+str(w)+'.png')
   click('.reader-bibliography summary')
   assert not js("document.querySelector('.reader-bibliography').open")
   print('PASS foldable bibliographic metadata',w,h)
  assert not errors,errors
  sys.exit(0)
 if '--reader-directory-only' in sys.argv:
  online=False
  size(390,844)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile'})
  wait(lambda:js("!!document.querySelector('[data-library-file-import]')"))
  upload()
  wait(lambda:js("!!document.querySelector('.mobile-reader-topbar') && !!document.querySelector('.pdf-page-frame canvas')"),90)
  assert js("(new URLSearchParams(location.search).get('p')||'').startsWith('localpdf-')")
  assert not js("!!document.querySelector('.mobile-reader-title small,.mobile-reader-page-link')")
  click('[data-reader-dock-key=outline]')
  wait(lambda:js("document.querySelectorAll('.mobile-document-outline-item').length===3"),40)
  assert js("[...document.querySelectorAll('.mobile-document-outline-item')].map(e=>[e.innerText,Number(e.dataset.outlinePage)])")==[['Introduction',1],['Methods',2],['Conclusion',3]]
  snap('local-pdf-real-directory.png')
  click('[data-outline-page="2"]')
  wait(lambda:js("""(()=>{const p=document.querySelector('.pdf-view [data-page="2"]'),v=document.querySelector('.pdf-view');return p&&v&&Math.abs(p.getBoundingClientRect().top-v.getBoundingClientRect().top)<120})()"""),20)
  click('[data-reader-dock-key=chat]')
  wait(lambda:js("!!document.querySelector('.mobile-assistant-tabs')"))
  assert js("[...document.querySelectorAll('.mobile-assistant-tabs button')].map(e=>e.dataset.readerAssistantKey)")==['chat','guide','key','lineage']
  assert not js("!!document.querySelector('.mobile-local-pages')")
  snap('local-pdf-assistant.png')
  print('PASS actual offline local PDF bookmark tree, section jump and separate guide tab')
  assert not errors,errors
  sys.exit(0)
 if '--reader-dock-only' in sys.argv:
  online=True
  def open_fixture(w,h,edition):
   size(w,h)
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition={edition}&p=testpaper'})
   wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"),60)
   time.sleep(.4)
  def check_selection(key):
   time.sleep(.42)
   assert js("document.querySelector('[data-reader-dock-key="+key+"]').getAttribute('aria-pressed')==='true'")
   assert js("""(()=>{const b=document.querySelector('[data-reader-dock-key=KEY]'),p=document.querySelector('.reader-dock-selection');const m=e=>{const r=e.getBoundingClientRect();return (r.left+r.right)/2};return Math.abs(m(b)-m(p))<2&&getComputedStyle(p).opacity==='1'})()""".replace('KEY',key))
  for name,w,h,edition,has_pen in [('phone',390,844,'mobile',False),('narrow-desktop',600,915,'desktop',False),('small-phone',320,720,'mobile',False),('tablet',1024,768,'mobile',True)]:
   open_fixture(w,h,edition)
   assert js("!!document.querySelector('.mobile-reader-topbar') && !!document.querySelector('.mobile-dock')")
   assert not js("!!document.querySelector('.mobile-reader-page-link,.mobile-reader-title small,.mobile-local-pages')")
   assert js("!!document.querySelector('.tablet-pen-tray')")==has_pen
   assert not js("!!document.querySelector('.pdf-annot-toolbar,.paper-files,[data-tour=reader-tab-files]')")
   assert js("[...document.querySelectorAll('.mobile-dock button')].map(x=>x.dataset.readerDockKey)")==['chat','outline','comments','figures']
   box=element_box('.mobile-dock')
   assert 49<=box['h']<=55 and abs(box['x']-8)<2 and abs(w-box['right']-8)<2,box
   assert js("getComputedStyle(document.querySelector('.mobile-dock')).backdropFilter.includes('blur')")
   snap('reader-dock-'+name+'.png')
   click('[data-reader-dock-key=chat]');wait(lambda:js("!!document.querySelector('.mobile-chat-slot textarea')"));wait(lambda:js("document.querySelector('.mobile-dock').dataset.assistantHidden==='true' && getComputedStyle(document.querySelector('.mobile-dock')).display==='none'"))
   js("document.querySelector('.mobile-chat-slot textarea').focus()")
   cdp('Input.insertText',{'text':'Fixture draft'})
   click('[data-reader-assistant-key=guide]')
   wait(lambda:js("document.querySelector('.mobile-sheet').dataset.panel==='guide'"))
   assert js("getComputedStyle(document.querySelector('.mobile-dock')).display==='none'")
   assert js("[...document.querySelectorAll('.mobile-assistant-tabs button')].map(e=>e.dataset.readerAssistantKey)")==['chat','guide','key','lineage']
   click('[data-reader-assistant-key=chat]')
   wait(lambda:js("document.querySelector('.mobile-chat-slot textarea').value==='Fixture draft'"))
   snap('reader-dock-'+name+'-assistant.png')
   if name=='phone':
    js("document.querySelector('.mobile-chat-slot textarea').focus()")
    size(390,480)
    wait(lambda:js("document.querySelector('.mobile-sheet').dataset.keyboardOpen==='true' && getComputedStyle(document.querySelector('.mobile-dock')).display==='none'"))
    assert js("(()=>{const r=document.querySelector('.mobile-chat-slot .send').getBoundingClientRect();return r.bottom<=visualViewport.height+2 && r.top>=0})()")
    snap('reader-dock-phone-keyboard.png')
    size(390,844)
    wait(lambda:js("document.querySelector('.mobile-dock').dataset.assistantHidden==='true' && getComputedStyle(document.querySelector('.mobile-dock')).display==='none'"))
    click('.mobile-chat-slot .model-select.is-empty')
    wait(lambda:js("!!document.querySelector('.settings-page[data-layout=compact]')"))
    wait(lambda:js("(()=>{const e=document.querySelector('.settings-page .settings-compact-back'),r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()"))
    click('.settings-page .settings-compact-back')
    wait(lambda:js("!document.querySelector('.settings-page') && document.querySelector('.mobile-chat-slot textarea').value==='Fixture draft'"))
    assert js("getComputedStyle(document.querySelector('.mobile-dock')).display==='none'")
   click('.mobile-sheet-close');wait(lambda:js("getComputedStyle(document.querySelector('.mobile-dock')).display!=='none'"))
   click('[data-reader-dock-key=outline]');check_selection('outline')
   motion=js("""(async()=>{const p=document.querySelector('.reader-dock-selection'),b=document.querySelector('[data-reader-dock-key=comments]');const mid=e=>{let r=e.getBoundingClientRect();return(r.left+r.right)/2};const start=mid(p),end=mid(b),frames=[];if(!b.contains(document.elementFromPoint(end,b.getBoundingClientRect().y+20)))return {blocked:true};b.click();const t=performance.now();await new Promise(resolve=>{function frame(){frames.push(mid(p));performance.now()-t>500?resolve():requestAnimationFrame(frame)}requestAnimationFrame(frame)});return {start,end,frames,final:mid(p)}})()""",True)
   assert not motion.get('blocked') and abs(motion['end']-motion['final'])<2 and any(motion['start']+2<m<motion['end']-2 for m in motion['frames']),motion
   check_selection('comments')
   click('[data-reader-dock-key=figures]');check_selection('figures')
   click('[data-reader-dock-key=outline]');check_selection('outline')
   assert js("document.querySelector('.mobile-sheet').dataset.panel==='outline' && !document.querySelector('.mobile-assistant-tabs')")
   snap('reader-dock-'+name+'-outline.png')
   click('[data-reader-dock-key=chat]');wait(lambda:js("getComputedStyle(document.querySelector('.mobile-dock')).display==='none'"))
   assert js("document.querySelector('.mobile-chat-slot textarea').value==='Fixture draft'")
   click('.mobile-sheet-close')
   wait(lambda:js("document.querySelector('.mobile-sheet').dataset.sheetHidden==='true'"))
   assert js("!!document.querySelector('.tablet-pen-tray')")==has_pen
   print('PASS reader dock',name,w,h,'distinct groups, sliding selection, draft, pen tray')
  open_fixture(1440,900,'desktop')
  wait(lambda:js("!!document.querySelector('.panel .tabs')"))
  assert not js("!!document.querySelector('[data-tour=reader-tab-files],.mobile-dock,.paper-files')")
  assert js("!!document.querySelector('.pdf-annot-toolbar')")
  print('PASS desktop reader resources tab removed; desktop pen tray retained')
  assert not errors,errors
  sys.exit(0)
 if '--navigation-only' in sys.argv:
  online=True
  def check_dock(active):
   wait(lambda:js("!!document.querySelector('.mobile-library-nav')"))
   time.sleep(.35)
   state=js("""(()=>{const n=document.querySelector('.mobile-library-nav'),r=n.getBoundingClientRect(),m=document.querySelector('.library-main'),b=m.getBoundingClientRect();
   return {keys:[...n.querySelectorAll('[data-nav-key]')].map(x=>x.dataset.navKey), active:n.querySelector('[aria-current=page]')?.dataset.navKey,
     top:r.top,bottom:r.bottom,width:r.width,viewport:[innerWidth,innerHeight],mainTop:b.top,
     mainPadding:parseFloat(getComputedStyle(m).paddingBottom),hasDesktop:!!document.querySelector('.library-side'),
     pageOverflow:document.documentElement.scrollWidth>innerWidth+1,
     navOverflow:n.scrollWidth>n.clientWidth+1};})()""")
   assert state['keys']==['library','notes','search','settings'] and state['active']==active,state
   assert not state['hasDesktop'] and not state['pageOverflow'] and not state['navOverflow'],state
   assert 5<=state['viewport'][1]-state['bottom']<=9 and 48<=state['bottom']-state['top']<=54,state
   assert 14<=state['viewport'][0]-state['width']<=18,state
   assert state['mainTop']<25 and state['mainPadding']>=state['viewport'][1]-state['top']-3,state
   assert js("""(()=>{const n=document.querySelector('.mobile-library-nav'),r=n.getBoundingClientRect();
     return Math.abs((r.left+r.right)/2-innerWidth/2)<2&&getComputedStyle(n).backdropFilter.includes('blur')&&parseFloat(getComputedStyle(n).borderRadius)<=20&&[...n.querySelectorAll('nav button')].every(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1)})()""")
  def nav_to(key):
   before=js("document.querySelector('.mobile-library-nav [aria-current=page]')?.dataset.navKey")
   if before!=key:
    motion=js("""(async()=>{const marker=()=>document.querySelector('.mobile-dock-selection'), mid=e=>{const r=e.getBoundingClientRect();return (r.left+r.right)/2};
      const start=mid(marker()), target=document.querySelector('[data-nav-key='+KEY+']');
      target.click(); const frames=[];const since=performance.now();let missing=0;
      await new Promise(resolve=>{const next=()=>{const p=marker();if(p)frames.push(mid(p));else missing++;if(performance.now()-since>560)resolve();else requestAnimationFrame(next)};requestAnimationFrame(next)});
      return {start,frames,missing,end:mid(document.querySelector('[data-nav-key='+KEY+']')),marker:mid(marker())}
    })()""".replace('KEY',json.dumps(key)),True)
    assert motion['missing']==0 and len(motion['frames'])>=4,(key,motion)
    start,end=motion['start'],motion['end']
    assert abs(motion['frames'][0]-start)<max(8,abs(end-start)*.35),(key,motion)
    assert abs(motion['marker']-end)<2,(key,motion)
    assert any(min(start,end)+3<x<max(start,end)-3 for x in motion['frames']),(key,motion)
   wait(lambda:js(f"document.querySelector('[data-nav-key={key}]')?.getAttribute('aria-current')==='page'"))
   check_dock(key)
  for name,w,h,edition in [('desktop-narrow',600,915,''),('desktop-small',390,844,'desktop'),('mobile',390,844,'mobile'),('mobile-small',320,720,'mobile')]:
   size(w,h)
   suffix=('?edition='+edition) if edition else '/'
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/'+suffix.lstrip('/')})
   check_dock('library')
   snap('navigation-'+name+'-library.png')
   nav_to('notes');snap('navigation-'+name+'-notes.png')
   nav_to('search');snap('navigation-'+name+'-search.png')
   nav_to('settings')
   wait(lambda:js("!!document.querySelector('.settings-compact-index')"))
   assert js("""(()=>{const b=document.querySelector('[data-nav-key=settings]'),r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()""")
   snap('navigation-'+name+'-settings.png')
   # Closing with the back button returns the marker to search.
   click('.settings-compact-index .settings-compact-back')
   wait(lambda:js("!document.querySelector('.settings-page')"))
   check_dock('search')
   nav_to('settings')
   # Direct tab switches, including the underlying current route, dismiss settings.
   nav_to('search')
   assert not js("!!document.querySelector('.settings-page')")
   nav_to('settings')
   nav_to('library')
   assert not js("!!document.querySelector('.settings-page')")
   if name=='desktop-narrow':
    rapid=js("""(async()=>{const mid=e=>{const r=e.getBoundingClientRect();return (r.left+r.right)/2};const pill=()=>document.querySelector('.mobile-dock-selection');
     document.querySelector('[data-nav-key=notes]').click();
     await new Promise(r=>setTimeout(r,105));const before=mid(pill());
     document.querySelector('[data-nav-key=search]').click();
     await new Promise(r=>requestAnimationFrame(r));const after=mid(pill());
     await new Promise(r=>setTimeout(r,480));return {before,after,end:mid(pill()),target:mid(document.querySelector('[data-nav-key=search]'))}
    })()""",True)
    assert abs(rapid['before']-rapid['after'])<18 and abs(rapid['end']-rapid['target'])<2,rapid
    nav_to('library')
    print('PASS rapid second tap keeps continuous selection position')
   if not edition or edition=='desktop':
    size(1440,900)
    wait(lambda:js("!!document.querySelector('.library-side [data-tour=nav-research]') && !!document.querySelector('.library-side [data-tour=nav-review]') && !document.querySelector('.mobile-library-nav')"))
    size(w,h);check_dock('library')
   print('PASS reading dock',name,w,h,'library/notes/search/settings, bottom bounds and desktop restoration')
  size(820,1180)
  cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile'})
  wait(lambda:js("!!document.querySelector('.mobile-library-nav')"))
  assert js("(()=>{const e=document.querySelector('.mobile-library-nav'),r=e.getBoundingClientRect();return r.left<10&&r.width<260&&r.height>500&&getComputedStyle(e).position==='relative'})()")
  assert js("(()=>{const n=document.querySelector('.mobile-library-nav'),s=n.querySelector('[data-nav-key=settings]'),a=n.getBoundingClientRect(),b=s.getBoundingClientRect(),t=n.querySelector('[data-nav-key=search]').getBoundingClientRect();return a.bottom-b.bottom<25&&a.bottom-b.bottom>=0&&b.top-t.bottom>100})()")
  print('PASS tablet retains side navigation with settings at bottom')
  size(390,844);check_dock('library')
  cdp('Emulation.setEmulatedMedia',{'features':[{'name':'prefers-reduced-motion','value':'reduce'}]})
  click('[data-nav-key=notes]')
  wait(lambda:js("document.querySelector('[data-nav-key=notes]')?.getAttribute('aria-current')==='page'"))
  assert js("getComputedStyle(document.querySelector('.mobile-dock-selection')).transitionDuration==='0s'")
  print('PASS reduced motion preference respected')
  assert not errors,errors
  sys.exit(0)
 if '--settings-layout-only' in sys.argv:
  online=True;mock_model=True
  fixture_model=dict(version=2,models=[dict(id='fixture-reader',kind='answer',label='DeepSeek V4.1 Flash',baseUrl='http://127.0.0.1:9999/v1',model='deepseek-flash',apiKey='fixture-test-key-not-real',provider='custom',keyUrl='https://example.invalid')],active=dict(answer='fixture-reader',vision=''))
  cdp('Page.addScriptToEvaluateOnNewDocument',{'source':"localStorage.setItem('paperead.models',"+json.dumps(json.dumps(fixture_model))+")"})
  def verify_layout(label):
   problems=js("""(()=>{
    const m=document.querySelector('.settings-main'),body=m?.querySelector(':scope > .modal-body');
    if(!m||!body)return ['missing body'];
    const r=m.getBoundingClientRect(),items=[...body.querySelectorAll('button:not([hidden]),select,.reading-stepper,.reading-segment,.storage-path-row,.model-row')];
    return [
     ...(r.left<-1||r.right>innerWidth+1?['main outside viewport '+r.left+'/'+r.right]:[]),
     ...(body.scrollWidth>body.clientWidth+1?['body overflow '+body.scrollWidth+'/'+body.clientWidth]:[]),
     ...items.filter(e=>e.getClientRects().length&&e.getBoundingClientRect().width>0&&(e.getBoundingClientRect().left<r.left-1||e.getBoundingClientRect().right>r.right+1)).map(e=>e.className+' outside main'),
     ...[...body.querySelectorAll('.model-active-actions .btn,.model-row-actions .link-btn,.storage-path-row>.btn,.reading-segment button')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className+' clipped '+e.innerText)
    ];})()""")
   assert not problems,(label,problems)
  for name,w,h,edition in [('small',320,720,'mobile'),('phone',390,844,'mobile'),('wide-phone',600,915,'desktop'),('tablet',820,1180,'mobile'),('wide-tablet',1024,768,'desktop')]:
   size(w,h)
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition={edition}'})
   if edition=='desktop':
    wait(lambda:js("!!document.querySelector('[data-tour=settings-entry]')"),60)
    click('[data-tour=settings-entry]')
   else:
    wait(lambda:js("!!document.querySelector('.mobile-library-nav')"),60)
    clicktext('.mobile-library-nav nav button','设置')
   compact=w<=760
   menu='.settings-compact-index' if compact else '.settings-sidebar'
   wait(lambda:js(f"!!document.querySelector('{menu} [data-category=models]')"))
   def goto(category):
    if compact and js("!!document.querySelector('.settings-main .settings-compact-back')"):
     click('.settings-main .settings-compact-back')
     wait(lambda:js("!!document.querySelector('.settings-compact-index')"))
    click(f'{menu} [data-category={category}]')
    wait(lambda:js(f"!!document.querySelector('.settings-main[data-settings-tab={category}]')"))
    time.sleep(.35) # Capture and measure only after the settings transition settles.
   goto('models')
   wait(lambda:js("!!document.querySelector('.model-active-actions') && !!document.querySelector('.model-row-actions')"))
   verify_layout(name+' models')
   sizes=js("""(()=>{const rect=s=>document.querySelector(s).getBoundingClientRect();
   return {actions:rect('.model-active-actions').width,body:rect('.model-active-body').width,
     rowActions:rect('.model-row-actions').width,row:rect('.model-row').width,
     sameLine:rect('.model-active-actions').top<rect('.model-active-main').bottom,
     savedSameLine:rect('.model-row-actions').top<rect('.model-pick').bottom}})()""")
   assert sizes['actions']<sizes['body']*.75 and sizes['rowActions']<sizes['row']*.8,(name,sizes)
   if w>=600:assert sizes['sameLine'] and sizes['savedSameLine'],(name,sizes)
   snap('settings-layout-'+name+'-models.png')
   if name=='phone':
    click('[data-model-section=saved] .section-head .btn')
    wait(lambda:js("!!document.querySelector('.model-editor')"))
    size(w,440);time.sleep(.3)
    assert js("(()=>{const e=document.querySelector('.settings-editor-actions');return !!e&&e.getBoundingClientRect().bottom<=innerHeight+1&&e.scrollWidth<=e.clientWidth+1})()")
    size(w,h);time.sleep(.3)
    click('.settings-main .settings-compact-back')
    wait(lambda:js("!!document.querySelector('.model-active-actions')"))
   goto('reading')
   wait(lambda:js("!!document.querySelector('.reading-row .reading-stepper')"))
   verify_layout(name+' reading')
   rows=js("""(()=>[...document.querySelectorAll('.reading-row')].map(row=>{
    const control=row.querySelector(':scope > .reading-stepper,:scope > .reading-select,:scope > .reading-segment,:scope > .switch'), title=row.querySelector('.reading-row-label>b');
    if(!control||!title)return null;
    const c=control.getBoundingClientRect(),t=title.getBoundingClientRect(),r=row.getBoundingClientRect();
    return {kind:control.className,controlWidth:c.width,rowWidth:r.width,gap:r.right-c.right,sameLine:c.top<t.bottom&&c.bottom>t.top};
   }).filter(Boolean))()""")
   assert rows and all(x['gap']>=-1 for x in rows),(name,rows)
   assert all(x['controlWidth']<x['rowWidth']*.85 for x in rows if 'reading-segment' not in x['kind']),(name,rows)
   assert all(x['sameLine'] for x in rows if not ('reading-segment' in x['kind'] and w<=320)),(name,rows)
   js("document.querySelector('#reader-font-source').scrollIntoView({block:'center'})")
   time.sleep(.2);snap('settings-layout-'+name+'-reading.png')
   goto('scholar')
   wait(lambda:js("!!document.querySelector('.scholar-card')"))
   verify_layout(name+' scholar')
   goto('sync')
   wait(lambda:js("!!document.querySelector('.file-sync-target-grid')"))
   verify_layout(name+' sync')
   click('[data-settings-section=connection]')
   wait(lambda:js("!!document.querySelector('.mobile-server-panel,.plugin-settings')"))
   verify_layout(name+' connection')
   goto('storage')
   if edition=='desktop':
    wait(lambda:js("document.querySelector('.storage-path-value code')?.title.includes('paperead')"))
    verify_layout(name+' storage')
    path_layout=js("""(()=>{const x=document.querySelector('.storage-path-row'),p=x.querySelector('.storage-path-value').getBoundingClientRect(),b=x.querySelector('button').getBoundingClientRect();
     return {sameLine:p.top<b.bottom&&p.bottom>b.top,button:b.width,row:x.clientWidth,buttonRight:b.right};})()""")
    assert path_layout['sameLine'] and path_layout['button']<path_layout['row']*.6,(name,path_layout)
    snap('settings-layout-'+name+'-storage.png')
    click('[data-settings-advanced] summary')
    wait(lambda:js("!!document.querySelector('.toolchain-panel')"))
    verify_layout(name+' dependencies')
   else:
    wait(lambda:js("!!document.querySelector('.settings-storage .general-section')"))
    verify_layout(name+' offline storage')
    snap('settings-layout-'+name+'-storage.png')
   goto('about')
   wait(lambda:js("!!document.querySelector('.update-panel')"))
   verify_layout(name+' version')
   click('[data-settings-section=feedback]')
   wait(lambda:js("!!document.querySelector('.feedback-composer')"))
   verify_layout(name+' feedback')
   click('[data-settings-section=support]')
   wait(lambda:js("!!document.querySelector('.reward-panel')"))
   verify_layout(name+' support')
   print('PASS settings responsive layout',name,w,h,'models, reading, scholar, sync, storage, dependencies, about')
  assert not errors,errors
  sys.exit(0)
 if '--feedback-only' in sys.argv:
  image_fixture=run/'feedback-fixture.png'
  with fitz.open(pdf) as fixture_doc:
   fixture_doc[0].get_pixmap(matrix=fitz.Matrix(.4,.4)).save(image_fixture)
  for name,w,h,edition in [('phone',390,844,'mobile'),('tablet',820,1180,'mobile'),('desktop',1280,900,'desktop')]:
   if edition=='mobile':size(w,h)
   else:
    online=True
    cdp('Emulation.setDeviceMetricsOverride',{'width':w,'height':h,'deviceScaleFactor':1,'mobile':False})
    cdp('Emulation.setTouchEmulationEnabled',{'enabled':False})
   cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition={edition}'})
   if edition=='mobile':
    wait(lambda:js("!!document.querySelector('.mobile-library-nav')"),60)
    clicktext('.mobile-library-nav nav button','设置')
   else:
    wait(lambda:js("!!document.querySelector('.library-settings')"),60)
    click('.library-settings')
   menu='.settings-compact-index' if name=='phone' else '.settings-sidebar'
   wait(lambda:js(f"!!document.querySelector('{menu} [data-category=about]')"))
   click(f'{menu} [data-category=about]')
   wait(lambda:js("!!document.querySelector('[data-settings-section=feedback]')"))
   click('[data-settings-section=feedback]')
   wait(lambda:js("!!document.querySelector('.feedback-composer') && !document.querySelector('.feedback-submit').disabled"))
   assert js("!!document.querySelector('.feedback-composer .feedback-title') && !!document.querySelector('.feedback-composer textarea') && !!document.querySelector('.feedback-composer .feedback-attach') && !document.querySelector('.feedback-drop')")
   js("document.querySelector('.feedback-title').focus()")
   cdp('Input.insertText',{'text':'Feedback composer test'})
   js("document.querySelector('.feedback-composer textarea').focus()")
   cdp('Input.insertText',{'text':'Test feedback text with images'})
   root_node=cdp('DOM.getDocument')['root']['nodeId']
   node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'.feedback-composer input[type=file]'})['nodeId']
   cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(image_fixture)]})
   wait(lambda:js("document.querySelectorAll('.feedback-composer .feedback-shot').length===1"))
   # Exercise paste and drag-and-drop in the actual composer with generated, non-private screenshots.
   for event in ('paste','drop'):
    assert js("""(async()=>{const c=document.createElement('canvas');c.width=200;c.height=120;
     const x=c.getContext('2d');x.fillStyle='#eaf2ff';x.fillRect(0,0,200,120);x.fillStyle='#20518a';x.fillText('Fixture',20,50);
     const blob=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'fixture.png',{type:'image/png'}));
     const target=document.querySelector('.feedback-composer textarea');
     target.dispatchEvent(EVENT==='paste'?new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}):new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
     return true})()""".replace('EVENT',json.dumps(event)),True)
   wait(lambda:js("document.querySelectorAll('.feedback-composer .feedback-shot').length===3"))
   assert js("document.querySelector('.feedback-attach-count').innerText")== '3/6'
   assert js("document.querySelector('.feedback-composer textarea').value")=='Test feedback text with images'
   assert js("(()=>{const e=document.querySelector('.feedback-composer'),r=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+1&&r.left>=0&&r.right<=innerWidth+1&&[...document.querySelectorAll('.feedback-shot')].every(x=>e.contains(x))})()")
   assert not js("document.body.innerText.includes('fixture.png:')")
   snap('feedback-composer-'+name+'.png')
   click('.feedback-shot button')
   wait(lambda:js("document.querySelectorAll('.feedback-composer .feedback-shot').length===2"))
   click('.feedback-submit')
   wait(lambda:js("document.querySelector('.feedback-result')?.innerText.includes('fixture-queued-123')"))
   req_body=js("window.__feedbackOfficialRequests")[0]
   assert req_body['title']=='Feedback composer test' and req_body['body']=='Test feedback text with images' and len(req_body['images'])==2
   assert all(i['data'].startswith('data:image/png;base64,') for i in req_body['images'])
   assert js("!document.querySelector('.feedback-shot') && document.querySelector('.feedback-composer textarea').value===''")
   assert not feedback_personal_requests
   print('PASS unified feedback composer',name,'file picker, paste, drop, remove, mock submit, no overflow')
  assert not errors, errors
  sys.exit(0)
 url=f'http://127.0.0.1:{port}/?edition=mobile'
 size(390,844)
 cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('.mobile-library-nav') && !!document.querySelector('.mobile-home-grid')"),60)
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
 wait(lambda:js("!!document.querySelector('.mobile-new-folder,.mobile-library-start-folder')"))
 print('PASS mobile notes bottom nav without folder entry')
 # All mobile settings categories use full-height drill-in pages, not a
 # scaled desktop panel, and model editor stays reachable with keyboard.
 clicktext('.mobile-library-nav nav button','设置')
 wait(lambda:js("!!document.querySelector('.settings-compact-index [data-category=models]')"))
 def assert_settings_icons(selector,desktop=False):
  icons=js("[...document.querySelectorAll("+json.dumps(selector)+")].map(el=>[el.dataset.category,el.querySelector('svg.lucide')?.getAttribute('class')||''])")
  expected={'models':'cpu','reading':'book-open-text','scholar':'file-search','sync':'folder-sync','storage':'database','about':'life-buoy'}
  if desktop:expected.update({'review':'layout-template'})
  assert len(icons)==len(expected),icons
  assert all('lucide-'+expected[k] in c.split() for k,c in icons),icons
  backgrounds=js("[...document.querySelectorAll("+json.dumps(selector)+")].map(el=>getComputedStyle(el.querySelector('.settings-index-icon')||el.querySelector('svg.lucide')).backgroundColor)")
  assert all(c=='rgb(255, 255, 255)' for c in backgrounds),backgrounds
 assert_settings_icons('.settings-compact-index [data-category]')
 time.sleep(.45);snap('phone-settings-index.png')
 for category in ('reading','scholar','sync','storage','about'):
  click('.settings-compact-index [data-category='+category+']')
  wait(lambda:js("!!document.querySelector('.settings-main[data-settings-tab="+category+"]')"))
  wait(lambda:js("(()=>{const r=document.querySelector('.settings-main').getBoundingClientRect();return r.left>=-1 && r.right<=391})()"))
  bounds=js("(()=>{const e=document.querySelector('.settings-main');const r=e.getBoundingClientRect();return {left:r.left,right:r.right,scroll:e.scrollWidth,width:e.clientWidth}})()")
  assert bounds['left']>=-1 and bounds['right']<=391 and bounds['scroll']<=bounds['width']+3,(category,bounds)
  if category=='reading':
   assert js("[...document.querySelectorAll('.settings-reading .reading-card h3')].map(n=>n.textContent)")==['默认阅读方式','翻译设置','字体与字号','智能阅读']
   assert js("!!document.querySelector('#reader-font-source') && !!document.querySelector('#reader-font-target') && !!document.querySelector('#target-lang') && document.querySelectorAll('.reading-preview').length===1")
  elif category=='scholar':
   assert js("!!document.querySelector('#s2-api-key') && !!document.querySelector('#core-api-key')")
  elif category=='sync':
   assert js("!!document.querySelector('.file-sync-target-grid') && document.querySelector('.file-sync-settings').innerText.includes('从电脑导入')")
   clicktext('.file-sync-settings button','导入或连接电脑')
   wait(lambda:js("!!document.querySelector('.sync-modal--phone')"))
   click('.sync-modal--phone button[title=关闭]')
   wait(lambda:js("!document.querySelector('.sync-modal--phone')"))
   click('[data-settings-section=connection]')
   wait(lambda:js("!!document.querySelector('.mobile-server-panel')"))
   click('[data-settings-section=files]')
   wait(lambda:js("!!document.querySelector('.file-sync-settings')"))
  elif category=='storage':
   assert js("!!document.querySelector('.settings-storage') && document.querySelector('.settings-storage').innerText.includes('本机离线库') && !document.querySelector('.update-panel,.mobile-server-panel')")
  elif category=='about':
   assert js("!!document.querySelector('.update-panel')")
   click('[data-settings-section=feedback]')
   wait(lambda:js("!!document.querySelector('.feedback-panel') && !document.querySelector('.feedback-submit').disabled"))
   assert js("document.querySelector('[data-feedback-channel=official]').dataset.active==='true' && !document.querySelector('.feedback-token') && !document.querySelector('.feedback-panel').innerText.includes('内置提交令牌')")
   js("document.querySelector('.feedback-title').focus()")
   cdp('Input.insertText',{'text':'Mock official feedback'})
   click('.feedback-submit')
   wait(lambda:js("document.querySelector('.feedback-result')?.innerText.includes('fixture-queued-123')"))
   request=js("window.__feedbackOfficialRequests")[0]; assert len(request.pop('request_id'))==36; assert request=={'title':'Mock official feedback','body':'','images':[]}
   assert not feedback_personal_requests
   click('[data-feedback-channel=personal]')
   wait(lambda:js("document.querySelector('[data-feedback-channel=personal]').dataset.active==='true' && !document.querySelector('.feedback-submit').disabled"))
   assert js("!!document.querySelector('.feedback-token') && !document.querySelector('.feedback-token').open")
   js("document.querySelector('.feedback-title').focus()")
   cdp('Input.insertText',{'text':'Mock personal feedback'})
   click('.feedback-submit')
   wait(lambda:js("document.querySelector('.feedback-result')?.innerText.includes('FIXTUREPERSONAL')"))
   assert feedback_personal_requests==[{'title':'Mock personal feedback','body':'','images':[]}]
   assert js("window.__feedbackOfficialRequests.length")==1
   print('PASS independent official and personal feedback identities; no real submission')
   click('[data-settings-section=support]')
   wait(lambda:js("!!document.querySelector('.reward-panel')"))
   click('[data-settings-section=version]')
   wait(lambda:js("!!document.querySelector('.update-panel')"))
  time.sleep(.45);snap('phone-settings-'+category+'.png')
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

 click('.mobile-new-folder,.mobile-library-start-folder')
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
 # Actual chapter jump (not a page-counter grid) and pinch zoom.
 assert not js("!!document.querySelector('.mobile-reader-page-link,.mobile-reader-title small')")
 click('[data-reader-dock-key=outline]')
 wait(lambda:js("!!document.querySelector('[data-outline-page=\\\"2\\\"]')"))
 assert js("[...document.querySelectorAll('.mobile-document-outline-item')].map(e=>e.innerText)") == ['Introduction','Methods','Conclusion']
 click('[data-outline-page="2"]')
 wait(lambda:js("(()=>{const p=document.querySelector('.pdf-view [data-page=\\\"2\\\"]');const v=document.querySelector('.pdf-view');if(!p||!v)return false;return Math.abs(p.getBoundingClientRect().top-v.getBoundingClientRect().top)<100})()"))
 # two actual touch points grow apart: pinch changes PDF zoom, not device scale.
 touch('touchStart',[(100,350),(200,350)])
 for i in range(1,6):touch('touchMove',[(100-i*5,350),(200+i*5,350)])
 touch('touchEnd',[])
 wait(lambda:js("document.querySelector('.pdf-zoom-value').innerText!=='100%'"))
 snap('phone-pinch.png')
 # Intelligent reading drawer keeps the real chat composer and draft across tabs.
 click('[data-reader-dock-key=chat]')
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
 click('[data-reader-assistant-key=guide]')
 wait(lambda:js("document.querySelector('.mobile-sheet').dataset.panel==='guide' && document.querySelector('.mobile-chat-slot').hidden"))
 click('[data-reader-assistant-key=chat]')
 wait(lambda:js("document.querySelector('.mobile-chat-slot textarea').value==='Fixture reading question'"))
 click('.mobile-sheet-close')
 wait(lambda:js("document.querySelector('.mobile-sheet').dataset.sheetHidden==='true'"))
 click('[data-reader-dock-key=chat]')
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
 assert_settings_icons('.settings-sidebar [data-category]')
 click('.settings-sidebar [data-category=reading]')
 wait(lambda:js("!!document.querySelector('.settings-main[data-settings-tab=reading]')"))
 time.sleep(.45);snap('tablet-settings-reading.png')
 click('.settings-main [aria-label="返回主界面"]')
 wait(lambda:js("!document.querySelector('.settings-page[role=dialog]')"))

 # Verify the real mobile local-file reading UI can use a paired/same-origin
 # stored model reference; the mock supplies SSE, not a real paid provider.
 online=True;mock_model=True
 size(390,844)
 cdp('Page.navigate',{'url':url+'&p='+paperid})
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && [...document.querySelectorAll('.mobile-reader-modes button')].some(e=>e.textContent.includes('重排翻译'))"),50)
 click('[data-reader-dock-key=chat]')
 wait(lambda:js("document.querySelector('.mobile-chat-slot .model-select')?.innerText.includes('Fixture AI')"))
 js("document.querySelector('.mobile-chat-slot textarea').focus()")
 cdp('Input.insertText',{'text':'What is this synthetic PDF about?'})
 wait(lambda:js("!document.querySelector('.mobile-chat-slot .send').disabled"))
 click('.mobile-chat-slot .send')
 wait(lambda:js("document.querySelector('.mobile-chat-slot .turn-text')?.innerText.includes('Fixture local AI answer is complete')"),30)
 assert any('PAPEREAD MOBILE STUDY FIXTURE' in item['messages'][-1]['content'] for item in ai_requests if 'messages' in item)
 snap('phone-ai-answer.png')
 click('[data-reader-assistant-key=guide]')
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
 click('.tablet-reading-mode-handle')
 clicktext('.mobile-reader-modes button','PDF 翻译')
 wait(lambda:js("!!document.querySelector('.dual-pane-pdf canvas') && !!document.querySelector('.dual-pane-zh canvas')"),40)
 snap('tablet-dual.png')
 assert js("!!document.querySelector('.tablet-pen-tray')")
 assert js("document.querySelectorAll('.pdf-pane-zoom .pdf-zoom-step').length===0")
 assert js("[...document.querySelectorAll('.pdf-pane-zoom')].every(n=>n.getBoundingClientRect().width<60 && !n.querySelector('.pdf-pane-page'))")
 click('[data-reader-dock-key=chat]')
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
 assert js("document.querySelector('.library-settings').innerText.trim()")== '设置'
 click('.library-settings')
 wait(lambda:js("!!document.querySelector('.settings-sidebar [data-category=models]')"))
 assert_settings_icons('.settings-sidebar [data-category]',desktop=True)
 time.sleep(.45);snap('desktop-settings-icons.png')
 assert js("[...document.querySelectorAll('.settings-nav-group h2')].map(el=>el.textContent)")==['阅读体验','文献管理','应用']
 click('.settings-sidebar [data-category=sync]')
 wait(lambda:js("!!document.querySelector('.file-sync-settings')"))
 click('[data-settings-section=connection]')
 wait(lambda:js("!!document.querySelector('.plugin-settings')"))
 time.sleep(.45);snap('desktop-settings-plugin.png')
 click('.settings-sidebar [data-category=storage]')
 wait(lambda:js("!!document.querySelector('.storage-path-panel')"))
 assert js("!document.querySelector('[data-settings-advanced]').open && !document.querySelector('.update-panel,.mobile-server-panel,.toolchain-panel')")
 click('[data-settings-advanced] summary')
 wait(lambda:js("document.querySelector('[data-settings-advanced]').open && !!document.querySelector('.toolchain-panel') && document.querySelector('.toolchain-panel').innerText.includes('运行依赖')"))
 click('[data-settings-advanced] summary')
 time.sleep(.45);snap('desktop-settings-storage.png')
 click('.settings-sidebar [data-category=review]')
 wait(lambda:js("!!document.querySelector('.settings-main[data-settings-tab=review] .model-tabs')"))
 click('.settings-sidebar [data-category=about]')
 wait(lambda:js("!!document.querySelector('.update-panel')"))
 click('[data-settings-section=feedback]')
 wait(lambda:js("!!document.querySelector('.feedback-panel')"))
 click('[data-settings-section=support]')
 wait(lambda:js("!!document.querySelector('.reward-panel')"))
 print('PASS grouped settings, sync and connection, storage and advanced, about/support on mobile and desktop')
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
