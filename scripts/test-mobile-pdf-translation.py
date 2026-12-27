
import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket,fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'mobile-pdf-translation-test';run.mkdir(parents=True,exist_ok=True)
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
translation_jobs={}
translation_posts=[]
translation_gets=[]
translation_deletes=[]
complete=False
translated=run/'translated-test.pdf'
doc=fitz.open()
for i in range(3):
 p=doc.new_page(width=595,height=842);p.insert_text((65,90),f'TRANSLATED LAYOUT FIXTURE PAGE {i+1}',fontsize=19)
doc.save(translated);doc.close()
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
  if path.startswith('/api/mobile/pdf-translate'):
   assert self.headers.get('X-Paperead-Local-Action')=='pdf-translate'
   if path=='/api/mobile/pdf-translate':
    if self.command=='GET':return self.send_json(dict(ready=True,max_bytes=26214400,max_pages=80))
    assert self.command=='POST'
    raw=self.rfile.read(int(self.headers.get('Content-Length','0')))
    assert raw==pdf.read_bytes() and self.headers.get('Content-Type')=='application/pdf'
    assert 'api_key' not in self.path and 'token=' not in self.path
    jid=self.headers.get('X-Paperead-Request-Id');token=self.headers.get('X-Paperead-Job-Token')
    assert len(jid)==32 and len(token)==64
    translation_posts.append(jid)
    translation_jobs[jid]={'id':jid,'status':'running','stage':'translation','current':2,'total':4,'secret':token}
    return self.send_json({k:v for k,v in translation_jobs[jid].items() if k!='secret'})
   jid=path.split('/')[4];j=translation_jobs.get(jid)
   if not j:return self.send_json({},404)
   assert self.headers.get('X-Paperead-Job-Token')==j['secret'] and 'token=' not in self.path
   if self.command=='DELETE':
    translation_deletes.append(jid);j['status']='canceled';return self.send_json({k:v for k,v in j.items() if k!='secret'})
   if path.endswith('/pdf'):
    assert j['status']=='ready'
    body=translated.read_bytes();self.send_response(200);self.send_header('Content-Type','application/pdf');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
   translation_gets.append(jid)
   if complete and j['status']=='running':j.update(status='ready',current=4)
   return self.send_json({k:v for k,v in j.items() if k!='secret'})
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
api_port=port
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
config=root/'web'/('.tmp-pdf-translation-'+uuid.uuid4().hex[:8]+'.config.mjs')
config.write_text("import {defineConfig} from 'vite';import react from '@vitejs/plugin-react';export default defineConfig({plugins:[react()],server:{host:'127.0.0.1',hmr:false,proxy:{'/api':'http://127.0.0.1:"+str(api_port)+"'}}})",encoding='utf-8')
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

 size(390,844)
 cdp('Page.navigate',{'url':f'http://127.0.0.1:{port}/?edition=mobile'})
 wait(lambda:js("!!document.querySelector('[data-library-file-import]')"),60)
 upload()
 wait(lambda:js("(new URLSearchParams(location.search).get('p')||'').startsWith('localpdf-') && !!document.querySelector('.pdf-page-frame canvas')"),90)
 paperid=js("new URLSearchParams(location.search).get('p')")
 assert not translation_posts
 clicktext('.mobile-reader-modes button','PDF 翻译')
 try:wait(lambda:js("document.querySelector('.mobile-pdf-translation-panel')?.dataset.phase==='prompt'"),30)
 except Exception:
  print('DEBUG',js("({url:location.href,phase:document.querySelector('.mobile-pdf-translation-panel')?.dataset.phase,text:document.body.innerText.slice(0,1500)})"),requests[-20:],errors[-2:]);raise
 assert not translation_posts,'entering translation view uploaded before confirmation'
 clicktext('.mobile-pdf-translation-panel button','开始电脑翻译')
 wait(lambda:js("document.querySelector('.mobile-pdf-translation-panel')?.dataset.phase==='running'"),45)
 assert len(translation_posts)==1
 snap('server-translation-running.png')
 clicktext('.mobile-pdf-translation-panel button','取消任务')
 wait(lambda:js("document.querySelector('.mobile-pdf-translation-panel')?.dataset.phase==='canceled'"),30)
 assert len(translation_deletes)==1
 clicktext('.mobile-pdf-translation-panel button','开始电脑翻译')
 wait(lambda:len(translation_posts)==2,30)
 wait(lambda:js("document.querySelector('.mobile-pdf-translation-panel')?.dataset.phase==='running'"),30)
 # Simulate process loss of session-only state: the durable, local-only job
 # capability survives; reopening the PDF resumes by GET without another POST.
 persisted=js("Object.keys(localStorage).filter(k=>k.startsWith('pr-private-pdf-layout-job-v1:'))")
 assert len(persisted)==1 and not any(k.startswith('paperead.') for k in persisted)
 js("sessionStorage.clear()")
 cdp('Page.reload')
 wait(lambda:js("!!document.querySelector('.mobile-reader-modes')"),60)
 clicktext('.mobile-reader-modes button','PDF 翻译')
 wait(lambda:js("document.querySelector('.mobile-pdf-translation-panel')?.dataset.phase==='running'"),45)
 assert len(translation_posts)==2
 complete=True
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && !document.querySelector('.mobile-pdf-translation-panel')"),90)
 result=js('''(async()=>{let db=await new Promise((resolve,reject)=>{let r=indexedDB.open('paperead-mobile-translated-pdfs');r.onsuccess=()=>resolve(r.result);r.onerror=reject});let rows=await new Promise((resolve,reject)=>{let r=db.transaction('pdfs').objectStore('pdfs').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=reject});db.close();return rows.map(r=>({paperId:r.paperId,lang:r.lang,bytes:r.pdf.size,pages:r.pages}))})()''',True)
 assert len(result)==1 and result[0]['paperId']==paperid and result[0]['pages']==3 and result[0]['bytes']==translated.stat().st_size,result
 snap('server-translation-ready.png')
 wait(lambda:len(translation_deletes)==2,30)
 clicktext('.mobile-reader-modes button','原文')
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas')"),20)
 assert len(translation_posts)==2
 # Reload does not upload. Local artifact remains usable without server job.
 cdp('Page.reload')
 wait(lambda:js("!!document.querySelector('.mobile-reader-modes')"),60)
 clicktext('.mobile-reader-modes button','PDF 翻译')
 wait(lambda:js("!!document.querySelector('.pdf-page-frame canvas') && !document.querySelector('.mobile-pdf-translation-panel')"),60)
 assert len(translation_posts)==2
 print('PASS mobile original import, explicit server upload, actual progress, cancel, local PDF save, server purge, reload without reupload',result)
finally:
 browser.terminate();vite.terminate();vlog.close();config.unlink(missing_ok=True);server.shutdown()
