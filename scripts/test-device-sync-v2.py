"""Two isolated Edge profiles, actual backend, synthetic PDFs only.
Default LAN. --cloud permits direct/relay. --p2p requires observed RTC payload and no cloud file upload.
--relay-fallback deliberately prevents ICE on both profiles and requires real HTTPS chunk traffic.
Both explicit modes still use the actual cloud signaling route, and clean only their synthetic group.
"""
import os,sys,time,json,uuid,socket,subprocess,sqlite3,urllib.request,pathlib
import websocket,httpx,pymupdf
root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server.store import LibraryStore
from server.device_sync_v2 import proof
p2p='--p2p' in sys.argv
fallback='--relay-fallback' in sys.argv
assert not (p2p and fallback), 'Choose one explicit cloud transport mode'
cloud='--cloud' in sys.argv or p2p or fallback
run=root/'.tmp'/('sync-v2-e2e-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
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
server_cmd=[sys.executable,'-m','server.main'] if not web_dir else [sys.executable,'-c',"import pathlib,os,runpy; import server.runtime as r; r.web_dist=lambda:pathlib.Path(os.environ['PAPEREAD_TEST_WEB_DIST']); import server.main as m; m.main()"]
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

a=b=None
try:
 wait(lambda:client.get(base+'/api/health').status_code==200,description='backend health')
 a=Browser('desktop');wait(lambda:a.js("!!document.querySelector('[data-library-file-import]')"),description='desktop library')
 a.click('.sync-v2-library-indicator');a.click('.sync-v2-primary')
 wait(lambda:a.js("document.querySelector('.sync-v2-panel')?.dataset.view==='invite'"),description='instant invite view')
 wait(lambda:a.js("!!document.querySelector('.sync-v2-qr img')"),70,'desktop QR')
 a.shot('desktop-pairing.png')
 # Read the isolated fixture's QR fields from its own persisted state/invite,
 # not the real user's clipboard or any real service. Actual pairing still uses
 # the UI's paste/join workflow and validates a one-time invite.
 state=json.loads((data/'device-sync-v2-state.json').read_text(encoding='utf-8'))
 creds=state['credentials']
 # Capture the synthetic pairing code from the actual UI without using the user's clipboard.
 a.js("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:v=>{window.__syntheticPairing=v;return Promise.resolve()}}})")
 a.textclick('\u590d\u5236\u914d\u5bf9\u7801')
 code=wait(lambda:a.js('window.__syntheticPairing'),description='pairing payload')
 if not cloud:
  import base64
  payload=json.loads(base64.urlsafe_b64decode(code[4:]+'='*((-len(code[4:]))%4))) if code.startswith('PR2.') else json.loads(code)
  assert payload['lan'], 'LAN advertisement missing'
 print('PASS desktop pairing QR generated',flush=True)
 b=Browser('mobile')
 wait(lambda:b.js("!!document.querySelector('[data-library-file-import]') || !!document.querySelector('.sync-v2-panel')"),description='mobile library')
 assert not b.js("!!document.querySelector('.sync-v2-panel') || !!document.querySelector('.sync-v2-library-indicator')"), 'fresh mobile must not be prompted to sync'
 b.click('[data-nav-key=settings]');b.click('[data-category=sync]');b.textclick('打开设备同步')
 wait(lambda:b.js("document.querySelector('.sync-v2-panel')?.dataset.view==='scan'"),description='mobile pairing sheet')
 b.shot('mobile-pairing.png')
 b.textclick('使用配对码')
 wait(lambda:b.js("document.querySelector('.sync-v2-panel')?.dataset.view==='code'"))
 # Test narrow phone + keyboard-sized viewport, then the one-tap clipboard path.
 b.cdp('Emulation.setDeviceMetricsOverride',{'width':320,'height':440,'deviceScaleFactor':1,'mobile':True})
 assert b.js("document.documentElement.scrollWidth<=innerWidth && document.querySelector('.sync-modal').scrollWidth<=document.querySelector('.sync-modal').clientWidth+1")
 b.cdp('Emulation.setDeviceMetricsOverride',{'width':390,'height':844,'deviceScaleFactor':1,'mobile':True})
 b.js("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:()=>Promise.resolve("+json.dumps(code)+")}})")
 b.shot('mobile-code.png')
 b.textclick('粘贴并连接')
 wait(lambda:b.js("!!document.querySelector('.sync-v2-device-list')") or b.js("!!document.querySelector('[data-library-file-import]')&&!document.querySelector('.sync-v2-panel')"),75,'mobile pair')
 wait(lambda:a.js("!document.querySelector('.sync-v2-qr img')&&!!document.querySelector('.sync-v2-device-list')"),50,'desktop auto return after pairing')
 a.shot('desktop-connected.png')
 if b.js("!!document.querySelector('.sync-v2-device-list')"):
  b.textclick('暂停同步')
  wait(lambda:b.js("document.querySelector('.sync-v2-state h3')?.textContent==='同步已暂停'"),20,'paused state')
  b.textclick('恢复同步')
  wait(lambda:b.js("document.querySelector('.sync-v2-state h3')?.textContent!=='同步已暂停'"),20,'resumed state')
 print('PASS method switch, narrow keyboard layout, clipboard one-step pair and pause/resume',flush=True)
 b.shot('mobile-connected.png')
 # Reload to return to the local-first catalog, keeping the two separate browser databases.
 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'})
 wait(lambda:b.js("!!document.querySelector('[data-mobile-entry^=localfolder-]')"),75,'remote folder metadata')
 print('PASS mobile paired, folder metadata received before PDF',flush=True)
 # Folder may be displayed by name. Open it to see the metadata-only card.
 b.click('[data-mobile-entry^=localfolder-] .mobile-folder-tile')
 wait(lambda:b.js("!!document.querySelector('.mobile-folder-preview-panel [data-paper-id^=syncv2-]')"),60,'remote placeholder')
 b.shot('metadata-before-transfer.png')
 b.click('.mobile-folder-preview-panel [data-paper-id^=syncv2-]')
 wait(lambda:b.js("!!new URLSearchParams(location.search).get('p')||!!document.querySelector('.reader-split')"),100,'remote original requested and opened')
 # Verify persisted bytes, annotation IDs and read-only group transfer.
 local_id=wait(lambda:b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-offline');q.onsuccess=()=>r(q.result);q.onerror=j});const records=await new Promise((r,j)=>{const q=db.transaction('papers').objectStore('papers').getAll();q.onsuccess=()=>r(q.result);q.onerror=j});const d=records.find(x=>x.title==='V2 Desktop Synthetic');return d&&d.pdf.size==="""+str(len(original))+"""?d.id:null})()""",True),90,'verified PDF saved')
 # The GPU/browser transport test was synthetic; verify real app-selected path here.
 # Reading CDP on both profiles also drains pending Network.requestWillBeSent events.
 first_a,first_b=a.transport_stats(),b.transport_stats()
 print('Observed desktop->mobile transport counts:',json.dumps({'desktop':first_a,'mobile':first_b}),flush=True)
 if p2p:
  assert first_a.get('opened',0)>0 and first_a.get('bytes',0)>=len(original) and first_b.get('acks',0)>=2, 'Expected an actual multi-chunk direct DataChannel payload'
  assert first_a['https_puts']==0 and first_b['https_gets']==0, 'Direct transfer unexpectedly used HTTPS file payload'
 elif fallback:
  assert first_a.get('created',0)>0 and first_b.get('created',0)>0 and not first_a.get('opened',0) and not first_a.get('bytes',0),'ICE-failure fixture did not exercise RTC fallback'
  assert first_a['https_puts']>=2 and first_b['https_gets']>=2,'Expected actual HTTPS file chunks after failed ICE'
 print('PASS verified original pulled and stored locally ('+('direct WebRTC' if p2p else 'HTTPS fallback' if fallback else 'cloud control' if cloud else 'LAN')+')',flush=True)
 wait(lambda:b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-mobile-pdf-state');q.onsuccess=()=>r(q.result);q.onerror=j});const rows=await new Promise((r,j)=>{const q=db.transaction('marks').objectStore('marks').getAll();q.onsuccess=()=>r(q.result);q.onerror=j});return rows.some(x=>x.documentId==="""+json.dumps(local_id)+"""&&x.markId==="""+json.dumps(mark['id'])+""")})()""",True),40,'synced annotation')
 print('PASS exact annotation ID preserved on mobile',flush=True)
 # Simulate a local note edit using the actual same persisted local state store;
 # periodic outbox reconciliation must send only the note change.
 b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-mobile-pdf-state');q.onsuccess=()=>r(q.result);q.onerror=j});await new Promise((r,j)=>{const tx=db.transaction('marks','readwrite'),st=tx.objectStore('marks'),q=st.get(["""+json.dumps(local_id)+","+json.dumps(mark['id'])+"""]);q.onsuccess=()=>{const v=q.result;v.annotation.note='V2 mobile revised note';v.annotation.updated_at=Date.now()/1000;st.put(v)};tx.oncomplete=r;tx.onerror=j});return true})()""",True)
 wait(lambda:store.list_annotations(row['id'])[0].get('note')=='V2 mobile revised note',75,'mobile annotation back to desktop')
 print('PASS phone annotation changed -> desktop, no PDF reimport',flush=True)
 if '--recover' in sys.argv:
  import base64
  # Explicitly revoke only the synthetic paired device. Test both UI states.
  a.cdp('Page.navigate',{'url':base+'/?edition=desktop'})
  wait(lambda:a.js("!!document.querySelector('.sync-v2-library-indicator')"),description='desktop return')
  a.click('.sync-v2-library-indicator')
  wait(lambda:a.js("!!document.querySelector('.sync-v2-device-list .sync-v2-text-action')"),45,'desktop peer')
  a.js("window.confirm=()=>true")
  a.click('.sync-v2-device-list .sync-v2-text-action')
  b.cdp('Page.navigate',{'url':base+'/?edition=mobile'})
  wait(lambda:b.js("!!document.querySelector('.sync-v2-library-indicator')"),description='mobile return')
  if b.js("!!document.querySelector('.mobile-folder-preview-header button:last-child')"):b.click('.mobile-folder-preview-header button:last-child')
  b.click('.sync-v2-library-indicator')
  wait(lambda:b.js("document.querySelector('.sync-v2-state h3')?.textContent==='需要重新连接'"),80,'authorization error localized')
  assert 'device_not_authorized' not in b.js("document.querySelector('.sync-v2-panel').textContent")
  b.shot('mobile-repair.png')
  b.click('.sync-v2-primary')
  # New QR, scanned via the actual image decoding fallback in the mobile browser.
  a.click('.sync-v2-primary')
  qr=wait(lambda:a.js("document.querySelector('.sync-v2-qr img')?.src"),40,'repair QR')
  qr_file=run/'repair-qr.png';qr_file.write_bytes(base64.b64decode(qr.split(',',1)[1]))
  node=b.cdp('DOM.querySelector',{'nodeId':b.cdp('DOM.getDocument')['root']['nodeId'],'selector':'.sync-v2-panel input[type=file]'})['nodeId']
  assert node
  b.cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(qr_file)]})
  wait(lambda:b.js("!!document.querySelector('.sync-v2-device-list')"),80,'pair again via image')
  assert b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-offline');q.onsuccess=()=>r(q.result);q.onerror=j});const p=await new Promise((r,j)=>{const q=db.transaction('papers').objectStore('papers').get("""+json.dumps(local_id)+""");q.onsuccess=()=>r(q.result);q.onerror=j});return p?.pdf.size==="""+str(len(original))+"""})()""",True)
  assert b.js("""(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('paperead-mobile-pdf-state');q.onsuccess=()=>r(q.result);q.onerror=j});const rows=await new Promise((r,j)=>{const q=db.transaction('marks').objectStore('marks').getAll();q.onsuccess=()=>r(q.result);q.onerror=j});return rows.some(x=>x.documentId==="""+json.dumps(local_id)+"""&&x.markId==="""+json.dumps(mark['id'])+"""&&x.annotation.note==='V2 mobile revised note')})()""",True)
  print('PASS revoked device re-paired via new QR; existing file and annotation preserved',flush=True)

 b.cdp('Page.navigate',{'url':base+'/?edition=mobile'})
 wait(lambda:b.js("!!document.querySelector('[data-library-file-import]')"),description='mobile back to library')
 if b.js("!!document.querySelector('.mobile-folder-preview-header [aria-label=\"返回未归档文献\"]')"):b.click('.mobile-folder-preview-header [aria-label="返回未归档文献"]')
 b.upload(mobile_file)
 wait(lambda:b.js("document.body.innerText.includes('V2 Mobile Synthetic')"),40,'mobile import')
 a.cdp('Page.navigate',{'url':base+'/?edition=desktop'})
 wait(lambda:a.js("!!document.querySelector('[data-paper-id^=syncv2-]')"),90,'desktop metadata from mobile')
 print('PASS new mobile original advertised to desktop; no mandatory batch transfer',flush=True)
 a.click('[data-paper-id^=syncv2-]')
 wait(lambda:any(x.get('title')=='V2 Mobile Synthetic' for x in store.list()),90,'mobile PDF imported desktop')
 print('PASS desktop requests and imports mobile original',flush=True)
 print('Isolated two-profile end-to-end sync passed: '+('direct WebRTC' if p2p else 'HTTPS fallback' if fallback else 'cloud' if cloud else 'LAN'),flush=True)
finally:
 for browser in (a,b):
  if browser:browser.close()
 server.terminate()
 try:server.wait(timeout=8)
 except subprocess.TimeoutExpired:server.kill();server.wait()
 log.close()
 if cloud and (data/'device-sync-v2-state.json').exists():
  try:
   # Remove only the synthetic group created in this test. Admin signature, no other account data.
   c=json.loads((data/'device-sync-v2-state.json').read_text(encoding='utf-8'))['credentials'];ts=str(int(time.time()));nonce=uuid.uuid4().hex
   h={'X-Sync-Group':c['group'],'X-Sync-Device':c['device'],'X-Sync-Time':ts,'X-Sync-Nonce':nonce,'X-Sync-Proof':proof(c['verifier'],'DELETE','/group',c['group'],c['device'],ts,nonce,b'')}
   r=httpx.Client(trust_env=False,timeout=12).delete('https://paperead.cn/api/paperead/sync-v2/group',headers=h)
   print('Synthetic cloud group cleanup status:',r.status_code,flush=True)
  except Exception as e:print('Synthetic cloud cleanup:',type(e).__name__,flush=True)
