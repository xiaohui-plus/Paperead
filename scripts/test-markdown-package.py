"""Isolated Windows Edge CDP regression for explicitly imported Markdown resource ZIP. Run with websocket-client and installed web/node_modules."""

import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/('markdown-package-test-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)

import zipfile
pdf=run/'bundle.zip'
source=("# Resource fixture\r\n\r\n![Chinese picture](<\u56fe\u50cf/\u6d4b\u8bd5 \u56fe.png>)\r\n\r\n![Encoded picture](./%E5%9B%BE%E5%83%8F/%E6%B5%8B%E8%AF%95%20%E5%9B%BE.png)\r\n\r\n[Appendix](\u9644\u5f55/\u8868.csv)\r\n\r\n![Not imported](../escape.png)\r\n\r\n![Remote tracker](https://example.invalid/tracker.png)\r\n\r\n[Unsafe attachment](../secret.txt)\r\n").encode('utf8')
# Known valid 1x1 GIF, encoded as an actual image; same fixture duplicated in the ZIP.
image=base64.b64decode('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7')
# Use PNG to exercise expected imported raster path. Python generates it without dependencies.
import struct,zlib
chunk=lambda kind,data:struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
image=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',1,1,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b'\x00\x22\x66\xbb'))+chunk(b'IEND',b'')
attachment=b'a,b\r\n1,2\r\n'
with zipfile.ZipFile(pdf,'w',zipfile.ZIP_DEFLATED) as z:
 z.writestr('\u8d44\u6599/\u8bb2\u4e49.md',source)
 z.writestr('\u8d44\u6599/\u56fe\u50cf/\u6d4b\u8bd5 \u56fe.png',image)
 z.writestr('\u8d44\u6599/\u9644\u5f55/\u8868.csv',attachment)
 z.writestr('\u8d44\u6599/ignored.svg','<svg xmlns="http://www.w3.org/2000/svg"/>')
malicious=run/'traversal.zip'
with zipfile.ZipFile(malicious,'w') as z:z.writestr('bad.md','# Bad');z.writestr('../escape.png',image)
plain=run/'plain.md';plain.write_bytes(b'# Standalone\n\n![No image](unselected.png)')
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
 req=0;errors=[];urls=[]
 def cdp(method,params=None):
  global req
  req+=1;ws.send(json.dumps({'id':req,'method':method,'params':params or {}}))
  while True:
   d=json.loads(ws.recv())
   if d.get('method')=='Runtime.exceptionThrown':errors.append(d.get('params',{}))
   if d.get('method')=='Network.requestWillBeSent':urls.append(d.get('params',{}).get('request',{}).get('url',''))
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
 size(390,844);cdp('Page.navigate',{'url':url})
 wait(lambda:js("!!document.querySelector('[data-library-file-import]')"),90)
 upload()
 wait(lambda:js("[...document.querySelectorAll('.markdown-imported-image')].length===2 && [...document.querySelectorAll('.markdown-imported-image')].every(n=>n.naturalWidth===1 && n.src.startsWith('blob:'))"),90)
 assert js("document.querySelectorAll('.markdown-local-image').length===2 && document.querySelector('.markdown-local-missing').textContent==='Unsafe attachment'")
 assert js("document.querySelector('.markdown-local-attachment').download")=='\u8868.csv'
 value=js("(async()=>btoa(String.fromCharCode(...new Uint8Array(await (await fetch(document.querySelector('.markdown-local-attachment').href)).arrayBuffer()))))()",True)
 assert base64.b64decode(value)==attachment
 snap('mobile-resources.png')
 check="""(async()=>{const o=await import('/src/lib/offlineStore.ts');const rows=await o.listOffline(),row=rows.find(x=>x.title==='Resource fixture');const d=await o.readLocalMarkdown(row.id);const sync=await o.readSyncOriginal(row.id);return {id:row.id,hasPdf:row.hasPdf,filename:d.filename,source:btoa(String.fromCharCode(...new Uint8Array(await sync.arrayBuffer()))),resources:d.resources.map(r=>({path:r.path,size:r.blob.size,image:r.image}))}})()"""
 info=js(check,True);assert info['hasPdf'] is False;assert base64.b64decode(info['source'])==source
 assert [r['path'] for r in info['resources']]==['\u56fe\u50cf/\u6d4b\u8bd5 \u56fe.png','\u9644\u5f55/\u8868.csv'],info
 assert js("!!document.querySelector('[data-markdown-resource-download]')")
 # Export round-trip from the actual persisted original and resource objects.
 value=js("""(async()=>{const o=await import('/src/lib/offlineStore.ts'),p=await import('/src/lib/markdownPackage.ts');const d=await o.readLocalMarkdown("""+json.dumps(info['id'])+""");const z=await p.exportMarkdownPackage(d.filename,d.original,d.resources);const back=await p.readMarkdownPackage(new File([z],'roundtrip.zip'));return {source:btoa(String.fromCharCode(...new Uint8Array(await back.file.arrayBuffer()))),paths:back.resources.map(r=>r.path)}})()""",True)
 assert base64.b64decode(value['source'])==source and value['paths']==[r['path'] for r in info['resources']]
 # Reload saved data and reopen via the actual library card. No network image needed.
 cdp('Page.navigate',{'url':url});wait(lambda:js("!!document.querySelector('[data-paper-id="+info['id']+"]')"),60);click('[data-paper-id='+info['id']+']')
 wait(lambda:js("[...document.querySelectorAll('.markdown-imported-image')].length===2 && [...document.querySelectorAll('.markdown-imported-image')].every(n=>n.naturalWidth===1)"),45)
 assert not [u for u in urls if 'example.invalid' in u or '/escape.png' in u or '/secret.txt' in u],urls
 print('PASS actual mobile reader: Chinese relative path + percent encoding, raster decoded, CSV downloadable, exact original MD sync bytes & export roundtrip, persistent after reload, no external or parent-path requests',flush=True)
 # Return to library; traversal ZIP cannot create a record. Plain Markdown is still supported.
 click('.markdown-back');wait(lambda:js("!!document.querySelector('[data-library-file-import]')"));upload(malicious)
 wait(lambda:js("!document.querySelector('[data-tour=library-upload]').disabled"))
 assert js("(async()=>{const o=await import('/src/lib/offlineStore.ts');return (await o.listOffline()).length})()",True)==1
 upload(plain);wait(lambda:js("!!document.querySelector('.markdown-reader-document .markdown-local-image')"),45)
 assert js("!document.querySelector('.markdown-imported-image') && !document.querySelector('[data-markdown-resource-download]')")
 assert not [r for r in requests if r[0]=='POST' and r[1].startswith('/api/papers')],requests
 print('PASS unsafe ZIP refused without import; ordinary MD import remains local, no phantom images or package button',flush=True)
 # Desktop also goes through the explicit file picker, with server document upload blocked by contract.
 online=True
 cdp('Emulation.setDeviceMetricsOverride',{'width':1400,'height':900,'deviceScaleFactor':1,'mobile':False,'screenWidth':1400,'screenHeight':900})
 cdp('Emulation.setTouchEmulationEnabled',{'enabled':False})
 cdp('Page.navigate',{'url':base+'?edition=desktop&view=library'})
 wait(lambda:js("!!document.querySelector('.library-folders') && !!document.querySelector('[data-library-file-import]')"),90)
 upload()
 wait(lambda:js("[...document.querySelectorAll('.markdown-imported-image')].length===2 && [...document.querySelectorAll('.markdown-imported-image')].every(n=>n.naturalWidth===1)"),60)
 assert js("!!document.querySelector('.markdown-reader-outline') && !!document.querySelector('[data-markdown-resource-download]')")
 assert not [r for r in requests if r[0]=='POST' and r[1].startswith('/api/papers')],requests
 snap('desktop-resources.png')
 print('PASS desktop ZIP via local file picker, decoded raster + resource download, no document upload',flush=True)

 assert not errors,errors
finally:
 browser.terminate();server.shutdown();vite.terminate();vitelog.close()
 conf.unlink(missing_ok=True)
