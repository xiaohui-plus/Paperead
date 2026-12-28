
import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket,fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'mobile-library-drag-test';run.mkdir(parents=True,exist_ok=True)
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

 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*']})
 url=f'http://127.0.0.1:{port}/?edition=mobile'
 size(360,792);cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('.mobile-library-start-folder') && !!document.querySelector('.library-main')"))
 assert not js("!!document.querySelector('.mobile-folder-trigger') || !!document.querySelector('.library-notice')")
 assert js("!document.querySelector('.workspace-library-heading p') && !document.querySelector('.library-search')")
 files=[]
 for i in range(3):
  f=run/f'fixture-{i}.pdf';d=fitz.open();page=d.new_page();page.insert_text((70,80),f'Mobile grid paper {i}',fontsize=18);d.set_metadata({'title':f'Mobile grid paper {i}'});d.save(f);d.close();files.append(str(f))
 root_node=cdp('DOM.getDocument')['root']['nodeId'];node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[type=file][data-library-file-import]'})['nodeId']
 cdp('DOM.setFileInputFiles',{'nodeId':node,'files':files})
 wait(lambda:js("document.querySelectorAll('.mobile-home-grid .paper-card[data-paper-id]').length===3"),60)
 js("document.querySelector('[aria-label=\"网格\"]').click()")
 wait(lambda:js("!!document.querySelector('.mobile-home-grid:not(.is-list)')"))
 assert js("getComputedStyle(document.querySelector('.mobile-home-grid')).gridTemplateColumns.split(' ').length===3 && !!document.querySelector('.mobile-library-grid-heading .library-toolbar')")
 time.sleep(.4)
 def ids(scope=''):
  return js("[...document.querySelectorAll('[data-mobile-scope='+JSON.stringify("+json.dumps(scope)+")+'] .paper-card[data-paper-id]')].map(n=>n.dataset.paperId)")
 def box(id):
  return js("(()=>{const n=document.querySelector('[data-mobile-entry='+JSON.stringify("+json.dumps(id)+")+']');const r=n.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()")
 def pt(id,rx=.5,ry=.42):
  b=box(id);return (round(b['x']+rx*b['w']),round(b['y']+ry*b['h']))
 def start(id):
  touch('touchStart',[pt(id)]);time.sleep(.43)
  wait(lambda:js("!!document.querySelector('.mobile-library-drag-ghost')"),4)
 def dest(point,hold=.55):
  touch('touchMove',[point]);time.sleep(hold)
 def end():touch('touchEnd',[]);time.sleep(.6)
 first,second,third=ids()
 print('initial ids',ids(),'boxes',[box(i) for i in ids()])
 assert len({round(box(i)['y']) for i in ids()})==1, 'three columns must fit the real handset width'
 assert js("document.querySelector('.library-main').scrollWidth===document.querySelector('.library-main').clientWidth")
 snap('root-3-papers.png')
 for w,h in ((320,640),(390,844)):
  size(w,h);time.sleep(.2);assert js("getComputedStyle(document.querySelector('.mobile-home-grid')).gridTemplateColumns.split(' ').length===3")
  assert js("document.querySelector('.library-main').scrollWidth===document.querySelector('.library-main').clientWidth")
 size(360,792);time.sleep(.25)
 # Edge reorder, not merge. Reorder must survive reload.
 start(second);dest(pt(first,.08,.42),.28);end()
 wait(lambda:ids()[0]==second)
 cdp('Page.reload');wait(lambda:len(ids())==3);assert ids()[0]==second
 time.sleep(.25)
 # Hover center for a genuine preview; release creates a folder and opens it.
 start(second);dest(pt(first),.56)
 wait(lambda:js("!!document.querySelector('.mobile-merge-preview')"),5)
 snap('merge-hover.png');end()
 wait(lambda:js("!!document.querySelector('.mobile-folder-preview-overlay:not([data-held=true])') && document.querySelectorAll('.mobile-folder-preview-panel .paper-card[data-paper-id]').length===2"))
 folder_id=js("document.querySelector('.mobile-folder-tile').parentElement.dataset.mobileEntry")
 assert set(ids(folder_id))=={first,second}
 snap('folder-open.png')
 click('.mobile-folder-preview-header [aria-label="返回未归档文献"]');time.sleep(.3)
 assert ids()==[third]
 # Folder card same dimensions and first in grid.
 b1,b2=box(folder_id),box(third);assert abs(b1['w']-b2['w'])<2 and abs(b1['h']-b2['h'])<3,(b1,b2)
 assert js("!!document.querySelector('.mobile-folder-tile:not(.paper-card) .mobile-folder-cover') && getComputedStyle(document.querySelector('.mobile-folder-tile')).backgroundColor==='rgba(0, 0, 0, 0)'")
 snap('folder-and-paper.png')
 # Spring open an existing folder, drop the third paper inside.
 start(third);dest(pt(folder_id),.95)
 wait(lambda:js("!!document.querySelector('.mobile-folder-preview-overlay:not([data-held=true])')"))
 end();wait(lambda:len(ids(folder_id))==3)
 # Drag out to empty space, don't delete anything.
 time.sleep(.3);start(first);dest((195,35),.55)
 wait(lambda:js("!document.querySelector('.mobile-folder-preview-overlay:not([data-held=true])')"))
 end();wait(lambda:first in ids())
 assert not js("!!document.querySelector('.mobile-library-drag-ghost')")
 # Reload verifies stored membership and ordering.
 cdp('Page.reload');wait(lambda:first in ids());click('.mobile-folder-tile');wait(lambda:len(ids(folder_id))==2)
 assert set(ids(folder_id))=={second,third}
 # cancelled gesture never changes membership
 # Wait for the actual 310ms folder opening/FLIP animations to settle;
 # testing a fixed 300ms delay occasionally uses the moving overlay geometry.
 wait(lambda:js("[...document.querySelectorAll('.mobile-folder-preview-panel,.mobile-folder-preview-panel [data-mobile-entry]')].every(n=>n.getAnimations().every(a=>a.playState!=='running'))"),5)
 start(second);dest((195,35),.4);touch('touchCancel',[]);time.sleep(.6)
 wait(lambda:len(ids(folder_id))==2);assert set(ids(folder_id))=={second,third}
 assert not js("!!document.querySelector('.mobile-library-drag-ghost')")
 assert not errors,errors
 print('PASS phone touch reorder, hover preview, merge, folder spring open, drag out, cancellation, reload persistence, equal card size')
 size(1024,768);time.sleep(.5);snap('tablet-folder.png')
 assert not js("!!document.querySelector('.mobile-tablet-folders')")
 print('PASS tablet navigation and folder preview')
 click('.mobile-folder-preview-header [aria-label="返回未归档文献"]');time.sleep(.35)
 click('.mobile-new-folder');wait(lambda:js("!!document.querySelector('.mobile-library-edit input')"))
 cdp('Input.insertText',{'text':'Extra folder'})
 js("document.querySelector('.mobile-library-edit form').requestSubmit()")
 wait(lambda:js("document.querySelectorAll('.mobile-folder-tile').length===2"))
 time.sleep(.3)
 folder_ids=js("[...document.querySelectorAll('.mobile-folder-tile')].map(n=>n.parentElement.dataset.mobileEntry)")
 assert folder_ids[0]==folder_id
 start(folder_ids[1]);dest(pt(folder_ids[0],.08,.42),.3);end()
 wait(lambda:js("document.querySelector('.mobile-folder-tile').parentElement.dataset.mobileEntry")==folder_ids[1])
 assert not js("document.querySelector('.mobile-folder-tile').classList.contains('paper-card')")
 snap('tablet-folder-order.png')
 print('PASS standalone folder design, pinned folder reorder')
 # A shelf of folders should show three on a 360px native viewport, not two.
 size(360,792);time.sleep(.35)
 for index,name in enumerate(['科研资料','课程笔记','阅读清单','计算机视觉'],3):
  click('.mobile-new-folder');wait(lambda:js("!!document.querySelector('.mobile-library-edit input')"))
  cdp('Input.insertText',{'text':name});js("document.querySelector('.mobile-library-edit form').requestSubmit()")
  wait(lambda:js("document.querySelectorAll('.mobile-folder-tile').length==="+str(index)))
  time.sleep(.2)
 time.sleep(3)
 geometry=js("[...document.querySelectorAll('.mobile-home-grid .mobile-folder-tile')].map(n=>({x:Math.round(n.getBoundingClientRect().x),y:Math.round(n.getBoundingClientRect().y),w:n.getBoundingClientRect().width}))")
 assert len(geometry)==6 and len({a['y'] for a in geometry[:3]})==1 and len({a['x'] for a in geometry[:3]})==3,geometry
 assert js("document.querySelector('.library-main').scrollWidth===document.querySelector('.library-main').clientWidth")
 assert abs(box(first)['h']-box(folder_ids[0])['h'])<=15,(box(first),box(folder_ids[0]))
 snap('phone-three-columns-folders.png')
 print('PASS physical-size phone grid contains six folders, three across',geometry)

finally:
 try:ws.close()
 except:pass
 browser.terminate();server.shutdown()
