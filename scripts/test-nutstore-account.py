"""Isolated WebDAV integration: actual Paperead browser UI, synthetic library, no real account or cloud traffic."""
import os,sys,time,json,uuid,socket,subprocess,sqlite3,urllib.request,pathlib
import websocket,httpx,pymupdf
root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server.store import LibraryStore
from server.device_sync_v2 import proof
p2p=fallback=cloud=False # Never use the real public relay in this mock test.
run=root/'.tmp'/('nutstore-account-e2e-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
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
def pdf(title,large=False,pages=1):
 d=pymupdf.open()
 for index in range(pages):
  p=d.new_page();p.insert_text((55,60),title+' - page '+str(index+1))
 d.set_metadata({'title':title,'author':'Fixture Author'})
 if large:d.embfile_add('synthetic-random.bin',os.urandom(5*1024*1024))
 b=d.tobytes();d.close();return b
original=pdf('V2 Desktop Synthetic',not cloud or p2p or fallback)
row=store.add('desktop.pdf',original)
store.update(row['id'],status='ready')
folder=store.create_folder('V2 fixture folder');store.move_paper(row['id'],folder['id'])
mark=store.add_annotation(row['id'],{'block_id':'','source':'en','quote':'Synthetic mark','color':'yellow','page':1,'rects':[{'x':.1,'y':.1,'w':.1,'h':.03}]})
mobile_file=run/'mobile.pdf';mobile_file.write_bytes(pdf('V2 Mobile Synthetic',True))
bp=port()
env=os.environ.copy();env.update(PAPEREAD_DATA=str(data),PAPEREAD_CONFIG_DIR=str(run/'config'),PAPEREAD_HOST='127.0.0.1',PAPEREAD_PORT=str(bp),PAPEREAD_MOCK='1',PAPEREAD_NOTES_AUTOSYNC='0',PAPEREAD_SCHOLAR_PREFETCH='0',PAPEREAD_AGENT_AUTOSTART='0',PYTHONUTF8='1')
env.pop('PAPEREAD_TOKEN',None);env.pop('PAPEREAD_AGENT_PORT',None);env.pop('PAPEREAD_AGENT_TOKEN',None)
log=(run/'server.log').open('w',encoding='utf-8')
web_dir=os.environ.get('PAPEREAD_TEST_WEB_DIST')
web_dir=web_dir or str(root/'web'/'dist');env['PAPEREAD_TEST_WEB_DIST']=web_dir
remote=run/'dav';remote.mkdir();other=run/'other-dav';other.mkdir()
raw_dir=remote/'论文资料';raw_dir.mkdir()
(raw_dir/'云端原文.pdf').write_bytes(pdf('Cloud Browse Fixture',True,pages=3))
(raw_dir/'笔记.md').write_text('# Cloud Markdown Fixture\nTemporary preview only.',encoding='utf8')
if '--desktop-preview-only' in sys.argv:
 for index in range(16):(raw_dir/(f'{index+1:02d} 文献阅读笔记与研究方法概述.md')).write_text('# Synthetic cloud file',encoding='utf8')
logfile=run/'dav-requests.jsonl'
bootstrap=run/'mock-backend.py'
bootstrap.write_text(r'''import os,sys,pathlib,json,runpy,httpx,base64,re,urllib.parse,xml.etree.ElementTree as ET
root=pathlib.Path(os.environ["NUTSTORE_TEST_ROOT"]);sys.path.insert(0,str(root))
import server.runtime as rt
rt.web_dist=lambda:pathlib.Path(os.environ["PAPEREAD_TEST_WEB_DIST"])
import server.nutstore as n
remote=pathlib.Path(os.environ["NUTSTORE_TEST_DAV"]).resolve()
logfile=remote.parent/"dav-requests.jsonl"
other=pathlib.Path(os.environ["NUTSTORE_TEST_OTHER_DAV"]).resolve()
expected={"Basic "+base64.b64encode(("synthetic@example.invalid:"+p).encode()).decode():remote for p in ("desktop-fixture-pass","mobile-fixture-pass")}
expected["Basic "+base64.b64encode(b"other@example.invalid:other-fixture-pass").decode()]=other
def handler(req):
 assert req.url.host=="dav.jianguoyun.com"
 account=expected.get(req.headers.get("authorization"))
 if account is None:return httpx.Response(401)
 target=(account/req.url.path.removeprefix("/dav/")).resolve()
 assert target==account or account in target.parents
 method=req.method
 headers={};content=b""
 if method=="PROPFIND":
  status=207 if target.exists() else 404
  if status==207 and req.headers.get("depth")=="1":
   tree=ET.Element("{DAV:}multistatus")
   for child in [target]+sorted(target.iterdir()):
    node=ET.SubElement(tree,"{DAV:}response")
    rel=child.relative_to(account).as_posix()
    href="/dav/"+("" if rel=="." else urllib.parse.quote(rel,safe="/")+("/" if child.is_dir() else ""))
    ET.SubElement(node,"{DAV:}href").text=href
    ps=ET.SubElement(node,"{DAV:}propstat");prop=ET.SubElement(ps,"{DAV:}prop")
    typ=ET.SubElement(prop,"{DAV:}resourcetype")
    if child.is_dir():ET.SubElement(typ,"{DAV:}collection")
    else:
     ET.SubElement(prop,"{DAV:}getcontentlength").text=str(child.stat().st_size)
     ET.SubElement(prop,"{DAV:}getetag").text='"fixture"'
     ET.SubElement(prop,"{DAV:}getlastmodified").text=__import__('email.utils',fromlist=['formatdate']).formatdate(child.stat().st_mtime,usegmt=True)
    ET.SubElement(prop,"{DAV:}displayname").text=child.name
    ET.SubElement(ps,"{DAV:}status").text="HTTP/1.1 200 OK"
   content=ET.tostring(tree,encoding="utf-8")
 elif method=="MKCOL":
  if target.exists():status=405
  elif not target.parent.is_dir():status=409
  else:target.mkdir();status=201
 elif method=="PUT":
  if not target.parent.is_dir():status=409
  else:
   assert req.headers.get("if-none-match")=="*" and target.parent.name=="Paperead Library"
   try:
    with target.open("xb") as f:f.write(req.content)
    status=201
   except FileExistsError:status=412
 elif method=="GET":
  status=200 if target.is_file() else 404
  if status==200:
   content=target.read_bytes()
   if req.headers.get("range"):
    match=re.fullmatch(r"bytes=(\d+)-(\d+)",req.headers["range"]);start,end=map(int,match.groups());total=len(content)
    assert req.headers.get("if-match")=='"fixture"'
    status=206;headers["Content-Range"]=f"bytes {start}-{end}/{total}";content=content[start:end+1]
 else:raise AssertionError(method)
 with logfile.open("a",encoding="utf8") as f:f.write(json.dumps({"method":method,"path":req.url.path,"status":status,"depth":req.headers.get("depth"),"conditional":req.headers.get("if-none-match"),"account":"same" if account==remote else "other"})+"\n")
 return httpx.Response(status,content=content,headers=headers)
original=n.request_nutstore
async def fake(payload):return await original(payload,transport=httpx.MockTransport(handler))
n.request_nutstore=fake
import server.main as app_module;app_module.main()
''',encoding='utf8')
env.update(NUTSTORE_TEST_ROOT=str(root),NUTSTORE_TEST_DAV=str(remote),NUTSTORE_TEST_OTHER_DAV=str(other))
vp=port() if '--dev' in sys.argv else None
if vp:env['PAPEREAD_ALLOW_ORIGINS']='http://127.0.0.1:'+str(vp)
server_cmd=[sys.executable,str(bootstrap)]
server=subprocess.Popen(server_cmd,cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
base=f'http://127.0.0.1:{bp}'
vite=None;conf=None
if vp:
 conf=root/'web'/('.tmp-nutstore-test-'+uuid.uuid4().hex[:8]+'.mjs')
 conf.write_text("import {defineConfig} from 'vite';import react from '@vitejs/plugin-react';export default defineConfig({cacheDir:"+json.dumps(str(run/'vite-cache'))+",plugins:[react()],server:{host:'127.0.0.1',port:"+str(vp)+",proxy:{'/api':'http://127.0.0.1:"+str(bp)+"'}}})",encoding='utf8')
 vite=subprocess.Popen(['node',str(root/'web/node_modules/vite/bin/vite.js'),'--config',str(conf),'--strictPort'],cwd=root/'web',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
 base=f'http://127.0.0.1:{vp}'
 wait(lambda:urllib.request.urlopen(base+'/',timeout=2).status==200,60,'Vite')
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
  blocked=['http://*:8766/*']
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
   if d.get('method')=='Network.responseReceived':
    response=d.get('params',{}).get('response',{})
    if '/api/sync/v2/local/nutstore' in response.get('url',''):print('DAV local bridge HTTP',response.get('status'),flush=True)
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
 wait(lambda:browser.js("!!document.querySelector('[data-category=sync],[data-settings-tab=sync],.file-sync-target-grid')"),35,'settings connection entry')
 if not browser.js("!!document.querySelector('[data-settings-tab=sync]')"):browser.click('[data-category=sync]')
 if not browser.js("!!document.querySelector('.file-sync-target-grid')"):browser.click('.settings-subnav button:first-child')
 browser.click('[data-sync-target=nutstore] button')
 wait(lambda:browser.js("!!document.querySelector('.sync-modal .nutstore-hero.is-connected')" if connected else "!!document.querySelector('.sync-modal .nutstore-form')"),35,'Nutstore settings panel')

def connect(browser,password,account="synthetic@example.invalid"):
 expr="(()=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;for(const [sel,v] of [['.sync-modal .nutstore-form input[type=text]',"+json.dumps(account)+"],['.sync-modal .nutstore-form input[type=password]',"+json.dumps(password)+"]]){const i=document.querySelector(sel);set.call(i,v);i.dispatchEvent(new Event('input',{bubbles:true}))}return true})()"
 browser.js(expr)
 wait(lambda:browser.js("!document.querySelector('.sync-modal .nutstore-form button[type=submit]').disabled"),10,'connect button enabled')
 browser.click('.sync-modal .nutstore-form button[type=submit]')
 try:wait(lambda:browser.js("!!document.querySelector('.nutstore-main')&&!document.querySelector('.sync-modal')&&!document.querySelector('.settings-page')"),60,'connected Nutstore cloud library')
 except AssertionError:
  print('CONNECT ERROR:',browser.js("document.querySelector('.sync-modal .nutstore-panel [role=alert]')?.innerText"),flush=True);raise


def cloud_home(browser,mobile=False):
 browser.cdp('Page.navigate',{'url':base+'/?edition='+('mobile' if mobile else 'desktop')})
 wait(lambda:browser.js("!!document.querySelector('[data-library-file-import]')"),40,'library ready')
 if mobile and browser.js("!!document.querySelector('.mobile-folder-preview-header button:last-child')"):browser.click('.mobile-folder-preview-header button:last-child')
 browser.click('[data-tour=nav-nutstore]')
 wait(lambda:browser.js("!!document.querySelector('.nutstore-main')"),35,'Nutstore home')

def choose_upload(browser,title):
 browser.click('.nutstore-upload-btn')
 wait(lambda:browser.js("!!document.querySelector('.nutstore-picker')"),40,'upload picker')
 expr="(()=>{const label=[...document.querySelectorAll('.nutstore-picker-list label')].find(x=>x.innerText.includes("+json.dumps(title)+"));if(!label)return false;label.querySelector('input').click();return true})()"
 wait(lambda:browser.js(expr),40,'select exactly one local paper')
 browser.click('.nutstore-picker footer .btn.primary')

def offline_rows(browser):
 return browser.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-offline');q.onsuccess=()=>r(q.result);q.onerror=j});return await new Promise((r,j)=>{const q=db.transaction('papers').objectStore('papers').getAll();q.onsuccess=()=>r(q.result.map(p=>({id:p.id,title:p.title,size:p.pdf?.size||0})));q.onerror=j})})()""",True)

import hashlib
account_folder=remote/'Paperead Library'
# Real account state is never used. Verify v2 state remains unpaired on both clients.
def no_pair(browser):
 return browser.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-device-sync-v2');q.onsuccess=()=>r(q.result);q.onerror=j});if(!db.objectStoreNames.contains('state'))return true;return await new Promise((r,j)=>{const q=db.transaction('state').objectStore('state').get('current');q.onsuccess=()=>r(!q.result?.credentials?.group);q.onerror=j})})()""",True)
def received_hash(browser,title):
 return browser.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-offline');q.onsuccess=()=>r(q.result);q.onerror=j});const rows=await new Promise((r,j)=>{const q=db.transaction('papers').objectStore('papers').getAll();q.onsuccess=()=>r(q.result);q.onerror=j});const result=[];for(const p of rows.filter(x=>x.title==="""+json.dumps(title)+""")){const h=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await p.pdf.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');result.push(h)}return result})()""",True)
def show_uploaded(browser):
 browser.click('.nutstore-tabs button:last-child')
def disconnect(browser,mobile):
 open_nutstore(browser,mobile,connected=True);browser.js('window.confirm=()=>true');browser.click('.nutstore-actions button:last-child')
 wait(lambda:not browser.js("!!document.querySelector('[data-tour=nav-nutstore]')"),40,'disconnected nav')
def cloud_files():return sorted(account_folder.glob('*.pdf')) if account_folder.exists() else []
def put_count():return sum(json.loads(line)['method']=='PUT' for line in logfile.read_text('utf8').splitlines()) if logfile.exists() else 0
def get_count():return sum(json.loads(line)['method']=='GET' for line in logfile.read_text('utf8').splitlines()) if logfile.exists() else 0
def select_inspector(browser,title,mobile=False,expected_meta=False):
 before=get_count();browser.textclick(title)
 if not mobile:
  wait(lambda:browser.js("!!document.querySelector('.nutstore-side-preview .react-pdf__Page canvas')"),90,'inline PDF preview')
  fetched=[json.loads(line)['path'] for line in logfile.read_text('utf8').splitlines() if json.loads(line)['method']=='GET'][before:]
  assert fetched and all(title in path for path in fetched),'only selected document should be fetched, potentially in multiple bounded ranges'
  assert browser.js("document.querySelector('.nutstore-side-preview').getBoundingClientRect().left>=document.querySelector('.cloud-library-main').getBoundingClientRect().right")
  assert browser.js("document.documentElement.scrollWidth<=innerWidth && document.querySelector('.nutstore-side-preview').scrollWidth<=document.querySelector('.nutstore-side-preview').clientWidth+1 && document.querySelector('.nutstore-side-preview').getBoundingClientRect().bottom<=innerHeight+1 && document.querySelector('.cloud-compact-save').getBoundingClientRect().bottom<=innerHeight+1")
  return before
 wait(lambda:browser.js("!!document.querySelector('.cloud-document-inspector')"),30,'details panel')
 wait(lambda:browser.js("document.querySelector('.cloud-inspector-source img')?.naturalWidth===32"),20,'official favicon')
 assert browser.js("!document.querySelector('.nutstore-preview')")
 assert browser.js("document.querySelector('.cloud-inspector-fields').innerText.includes('文件名') && document.querySelector('.cloud-inspector-fields').innerText.includes('大小') && document.querySelector('.cloud-inspector-fields').innerText.includes('修改时间') && document.querySelector('.cloud-inspector-fields').innerText.includes('目录')")
 if not expected_meta:assert not browser.js("document.querySelector('.cloud-inspector-fields').innerText.includes('PDF 标题')")
 assert browser.js("document.documentElement.scrollWidth<=innerWidth && document.querySelector('.cloud-document-inspector').scrollWidth<=document.querySelector('.cloud-document-inspector').clientWidth+1")
 if mobile:assert browser.js("document.querySelector('.cloud-document-inspector').getAttribute('role')==='dialog' && Math.abs(document.querySelector('.cloud-document-inspector').getBoundingClientRect().width-innerWidth)<2")
 else:assert browser.js("document.querySelector('.cloud-document-inspector').getAttribute('role')==='complementary' && document.querySelector('.cloud-document-inspector').getBoundingClientRect().left>=document.querySelector('.cloud-library-main').getBoundingClientRect().right")
 time.sleep(.5);assert get_count()==before,'file selection must not WebDAV READ'
 return before

def preview_selected(browser,before):
 if not browser.js("!!document.querySelector('.nutstore-side-preview')"):browser.click('.cloud-inspector-actions .btn.ghost')
 wait(lambda:browser.js("!!document.querySelector('.nutstore-preview .react-pdf__Page canvas')"),90,'explicit PDF preview')
 assert get_count()>before
 time.sleep(.6)

def back_to_details(browser,title):
 if browser.js("!!document.querySelector('.nutstore-side-preview')"):
  browser.click('.nutstore-side-tabs button:last-child')
  wait(lambda:browser.js("!!document.querySelector('.nutstore-side-info')"),30)
 else:
  browser.click('.nutstore-preview>header button:first-child')
  wait(lambda:browser.js("!!document.querySelector('.cloud-document-inspector')"),30,'return to details')
 wait(lambda:browser.js("document.querySelector('.cloud-inspector-fields').innerText.includes("+json.dumps(title)+") && document.querySelector('.cloud-inspector-fields').innerText.includes('Fixture Author') && document.querySelector('.cloud-inspector-fields').innerText.includes('PDF 标题')"),30,'real PDF Title/Author metadata')

def close_inspector(browser):browser.click('.cloud-compact-close' if browser.js("!!document.querySelector('.nutstore-side-preview')") else '.cloud-inspector-header button')

a=b=None
try:
 wait(lambda:client.get(base+'/api/health').status_code==200,description='backend health')
 if '--layout-only' in sys.argv:
  account_folder.mkdir()
  long_name='这是一篇很长的科研文献名称用于检验手机文件列表两行标题与真正PDF类型图标.pdf'
  (account_folder/long_name).write_bytes(original)
  (account_folder/'研究笔记.md').write_text('# Local layout fixture',encoding='utf8')
  (account_folder/'其他类型.docx').write_bytes(b'fixture only')
  (account_folder/'资料子目录').mkdir()
  b=Browser('mobile');wait(lambda:b.js("!!document.querySelector('[data-library-file-import]')"))
  open_nutstore(b,True);connect(b,'mobile-fixture-pass');cloud_home(b,True)
  b.textclick('Paperead Library');wait(lambda:b.js("document.querySelectorAll('.nutstore-file-row').length===4"),40,'mobile cloud fixture list')
  assert b.js("document.querySelector('.nutstore-file-list').dataset.view==='list'")
  before=get_count()
  for width,columns in ((390,3),(320,2)):
   b.cdp('Emulation.setDeviceMetricsOverride',{'width':width,'height':844,'deviceScaleFactor':1,'mobile':True})
   time.sleep(.3)
   assert b.js("(()=>{const list=document.querySelector('.nutstore-file-list'),rows=[...list.querySelectorAll('.nutstore-file-row')];return document.documentElement.scrollWidth<=innerWidth&&list.scrollWidth<=list.clientWidth+1&&rows.every(r=>r.getBoundingClientRect().height>=64&&r.getBoundingClientRect().height<90)&&[...list.querySelectorAll('.nutstore-file-text b')].every(n=>getComputedStyle(n).webkitLineClamp==='2')&&list.querySelectorAll('.nutstore-mobile-filetype').length===3})()"),'flat list bounds'
   assert b.js("[...document.querySelectorAll('.nutstore-mobile-filetype')].every(img=>img.complete&&img.naturalWidth>0)&&document.querySelector('.nutstore-mobile-subtitle').innerText.length>0")
   assert b.js("document.querySelector('.nutstore-file-list').innerText.includes('云端') && document.querySelector('.nutstore-file-list').innerText.includes('5.0 MB')")
   b.shot('mobile-list-'+str(width)+'.png')
   select_inspector(b,long_name,True);b.shot('mobile-details-'+str(width)+'.png');close_inspector(b)
   b.click('.nutstore-mobile-view-toggle');wait(lambda:b.js("document.querySelector('.nutstore-file-list').dataset.view==='grid'"))
   assert b.js("getComputedStyle(document.querySelector('.nutstore-file-list')).gridTemplateColumns.split(' ').length")==columns
   assert b.js("document.documentElement.scrollWidth<=innerWidth && document.querySelector('.nutstore-file-list').scrollWidth<=document.querySelector('.nutstore-file-list').clientWidth+1")
   b.shot('mobile-grid-'+str(width)+'.png')
   b.click('.nutstore-mobile-view-toggle');wait(lambda:b.js("document.querySelector('.nutstore-file-list').dataset.view==='list'"))
  assert get_count()==before,'view toggles must not fetch originals'
  gets=select_inspector(b,long_name,True);assert gets==before;close_inspector(b)
  select_inspector(b,long_name,True);b.click('.cloud-inspector-actions .btn.primary')
  wait(lambda:hashlib.sha256(original).hexdigest() in received_hash(b,'V2 Desktop Synthetic'),75,'explicit layout fixture save');close_inspector(b)
  cloud_home(b,True);b.textclick('Paperead Library');wait(lambda:b.js("document.querySelector('.nutstore-file-list')?.innerText.includes('本机已保存')"),45,'durable saved status shown in list')
  assert get_count()>before;after=get_count();time.sleep(.5);assert get_count()==after
  b.shot('mobile-list-saved-320.png')
  assert put_count()==0 and no_pair(b)
  print('PASS 320/390 compact list + grid, true icons, two-line titles, overflow bounds, selection/view toggle no READ; explicit save only then local status after reload',flush=True)
  raise SystemExit(0)
 a=Browser('desktop');wait(lambda:a.js("!!document.querySelector('[data-library-file-import]')"),description='desktop library')
 assert not a.js("!!document.querySelector('[data-tour=nav-nutstore]')")
 open_nutstore(a,False);connect(a,'desktop-fixture-pass');cloud_home(a)
 assert not account_folder.exists(),'login must not create/upload files'
 assert not (data/'device-sync-v2-state.json').exists(),'account-only desktop must not create pairing state'
 wait(lambda:a.js("!!document.querySelector('.nutstore-file-list')"),40,'root browser')
 assert a.js("getComputedStyle(document.querySelector('.nutstore-file-row[data-folder=true] .nutstore-file-icon svg')).fill!=='none'")
 a.shot('desktop-colored-folder.png')
 a.click('.nutstore-dense-row[data-folder=true]');wait(lambda:a.js("document.querySelector('.nutstore-file-list')?.innerText.includes('\u4e91\u7aef\u539f\u6587.pdf')"),30,'folder list')
 wait(lambda:a.js("[...document.querySelectorAll('.nutstore-filetype')].length>=2 && [...document.querySelectorAll('.nutstore-filetype')].every(i=>i.complete&&i.naturalWidth>0)"),20,'desktop file type icons')
 # Vite inlines small SVG assets in production, so validate the original distinctive vector colours as well as dev URLs.
 assert a.js("(()=>{const icons=[...document.querySelectorAll('.nutstore-filetype')];const check=(i,name,colour)=>i.src.includes(name+'.svg')||decodeURIComponent(i.src).toLowerCase().includes(colour);return icons.some(i=>check(i,'pdf','#ef5350'))&&icons.some(i=>check(i,'markdown','#42a5f5'))})()")
 assert a.js("(()=>{const t=document.querySelector('.cloud-dense-table'),h=t.querySelector('.cloud-dense-header'),rows=[...t.querySelectorAll('.cloud-dense-row')];return rows.length>=2&&h.innerText.includes('修改日期')&&h.innerText.includes('类型')&&h.innerText.includes('大小')&&rows.every(r=>{const b=r.querySelector('.nutstore-dense-title');return parseFloat(getComputedStyle(r).height)>=28&&parseFloat(getComputedStyle(r).height)<=34&&getComputedStyle(b).whiteSpace==='nowrap'&&b.getBoundingClientRect().width>0})&&t.scrollWidth<=t.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth})()"),'dense single-line desktop rows and independent columns'
 a.shot('desktop-colored-types.png')

 n=get_count();a.click('.nutstore-select-button');a.textclick('云端原文.pdf');assert get_count()==n and not a.js("!!document.querySelector('.nutstore-side-preview')");a.click('.nutstore-select-button')
 a.textclick('笔记.md');wait(lambda:a.js("document.querySelector('.nutstore-markdown')?.innerText.includes('Cloud Markdown Fixture')"),40,'inline Markdown preview')
 assert get_count()==n+1;close_inspector(a)
 before=len(store.list());gets=select_inspector(a,'\u4e91\u7aef\u539f\u6587.pdf');assert a.js("(()=>{const t=document.querySelector('.cloud-dense-table'),row=t.querySelector('.cloud-dense-row'),name=row.querySelector('.nutstore-dense-title');return t.scrollWidth<=t.clientWidth+1&&name.getBoundingClientRect().width>0&&getComputedStyle(row.querySelector('.cloud-dense-date')).display==='none'&&getComputedStyle(row.querySelector('.cloud-dense-kind')).display==='none'})()"),'narrow preview table keeps the name visible';a.shot('desktop-inline-preview.png');preview_selected(a,gets);assert len(store.list())==before
 a.js("(()=>{const scroll=document.querySelector('.nutstore-side-preview .pdf-preview-scroll');const page=scroll.querySelector('[data-preview-page=\"1\"]');scroll.scrollTop=page.offsetTop-scroll.offsetTop;return true})()")
 wait(lambda:a.js("document.querySelector('.nutstore-side-preview .pdf-preview-scroll').scrollTop>0 && !!document.querySelector('.nutstore-side-preview [data-preview-page=\"1\"] canvas')"),50,'continuous second-page preview inside independently scrolling right panel')
 a.shot('desktop-inline-preview-page2.png')

 back_to_details(a,'Cloud Browse Fixture');a.shot('desktop-details.png');gets=get_count();a.click('.cloud-compact-save');wait(lambda:len(store.list())==before+1,45,'explicit desktop save');wait(lambda:a.js("document.querySelector('.cloud-compact-save').textContent.includes('打开本机')"),30);assert get_count()==gets,'reuse already previewed exact blob';close_inspector(a)
 assert not account_folder.exists(),'save must not auto upload'
 if '--desktop-preview-only' in sys.argv:
  print('PASS desktop colored types, Markdown/PDF side preview, metadata tabs, explicit save and no automatic upload',flush=True);raise SystemExit(0)
 choose_upload(a,'V2 Desktop Synthetic');uploaded=wait(lambda:cloud_files() and cloud_files()[0],90,'raw uploaded original')
 assert uploaded.read_bytes()==original and len(cloud_files())==1
 wait(lambda:a.js("document.querySelector('.nutstore-file-list')?.innerText.includes('V2 Desktop Synthetic')"),45,'uploaded catalogue')
 assert not list(remote.rglob('manifest.bin'))
 # Explicit reselection must be idempotent; even a same-path different-content external edit is preserved.
 n=put_count();choose_upload(a,'V2 Desktop Synthetic');wait(lambda:put_count()>n and a.js("!document.querySelector('.nutstore-upload-btn').disabled"),90,'duplicate result')
 assert uploaded.read_bytes()==original and len(cloud_files())==1
 alternate=original.replace(b'V2 Desktop Synthetic',b'Other Account Object',1)
 assert len(alternate)==len(original) and alternate!=original
 uploaded.write_bytes(alternate);n=put_count();choose_upload(a,'V2 Desktop Synthetic')
 wait(lambda:put_count()>n and a.js("!document.querySelector('.nutstore-upload-btn').disabled"),90,'same-path collision result')
 assert uploaded.read_bytes()==alternate and len(cloud_files())==1,'must not overwrite conflict'
 uploaded.write_bytes(original)
 print('PASS account-only desktop, raw folder browse, temporary preview, explicit save/upload, duplicate and changed-same-name file not overwritten',flush=True)
 a.shot('desktop-account-library.png');a.close();a=None
 b=Browser('mobile');wait(lambda:b.js("!!document.querySelector('[data-library-file-import]')"))
 open_nutstore(b,True);assert b.js("!!document.querySelector('.sync-modal .nutstore-form') && !document.querySelector('.sync-v2-panel')")
 connect(b,'mobile-fixture-pass');assert no_pair(b)
 cloud_home(b,True);show_uploaded(b)
 wait(lambda:b.js("document.querySelector('.nutstore-file-list')?.innerText.includes('V2 Desktop Synthetic')"),55,'same-account catalogue without pairing/desktop')
 count=len(offline_rows(b));gets=select_inspector(b,'V2 Desktop Synthetic',True);b.shot('mobile-details.png');preview_selected(b,gets);assert len(offline_rows(b))==count
 b.shot('mobile-account-preview.png');back_to_details(b,'V2 Desktop Synthetic');gets=get_count();b.click('.cloud-inspector-actions .btn.primary');digest=hashlib.sha256(original).hexdigest()
 wait(lambda:digest in received_hash(b,'V2 Desktop Synthetic'),75,'mobile exact local PDF')
 wait(lambda:b.js("document.querySelector('.cloud-inspector-actions .btn.primary').textContent.includes('打开本机')"),30);assert get_count()==gets;close_inspector(b)
 cloud_home(b,True);show_uploaded(b);wait(lambda:b.js("document.querySelector('.nutstore-file-list')?.innerText.includes('V2 Desktop Synthetic')"),45)
 select_inspector(b,'V2 Desktop Synthetic',True);wait(lambda:b.js("document.querySelector('.cloud-inspector-actions .btn.primary').textContent.includes('打开本机')"),30,'durable saved status after reload');close_inspector(b)
 # New mobile original is independently uploaded and desktop can see it with phone offline.
 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'});wait(lambda:b.js("!!document.querySelector('[data-library-file-import]')"),45)
 b.upload(mobile_file);wait(lambda:b.js("document.body.innerText.includes('V2 Mobile Synthetic')"),45,'local mobile import')
 cloud_home(b,True);choose_upload(b,'V2 Mobile Synthetic');wait(lambda:len(cloud_files())==2,90,'mobile raw upload')
 assert any(p.read_bytes()==mobile_file.read_bytes() for p in cloud_files())
 print('PASS independent mobile account with different application password, exact temporary preview/save and reverse selected original upload',flush=True)
 # Switch to a different account whose same cloud path, length & ETag point to different bytes.
 other_folder=other/'Paperead Library';other_folder.mkdir();(other_folder/uploaded.name).write_bytes(alternate)
 disconnect(b,True);assert len(cloud_files())==2
 connect(b,'other-fixture-pass','other@example.invalid')
 # Successful reconnection closes settings and returns directly to the existing cloud page.
 show_uploaded(b)
 wait(lambda:b.js("document.querySelector('.nutstore-file-list')?.innerText.includes('V2 Desktop Synthetic')"),55,'other account same path')
 assert not b.js("document.querySelector('.nutstore-file-list')?.innerText.includes('V2 Mobile Synthetic')")
 gets=select_inspector(b,'V2 Desktop Synthetic',True);assert b.js("document.querySelector('.cloud-inspector-actions .btn.primary').innerText.includes('保存到文献库')"),'must not reuse prior account saved ID';preview_selected(b,gets);back_to_details(b,'Other Account Object')
 b.click('.cloud-inspector-actions .btn.primary');wait(lambda:len(offline_rows(b))>=count+3,75,'separate other account local original')
 assert hashlib.sha256(alternate).hexdigest()!=digest
 assert hashlib.sha256(alternate).hexdigest() in received_hash(b,'Other Account Object'),'other account bytes must be separately saved'
 close_inspector(b);disconnect(b,True);assert (other_folder/uploaded.name).read_bytes()==alternate
 b.close();b=None
 print('PASS different account same path/length/ETag never reuses earlier account display or saved ID; disconnect preserves both account folders',flush=True)
 a=Browser('desktop');wait(lambda:a.js("!!document.querySelector('[data-library-file-import]')"),45);cloud_home(a);show_uploaded(a)
 wait(lambda:a.js("document.querySelector('.nutstore-file-list')?.innerText.includes('V2 Mobile Synthetic')"),60,'desktop after phone offline')
 gets=select_inspector(a,'V2 Mobile Synthetic');a.click('.cloud-inspector-actions .btn.primary');dest=wait(lambda:next((r for r in store.list() if r.get('title')=='V2 Mobile Synthetic'),None),75,'desktop exact reverse cloud save')
 assert store.pdf_path(dest['id']).read_bytes()==mobile_file.read_bytes()
 assert get_count()>gets;close_inspector(a);disconnect(a,False);assert len(cloud_files())==2
 records=[json.loads(l) for l in logfile.read_text('utf8').splitlines()]
 assert all(r['conditional']=='*' and r['path'].startswith('/dav/Paperead Library/') for r in records if r['method']=='PUT')
 assert any(r['method']=='PUT' and r['status']==412 for r in records)
 assert not (data/'device-sync-v2-state.json').exists() and not list(remote.rglob('manifest.bin'))
 print('PASS desktop reload while mobile offline; exact reverse save, mandatory conditional PUT; no v2 device group created or encrypted vault altered',flush=True)
finally:
 for browser in (a,b):
  if browser:
   try:browser.close()
   except Exception:pass
 server.terminate();server.wait(timeout=20);log.close()
 if vite:
  vite.terminate();vite.wait(timeout=20)
 if conf:conf.unlink(missing_ok=True)
