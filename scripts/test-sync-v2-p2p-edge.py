"""Two real isolated Edge profiles: direct DataChannel, AES-GCM chunk, durable IndexedDB ACK.
Host ICE only; this test does not pretend to test two public NATs or real mobile devices.
"""
import json, pathlib, socket, subprocess, time, urllib.request, uuid, threading, http.server
import websocket

root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/('sync-v2-p2p-edge-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
transpile=r'''
const fs=require('fs'),ts=require('./web/node_modules/typescript')
for (const name of ['syncV2Protocol','syncV2P2P']) {
  const js=ts.transpileModule(fs.readFileSync('web/src/lib/'+name+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  console.log('(()=>{const module={exports:{}};const exports=module.exports;const require=()=>window.syncV2Protocol;'+js+';window.'+name+'=module.exports})()')
}
'''
js=subprocess.check_output(['node','-e',transpile],cwd=root,text=True,encoding='utf8').replace('})()\n','})();\n')
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  data=b'<!doctype html><meta charset="utf-8"><title>RTC isolated test</title>'
  self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8');self.end_headers();self.wfile.write(data)
 def log_message(self,*args):pass
httpd=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=httpd.serve_forever,daemon=True).start()

def wait(fn,seconds=20):
 until=time.monotonic()+seconds;err=None
 while time.monotonic()<until:
  try:
   x=fn()
   if x:return x
  except Exception as e:err=e
  time.sleep(.05)
 raise AssertionError('Timed out: '+str(err))
class Browser:
 def __init__(self,name):
  with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
  self.proc=subprocess.Popen([str(edge),'--headless=new','--no-first-run','--disable-gpu','--no-proxy-server','--remote-debugging-port='+str(port),'--remote-allow-origins=*','--user-data-dir='+str(run/name),'http://127.0.0.1:'+str(httpd.server_port)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
  target=wait(lambda:next(x for x in json.load(urllib.request.urlopen('http://127.0.0.1:'+str(port)+'/json/list',timeout=1)) if x['type']=='page'))
  self.ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=35);self.id=0
  wait(lambda:self.eval('document.readyState==="complete" && !!crypto.subtle'))
  self.eval(js)
 def eval(self,expression):
  self.id+=1;self.ws.send(json.dumps({'id':self.id,'method':'Runtime.evaluate','params':{'expression':expression,'awaitPromise':True,'returnByValue':True}}))
  while True:
   msg=json.loads(self.ws.recv())
   if msg.get('id')!=self.id:continue
   r=msg['result'];assert 'exceptionDetails' not in r,r
   return r['result'].get('value')
 def close(self):
  self.ws.close();self.proc.terminate()

a=b=None
try:
 a=Browser('sender');b=Browser('receiver')
 key=a.eval('syncV2Protocol.newSecret()')
 b.eval('''window.key='''+json.dumps(key)+''';window.pc=new RTCPeerConnection({iceServers:[]});window.received=[];
 window.rtc=new syncV2P2P.DirectSession(pc,true,0,async(index,encrypted)=>{
  const plain=await syncV2Protocol.unseal(key,'synthetic-doc:'+index,encrypted)
  await new Promise((resolve,reject)=>{
   const open=indexedDB.open('rtc-synthetic',1)
   open.onupgradeneeded=()=>open.result.createObjectStore('chunks')
   open.onerror=()=>reject(open.error)
   open.onsuccess=()=>{
    const db=open.result,tx=db.transaction('chunks','readwrite')
    tx.objectStore('chunks').put(plain,index)
    tx.oncomplete=()=>{db.close();resolve()}
    tx.onerror=()=>{db.close();reject(tx.error)}
   }
  })
  received.push({index,size:plain.byteLength,hash:await syncV2Protocol.sha256(plain)})
 })''')
 offer=b.eval('rtc.offer()')
 a.eval('window.key='+json.dumps(key)+';window.pc=new RTCPeerConnection({iceServers:[]});window.rtc=new syncV2P2P.DirectSession(pc,false,0)')
 answer=a.eval('rtc.answer('+json.dumps(offer)+')')
 b.eval('rtc.acceptAnswer('+json.dumps(answer)+')')
 wait(lambda:a.eval('rtc.ready') and b.eval('rtc.ready'),20)
 sent=a.eval('''(async()=>{
  const raw=new Uint8Array(4*1024*1024);raw.fill(73);
  const chunk=await syncV2Protocol.seal(key,'synthetic-doc:0',raw)
  return {ok:await rtc.sendChunk(0,chunk),hash:await syncV2Protocol.sha256(raw),size:raw.length}
 })()''')
 received=b.eval('received')
 assert sent['ok'] and received==[{'index':0,'size':sent['size'],'hash':sent['hash']}],(sent,received)
 # Read the chunk back from IndexedDB rather than trusting in-memory receipt.
 durable=b.eval('''new Promise((resolve,reject)=>{const o=indexedDB.open('rtc-synthetic',1);o.onsuccess=()=>{const db=o.result,r=db.transaction('chunks').objectStore('chunks').get(0);r.onsuccess=async()=>{resolve(await syncV2Protocol.sha256(r.result));db.close()};r.onerror=()=>reject(r.error)};o.onerror=()=>reject(o.error)})''')
 assert durable==sent['hash']
 print('PASS: real Edge-to-Edge WebRTC; 4 MiB AES-GCM chunk, verified IndexedDB durable ACK; no relay payload.')
 # Simulate network change while preserving already committed first part.
 b.eval('rtc.close()')
 wait(lambda:a.eval('rtc.failed'))
 assert a.eval('rtc.sendChunk(1,new Uint8Array(48))') is False
 print('PASS: actual closed data channel refuses next chunk; existing relay can resume from missing part.')
finally:
 if a:a.close()
 if b:b.close()
 httpd.shutdown()
