"""Isolated Windows Edge CDP regression for synthetic Markdown import and reading. Run with websocket-client and installed web/node_modules."""

import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'markdown-library-test';run.mkdir(parents=True,exist_ok=True)

pdf=run/'fixture.md'
markdown = "# Local study notes\n\n## Summary\n\nA **bold** statement.\n\n| X | Y |\n| --- | --- |\n| alpha | beta |\n\n```python\nprint('hello')\n```\n\nInline formula $x^2+1$.\n\n![Unloaded image](https://example.invalid/tracker.png)\n\n" + "\n\n".join(f"## Section {i}\n\n"+("Study paragraph with sufficient reading text. "*14) for i in range(1,30))
pdf.write_bytes(markdown.encode('utf-8'))
desktop_md=run/'desktop.md';desktop_md.write_text(markdown.replace('Local study notes','Desktop notes'),encoding='utf-8')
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
requests=[]
fixture_folders=[dict(id='testfolder',name='Computer folder',created_at=100,paper_count=0)]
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
  if path=='/api/papers':
   return self.send_json({'papers':[dict(id='testpaper',title='Research reading fixture',authors='Test Author',filename='test.pdf',pages=3,size=pdf.stat().st_size,created_at=100,status='ready',error='',translated=3,blocks=3,thumb_url=None,file_url='/api/papers/testpaper/file')]})
  if path=='/api/folders':
   if self.command=='POST':
    data=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))));folder=dict(id='testfolder-'+uuid.uuid4().hex[:8],name=data['name'],created_at=100,paper_count=0);fixture_folders.append(folder)
    return self.send_json(folder)
   return self.send_json({'folders':fixture_folders})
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
conf=root/'web'/('.tmp-reader-ui-'+uuid.uuid4().hex[:8]+'.mjs')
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
 def upload(file=pdf):
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'input[type=file][data-library-file-import]'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(file)]})
 def touch(typ,points):
  cdp('Input.dispatchTouchEvent',{'type':typ,'touchPoints':[dict(x=x,y=y,id=i) for i,(x,y) in enumerate(points)]})
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*']})

 base=f'http://127.0.0.1:{port}/'
 url=base+'?edition=mobile'
 size(390,844)
 cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('[data-tour=library-upload]')"),90)
 upload()
 wait(lambda:js("!!document.querySelector('.markdown-reader-document .md table')"),90)
 pid=js("new URL(location.href).searchParams.get('p')");assert pid.startswith('localmd-'),pid
 assert js("document.querySelector('.markdown-reader-document h1').innerText==='Local study notes'")
 assert js("!!document.querySelector('.markdown-reader-document pre code.language-python') && !!document.querySelector('.markdown-reader-document .katex')")
 assert js("document.querySelector('.markdown-local-image').textContent.includes('Unloaded image') && !document.querySelector('.markdown-reader-document img')")
 assert not js("!!document.querySelector('.pdf-view,.pdf-pane-zoom')")
 assert js("['.markdown-reader','.markdown-reader-scroll','.markdown-reader-document'].every(s=>getComputedStyle(document.querySelector(s)).backgroundColor==='rgb(255, 255, 255)')")
 assert js("getComputedStyle(document.querySelector('.markdown-reader-document')).borderTopWidth==='0px' && getComputedStyle(document.querySelector('.markdown-reader-document')).borderRadius==='0px'")
 assert js("parseFloat(getComputedStyle(document.querySelector('.markdown-reader-document h1')).fontSize)>parseFloat(getComputedStyle(document.querySelector('.markdown-reader-document h2')).fontSize)")
 assert js("document.querySelector('.markdown-code-language').innerText==='python' && document.querySelector('.language-python .md-token-string').innerText.includes('hello')")
 assert js("document.documentElement.scrollWidth<=innerWidth+1")
 snap('phone-markdown.png')
 clicktext('.markdown-reader-header button','目录');wait(lambda:js("document.querySelectorAll('.markdown-reader-outline button').length>25"))
 assert js("getComputedStyle(document.querySelector('.markdown-reader-outline')).backgroundColor==='rgb(255, 255, 255)'")
 snap('phone-outline.png')
 clicktext('.markdown-reader-outline button','Section 15')
 time.sleep(.5)
 print('scroll debug',js("(()=>{let e=document.querySelector('.markdown-reader-scroll'),r=document.querySelector('.markdown-reader');return {scroll:e.scrollTop,sh:e.scrollHeight,ch:e.clientHeight,root:r.clientHeight,win:window.scrollY,doc:document.documentElement.scrollTop,heading:[...document.querySelectorAll('.markdown-reader-document h2')].find(n=>n.innerText==='Section 15').getBoundingClientRect().top}})()"))
 pct=wait(lambda: (x if (x:=js("Number(document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow'))"))>25 else False),6)
 cdp('Page.reload')
 wait(lambda:js("!!document.querySelector('.markdown-reader-document h1')"))
 pct2=wait(lambda:js("Number(document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow'))>25 && document.querySelector('.markdown-reader-scroll').scrollTop>100"))
 clicktext('.markdown-reader-header button','源码');wait(lambda:js("!!document.querySelector('.markdown-reader-source')"))
 actual=js("document.querySelector('.markdown-reader-source').textContent");assert actual==markdown,(len(actual),len(markdown))
 clicktext('.markdown-reader-header button','阅读')
 time.sleep(.4)
 assert abs(js("Number(document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow'))")-pct)<3
 click('.markdown-reader-header [aria-label="返回文献库"]')
 wait(lambda:js("!!document.querySelector('.paper-card[data-paper-id="+pid+"]')"))
 wait(lambda:js("(()=>{const cover=document.querySelector('.paper-card[data-paper-id="+pid+"] .document-cover-image');return !!cover&&cover.naturalWidth>0})()"))
 click('.mobile-new-folder');wait(lambda:js("!!document.querySelector('.mobile-library-edit input')"))
 js("document.querySelector('.mobile-library-edit input').focus()");cdp('Input.insertText',{'text':'Phone archive'})
 js("document.querySelector('.mobile-library-edit form').requestSubmit()")
 wait(lambda:js("!![...document.querySelectorAll('.mobile-folder-tile')].find(e=>e.innerText.includes('Phone archive'))"))
 click('.paper-card[data-paper-id='+pid+'] .paper-more-btn')
 wait(lambda:js("!!(document.querySelector('.paper-menu') || document.querySelector('[role=menuitem]'))"))
 clicktext('[role=menuitem]','移动到文件夹')
 clicktext('[role=menuitem]','Phone archive')
 wait(lambda:js("!document.querySelector('.paper-card[data-paper-id="+pid+"]')"))
 clicktext('.mobile-folder-tile','Phone archive')
 wait(lambda:js("!!document.querySelector('.mobile-folder-preview-panel .paper-card[data-paper-id="+pid+"]')"))
 snap('phone-folder.png')
 cdp('Page.reload')
 wait(lambda:js("!!document.querySelector('.mobile-folder-preview-panel .paper-card[data-paper-id="+pid+"]')"))
 click('.mobile-folder-preview-panel .paper-card[data-paper-id='+pid+']')
 wait(lambda:js("!!document.querySelector('.markdown-reader-document h1')"))
 assert js("document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow')")!='0'
 # same app origin, desktop online local Markdown is still present without uploading its text.
 print('pre-desktop',js("{ sessionStorage.getItem('paperead.localMarkdown.progress."+pid+"') }"))
 online=True
 cdp('Emulation.setDeviceMetricsOverride',{'width':1400,'height':900,'deviceScaleFactor':1,'mobile':False,'screenWidth':1400,'screenHeight':900})
 cdp('Emulation.setTouchEmulationEnabled',{'enabled':False})
 cdp('Page.navigate',{'url':base+'?edition=desktop&view=library'})
 wait(lambda:js("!!document.querySelector('.library-folders') && !!document.querySelector('[data-tour=library-upload]')"),90)
 clicktext('.folder-name','Phone archive')
 wait(lambda:js("!!document.querySelector('.paper-card[data-paper-id="+pid+"]')"))
 click('.paper-card[data-paper-id='+pid+']')
 wait(lambda:js("!!document.querySelector('.markdown-reader-document .md table')"))
 time.sleep(.4)
 print('desktop progress actual',pct,js("(()=>{let e=document.querySelector('.markdown-reader-scroll');return {pct:document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow'),scroll:e.scrollTop,sh:e.scrollHeight,ch:e.clientHeight,stored:sessionStorage.getItem('paperead.localMarkdown.progress."+pid+"')}})()"))
 assert abs(js("Number(document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow'))")-pct)<3
 assert js("document.querySelector('.markdown-reader-outline')&&getComputedStyle(document.querySelector('.markdown-reader-outline')).position!=='absolute'")
 assert js("!!document.querySelector('.markdown-reader-outline nav [aria-current=location]')")
 assert js("['.markdown-reader','.markdown-reader-scroll','.markdown-reader-document','.markdown-reader-outline'].every(s=>getComputedStyle(document.querySelector(s)).backgroundColor==='rgb(255, 255, 255)')")
 snap('desktop-markdown.png')
 # Wider/narrower tablet retains progress and folds the directory into an overlay.
 size(820,1180);time.sleep(.5)
 assert not js("!!document.querySelector('.markdown-reader-outline')")
 assert abs(js("Number(document.querySelector('.markdown-reader-meter').getAttribute('aria-valuenow'))")-pct)<3
 clicktext('.markdown-reader-header button','目录');wait(lambda:js("!!document.querySelector('.markdown-reader-outline')"))
 assert js("getComputedStyle(document.querySelector('.markdown-reader-outline')).position==='absolute'")
 snap('tablet-outline.png')
 click('.markdown-outline-dismiss');wait(lambda:js("!document.querySelector('.markdown-reader-outline')"))
 snap('tablet-markdown.png')
 cdp('Emulation.setDeviceMetricsOverride',{'width':1400,'height':900,'deviceScaleFactor':1,'mobile':False,'screenWidth':1400,'screenHeight':900})
 cdp('Emulation.setTouchEmulationEnabled',{'enabled':False})
 cdp('Page.navigate',{'url':base+'?edition=desktop&view=library'})
 wait(lambda:js("!!document.querySelector('.library-folders')"))
 upload(desktop_md)
 wait(lambda:js("document.querySelector('.markdown-reader-document h1')?.innerText==='Desktop notes'"),90)
 did=js("new URL(location.href).searchParams.get('p')");assert did.startswith('localmd-') and did!=pid
 snap('desktop-document-top.png')
 cdp('Page.reload');wait(lambda:js("document.querySelector('.markdown-reader-document h1')?.innerText==='Desktop notes'"))
 click('.markdown-reader-header [aria-label="返回文献库"]');wait(lambda:js("!!document.querySelector('.paper-card[data-paper-id="+did+"]')"))
 click('.folders-head .icon-btn');wait(lambda:js("!!document.querySelector('.folder-create input')"))
 js("document.querySelector('.folder-create input').focus()")
 cdp('Input.insertText',{'text':'Desktop archive'})
 wait(lambda:js("document.querySelector('.folder-create input')?.value==='Desktop archive'"))
 js("document.querySelector('.folder-create').requestSubmit()")
 wait(lambda:js("!![...document.querySelectorAll('.folder-name')].find(e=>e.innerText.includes('Desktop archive'))"))
 click('.paper-card[data-paper-id='+did+'] .paper-more-btn')
 clicktext('[role=menuitem]','移动到文件夹');clicktext('[role=menuitem]','Desktop archive')
 wait(lambda:js("!document.querySelector('.paper-card[data-paper-id="+did+"]')"))
 clicktext('.folder-name','Desktop archive')
 wait(lambda:js("!!document.querySelector('.paper-card[data-paper-id="+did+"]')"))
 snap('desktop-folder.png')
 assert not [r for r in requests if r[0]=='POST' and r[1].startswith('/api/papers')],requests
 print('PASS mobile offline/desktop online Markdown import, exact source, rendered table/code/formula, progress, reload, local/desktop folders, no server document upload',pid,did,pct)
 assert not errors,errors
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close()
 conf.unlink(missing_ok=True)
