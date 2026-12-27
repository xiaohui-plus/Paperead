
import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket,fitz
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'compact-selection-translation-test';run.mkdir(parents=True,exist_ok=True)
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
 wait(lambda:js("!!document.querySelector('.textLayer span')"),60)
 time.sleep(1)
 def select():
  js("(()=>{const n=[...document.querySelectorAll('.textLayer span')].find(x=>x.textContent.length>15);let r=document.createRange();r.selectNodeContents(n);getSelection().removeAllRanges();getSelection().addRange(r)})()")
  wait(lambda:js("!!document.querySelector('.hl-toolbar [aria-label=\"翻译选中的文字\"]')"))
  click('.hl-toolbar [aria-label="翻译选中的文字"]')
 def card():
  return js("(()=>{const el=document.querySelector('.hl-translate'),t=document.querySelector('.hl-translate-text');if(!el)return null;const r=el.getBoundingClientRect();return {w:r.width,h:r.height,x:r.x,y:r.y,right:r.right,bottom:r.bottom,compact:el.dataset.compact,sh:t?.scrollHeight,ch:t?.clientHeight}})()")
 select()
 wait(lambda:js("!!document.querySelector('.hl-translate-error')"),30)
 time.sleep(.25);snap('phone-retry.png')
 click('.hl-translate-error button')
 wait(lambda:js("document.querySelector('.hl-translate-text')?.textContent.includes('合成划词译文')"),30)
 time.sleep(.4)
 r=card();assert r['compact']=='true' and r['w']<=269 and r['h']<205 and r['sh']>r['ch'] and r['right']<=390 and r['bottom']<=844,r
 snap('phone-translation.png')
 js("document.querySelector('.hl-translate-text').scrollTop=180")
 assert js("document.querySelector('.hl-translate-text').scrollTop")>=170
 click('.hl-translate .hl-translate-collapse')
 time.sleep(.3);r=card();assert r['w']<=43 and r['h']<=43,r
 click('.hl-translate-badge')
 time.sleep(.3);assert card()['w']<=269
 size(390,430);time.sleep(.5);r=card();assert r and r['bottom']<=430 and r['h']<200,r
 snap('phone-short-viewport.png')
 size(1024,768);time.sleep(.5);r=card();assert r and r['w']<=305 and r['right']<=1024,r
 snap('tablet-translation.png')
 click('.hl-translate [aria-label="关闭翻译"]')
 wait(lambda:js("!document.querySelector('.hl-translate')"))
 print('PASS actual PDF selection translation mock retry, compact scrollable card, collapse, keyboard viewport, tablet, close')
 print('screenshots:',run)
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close()
 conf.unlink(missing_ok=True)