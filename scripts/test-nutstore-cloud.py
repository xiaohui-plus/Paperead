"""Isolated WebDAV integration: actual Paperead browser UI, synthetic library, no real account or cloud traffic."""
import os,sys,time,json,uuid,socket,subprocess,sqlite3,urllib.request,pathlib
import websocket,httpx,pymupdf
root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server.store import LibraryStore
from server.device_sync_v2 import proof
p2p=fallback=cloud=False # Never use the real public relay in this mock test.
run=root/'.tmp'/('nutstore-e2e-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
data=run/'data';data.mkdir();store=LibraryStore(data)

def wait(fn,timeout=50,description="condition"):
 end=time.monotonic()+timeout;error=None
 while time.monotonic()<end:
  try:
   result=fn()
   if result:return result
  except Exception as e:error=str(e)[:180]
  time.sleep(.25)
 raise AssertionError(f"timeout: {description} {error or ''}")
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def pdf(title,large=False):
 d=pymupdf.open();p=d.new_page();p.insert_text((55,60),title);d.set_metadata({'title':title})
 if large:d.embfile_add('synthetic-random.bin',os.urandom(5*1024*1024))
 b=d.tobytes();d.close();return b
original=pdf('V2 Desktop Synthetic',not cloud or p2p or fallback)
row=store.add('desktop.pdf',original)
store.update(row['id'],status='ready')
folder=store.create_folder('V2 fixture folder');store.move_paper(row['id'],folder['id'])
mark=store.add_annotation(row['id'],{'block_id':'','source':'en','quote':'Synthetic mark','color':'yellow','page':1,'rects':[{'x':.1,'y':.1,'w':.1,'h':.03}]})
mobile_file=run/'mobile.pdf';mobile_file.write_bytes(pdf('V2 Mobile Synthetic'))
bp=port()
env=os.environ.copy();env.update(PAPEREAD_DATA=str(data),PAPEREAD_CONFIG_DIR=str(run/'config'),PAPEREAD_HOST='127.0.0.1',PAPEREAD_PORT=str(bp),PAPEREAD_MOCK='1',PAPEREAD_NOTES_AUTOSYNC='0',PAPEREAD_SCHOLAR_PREFETCH='0',PAPEREAD_AGENT_AUTOSTART='0',PYTHONUTF8='1')
env.pop('PAPEREAD_TOKEN',None);env.pop('PAPEREAD_AGENT_PORT',None);env.pop('PAPEREAD_AGENT_TOKEN',None)
log=(run/'server.log').open('w',encoding='utf-8')
web_dir=os.environ.get('PAPEREAD_TEST_WEB_DIST')
assert web_dir, 'Set PAPEREAD_TEST_WEB_DIST to isolated production build'
remote=run/'dav';remote.mkdir()
logfile=run/'dav-requests.jsonl'
bootstrap=run/'mock-backend.py'
bootstrap.write_text(r'''import os,sys,pathlib,json,runpy,httpx,base64
root=pathlib.Path(os.environ["NUTSTORE_TEST_ROOT"]);sys.path.insert(0,str(root))
import server.runtime as rt
rt.web_dist=lambda:pathlib.Path(os.environ["PAPEREAD_TEST_WEB_DIST"])
import server.nutstore as n
remote=pathlib.Path(os.environ["NUTSTORE_TEST_DAV"]).resolve()
logfile=remote.parent/"dav-requests.jsonl"
expected={"Basic "+base64.b64encode(("synthetic@example.invalid:"+p).encode()).decode() for p in ("desktop-fixture-pass","mobile-fixture-pass")}
def handler(req):
 assert req.url.host=="dav.jianguoyun.com"
 if req.headers.get("authorization") not in expected:return httpx.Response(401)
 target=(remote/req.url.path.removeprefix("/dav/")).resolve()
 assert target==remote or remote in target.parents
 method=req.method
 if method=="PROPFIND":status=207
 elif method=="MKCOL":
  if target.exists():status=405
  elif not target.parent.is_dir():status=409
  else:target.mkdir();status=201
 elif method=="PUT":
  if not target.parent.is_dir():status=409
  else:target.write_bytes(req.content);status=201
 elif method=="GET":status=200 if target.is_file() else 404
 else:raise AssertionError(method)
 with logfile.open("a",encoding="utf8") as f:f.write(json.dumps({"method":method,"path":req.url.path,"status":status})+"\n")
 return httpx.Response(status,content=target.read_bytes() if method=="GET" and status==200 else b"")
original=n.request_nutstore
async def fake(payload):return await original(payload,transport=httpx.MockTransport(handler))
n.request_nutstore=fake
import server.main as app_module;app_module.main()
''',encoding='utf8')
env.update(NUTSTORE_TEST_ROOT=str(root),NUTSTORE_TEST_DAV=str(remote))
server_cmd=[sys.executable,str(bootstrap)]
server=subprocess.Popen(server_cmd,cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
base=f'http://127.0.0.1:{bp}'
client=httpx.Client(trust_env=False,timeout=5)
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
class Browser:
 def __init__(self,edition):
  p=port();self.errors=[];self.req=0;self.chunk_requests=[]
  self.proc=subprocess.Popen([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(p),'--remote-allow-origins=*','--user-data-dir='+str(run/edition),'--no-proxy-server','--disable-features=BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks','about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
  target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{p}/json/list',timeout=1))) if x['type']=='page')
  self.ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=35)
  self.cdp('Runtime.enable');self.cdp('Page.enable');self.cdp('Network.enable')
  # Capture only file-transport counts (no SDP, headers, credentials or user content).
  self.cdp('Page.addScriptToEvaluateOnNewDocument',{'source': '''
  (()=>{const Base=window.RTCPeerConnection;if(!Base)return;
   const stats=window.__rtcProbe={created:0,opened:0,frames:0,bytes:0,acks:0};
   const observe=c=>{if(c.label!=='paperead-sync-v2-file')return c;
    c.addEventListener('open',()=>stats.opened++);
    const send=c.send.bind(c);
    c.send=data=>{const n=data?.byteLength||0;if(n===5)stats.acks++;else{stats.frames++;stats.bytes+=n}return send(data)};
    return c;
   };
   window.RTCPeerConnection=class extends Base{
    constructor(config){super('''+('({...config,iceServers:[],iceTransportPolicy:"relay"})' if fallback else 'config')+''');stats.created++;this.addEventListener('datachannel',e=>observe(e.channel));}
    createDataChannel(...args){return observe(super.createDataChannel(...args))}
   };
  })();
  '''})
  blocked=['http://*:8766/*'] if cloud and edition=='mobile' else []
  if not cloud:blocked.append('https://*')
  else:blocked.extend(['https://github.com/*','https://gitee.com/*','https://api.github.com/*','https://api.semanticscholar.org/*'])
  self.cdp('Network.setBlockedURLs',{'urls':blocked})
  if edition=='mobile':self.cdp('Emulation.setDeviceMetricsOverride',{'width':390,'height':844,'deviceScaleFactor':1,'mobile':True})
  else:self.cdp('Emulation.setDeviceMetricsOverride',{'width':1440,'height':900,'deviceScaleFactor':1,'mobile':False})
  self.cdp('Page.navigate',{'url':base+'/?edition='+edition})
 def cdp(self,method,params=None):
  self.req+=1;self.ws.send(json.dumps({'id':self.req,'method':method,'params':params or {}}))
  while True:
   d=json.loads(self.ws.recv())
   if d.get('method')=='Runtime.exceptionThrown':self.errors.append(d.get('params',{}))
   if d.get('method')=='Network.requestWillBeSent':
    request=d.get('params',{}).get('request',{})
    url=request.get('url','')
    if '/sync-v2/chunks/' in url:self.chunk_requests.append((request.get('method'),url.startswith('https://paperead.cn/')))
   if d.get('id')==self.req:
    if 'error'in d:raise RuntimeError(d)
    return d.get('result',{})
 def js(self,expr,async_=False):
  r=self.cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True,'awaitPromise':async_})
  if 'exceptionDetails'in r:raise RuntimeError(str(r['exceptionDetails'])[:500])
  return r['result'].get('value')
 def click(self,sel):
  wait(lambda:self.js("!!document.querySelector("+json.dumps(sel)+")"),description=sel)
  self.js("document.querySelector("+json.dumps(sel)+").click()")
 def textclick(self,phrase):
  expr="(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.textContent.includes("+json.dumps(phrase)+")&&!b.disabled);if(!e)return false;e.click();return true})()"
  wait(lambda:self.js(expr),description=phrase)
 def upload(self,path):
  node=self.cdp('DOM.querySelector',{'nodeId':self.cdp('DOM.getDocument')['root']['nodeId'],'selector':'input[data-library-file-import]'})['nodeId']
  self.cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(path)]})
 def close(self):
  self.ws.close();self.proc.terminate()
 def transport_stats(self):
  probe=self.js('window.__rtcProbe || {}') or {}
  return {**probe,'https_puts':sum(m=='PUT' and cloud for m,cloud in self.chunk_requests),'https_gets':sum(m=='GET' and cloud for m,cloud in self.chunk_requests)}
 def shot(self,name):
  import base64
  (run/name).write_bytes(base64.b64decode(self.cdp('Page.captureScreenshot',{'format':'png'})['data']))


def open_nutstore(browser,mobile,connected=False):
 if mobile:browser.click('[data-nav-key=settings]')
 else:browser.click('[data-tour=settings-entry]')
 browser.click('[data-category=sync]');browser.textclick('连接坚果云')
 wait(lambda:browser.js("!!document.querySelector('.nutstore-hero.is-connected')" if connected else "!!document.querySelector('.nutstore-form')"),35,'Nutstore settings panel')

def connect(browser,password):
 expr="(()=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;for(const [sel,v] of [['.nutstore-form input[type=text]','synthetic@example.invalid'],['.nutstore-form input[type=password]',"+json.dumps(password)+"]]){const i=document.querySelector(sel);set.call(i,v);i.dispatchEvent(new Event('input',{bubbles:true}))}return true})()"
 browser.js(expr)
 browser.click('.nutstore-form button[type=submit]')
 wait(lambda:browser.js("!!document.querySelector('.nutstore-hero.is-connected')"),60,'connected Nutstore')

a=b=None
try:
 wait(lambda:client.get(base+'/api/health').status_code==200,description='backend health')
 a=Browser('desktop');wait(lambda:a.js("!!document.querySelector('[data-library-file-import]')"),description='desktop library')
 assert not list(remote.rglob('*.bin')), 'no original should upload before opt-in'
 open_nutstore(a,False);a.shot('desktop-nutstore-connect.png')
 connect(a,'desktop-fixture-pass')
 wait(lambda:list(remote.rglob('manifest.bin')),95,'completed encrypted object uploaded')
 a.shot('desktop-nutstore-connected.png')
 assert len(list(remote.rglob('part*.bin')))==2
 for part in remote.rglob('part*.bin'):
  raw=part.read_bytes();assert not raw.startswith(b'%PDF') and b'V2 Desktop Synthetic' not in raw
 assert b'V2 Desktop Synthetic' not in next(remote.rglob('manifest.bin')).read_bytes()
 desktop_state=json.loads((data/'device-sync-v2-state.json').read_text(encoding='utf-8'))
 assert 'desktop-fixture-pass' not in json.dumps(desktop_state)
 print('PASS explicit auth, two encrypted chunks and authenticated completion marker; password excluded from shared state',flush=True)
 a.cdp('Page.navigate',{'url':base+'/?edition=desktop'});wait(lambda:a.js("!!document.querySelector('.sync-v2-library-indicator')"))
 a.click('.sync-v2-library-indicator');a.click('.sync-v2-primary');wait(lambda:a.js("!!document.querySelector('.sync-v2-qr img')"),50)
 a.js("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:v=>{window.__fixturePairing=v;return Promise.resolve()}}})")
 a.textclick('复制配对码');code=wait(lambda:a.js('window.__fixturePairing'))
 b=Browser('mobile');wait(lambda:b.js("!!document.querySelector('.sync-v2-library-indicator')"))
 b.click('.sync-v2-library-indicator');b.textclick('使用配对码')
 b.js("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:()=>Promise.resolve("+json.dumps(code)+")}})")
 b.textclick('粘贴并连接');wait(lambda:b.js("!!document.querySelector('.sync-v2-device-list')"),60,'phone paired')
 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'});wait(lambda:b.js("!!document.querySelector('[data-mobile-entry^=localfolder-]')"),75,'metadata before original')
 assert not b.js("!!document.querySelector('.reader-split')")
 open_nutstore(b,True)
 assert b.js("document.querySelector('.nutstore-form input[role=switch]').checked===false")
 connect(b,'mobile-fixture-pass');b.shot('mobile-nutstore-connected.png')
 assert b.js("document.querySelector('.sync-modal--nutstore').getBoundingClientRect().height<innerHeight*.70"), 'connected mobile sheet must stay compact'
 assert b.js("""(async()=>{const d=await new Promise((r,j)=>{const q=indexedDB.open('paperead-nutstore-v1');q.onsuccess=()=>r(q.result);q.onerror=j});const get=k=>new Promise((r,j)=>{const q=d.transaction('private').objectStore('private').get(k);q.onsuccess=()=>r(q.result);q.onerror=j});const c=await get('config'),k=await get('local-device-key');return !!c.cipher&&!c.password&&!c.account&&k.extractable===false})()""",True)
 print('PASS phone connects separate application password, download only by default; encrypted local credential record',flush=True)
 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'});wait(lambda:b.js("!!document.querySelector('[data-mobile-entry^=localfolder-]')"))
 # Disable both metadata relay and LAN and shut the desktop browser down. The loopback
 # backend is only a mock WebDAV adapter/static server in this browser-based test.
 a.close();a=None
 b.cdp('Network.setBlockedURLs',{'urls':['http://*:8766/*','https://*']})
 b.click('[data-mobile-entry^=localfolder-] .mobile-folder-tile')
 wait(lambda:b.js("!!document.querySelector('.mobile-folder-preview-panel [data-paper-id^=syncv2-]')"),30,'cloud placeholder visible')
 b.click('.mobile-folder-preview-panel [data-paper-id^=syncv2-]')
 expected=__import__('hashlib').sha256(original).hexdigest()
 local_id=wait(lambda:b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-offline');q.onsuccess=()=>r(q.result);q.onerror=j});const rows=await new Promise((r,j)=>{const q=db.transaction('papers').objectStore('papers').getAll();q.onsuccess=()=>r(q.result);q.onerror=j});const p=rows.find(x=>x.title==='V2 Desktop Synthetic');if(!p)return null;const h=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await p.pdf.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');return h==='"""+expected+"""'?p.id:null})()""",True),90,'exact decrypted PDF on phone')
 assert b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-mobile-pdf-state');q.onsuccess=()=>r(q.result);q.onerror=j});const rows=await new Promise((r,j)=>{const q=db.transaction('marks').objectStore('marks').getAll();q.onsuccess=()=>r(q.result);q.onerror=j});return rows.some(x=>x.documentId==="""+json.dumps(local_id)+"""&&x.markId==="""+json.dumps(mark['id'])+""")})()""",True)
 requests=[json.loads(line) for line in logfile.read_text().splitlines()]
 assert len([r for r in requests if r['method']=='GET' and '/part' in r['path'] and r['status']==200])==2
 assert len([r for r in requests if r['method']=='PUT' and '/part' in r['path']])==2
 assert not b.chunk_requests
 print('PASS desktop offline, LAN and HTTPS relay blocked; phone downloaded exact 5MiB PDF and mark solely via mock Nutstore WebDAV',flush=True)
 b.shot('offline-desktop-reading.png')
 # Reverse direction: import on the phone while the PC is offline, opt in to
 # upload, then let metadata reconcile while both are present. Shut phone down
 # and disable direct routes before the PC requests that cloud original.
 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'})
 wait(lambda:b.js("!!document.querySelector('[data-library-file-import]')"))
 if b.js("!!document.querySelector('.mobile-folder-preview-header button:last-child')"):b.click('.mobile-folder-preview-header button:last-child')
 b.upload(mobile_file)
 wait(lambda:b.js("document.body.innerText.includes('V2 Mobile Synthetic')"),45,'mobile imported local file')
 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'});wait(lambda:b.js("!!document.querySelector('[data-nav-key=settings]')"),40,'library navigation after import')
 if b.js("!!document.querySelector('.mobile-folder-preview-header button:last-child')"):b.click('.mobile-folder-preview-header button:last-child')
 open_nutstore(b,True,connected=True)
 b.click('.nutstore-settings input[role=switch]')
 wait(lambda:len(list(remote.rglob('manifest.bin')))==2,85,'phone uploaded its own new file')
 assert len(list(remote.rglob('part*.bin')))==3, 'existing backed-up original must be content-deduplicated'
 print('PASS mobile opt-in uploaded its new PDF without re-uploading cached original while desktop offline',flush=True)
 b.cdp('Network.setBlockedURLs',{'urls':['https://*']})
 a=Browser('desktop')
 wait(lambda:a.js("!!document.querySelector('[data-paper-id^=syncv2-]')"),90,'reconciled mobile document metadata')
 b.close();b=None
 a.cdp('Network.setBlockedURLs',{'urls':['http://*:8766/*','https://*']})
 a.click('[data-paper-id^=syncv2-]')
 dest=wait(lambda:next((r for r in store.list() if r.get('title')=='V2 Mobile Synthetic'),None),75,'desktop cloud import')
 assert __import__('hashlib').sha256(store.pdf_path(dest['id']).read_bytes()).digest()==__import__('hashlib').sha256(mobile_file.read_bytes()).digest()
 print('PASS phone offline and direct routes disabled; desktop obtained exact mobile PDF solely via cloud object',flush=True)

finally:
 for browser in (a,b):
  if browser:browser.close()
 server.terminate()
 try:server.wait(timeout=8)
 except subprocess.TimeoutExpired:server.kill();server.wait()
 log.close()
