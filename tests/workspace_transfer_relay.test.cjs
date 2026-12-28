const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const {spawn,spawnSync} = require('node:child_process')
const ts=require('../web/node_modules/typescript')
const modules={}
function load(name){
 if(modules[name])return modules[name]
 const src=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/'+name+'.ts'),'utf8')
 const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const m={exports:{}};new Function('module','exports','require',js)(m,m.exports,request=>request.startsWith('./')?load(request.slice(2)):require(request));return modules[name]=m.exports
}
const p=load('syncV2Protocol'),crypto=load('workspaceTransferCrypto'), r=load('workspaceTransferRelay')
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'paperead-workspace-relay-'))
const python=process.env.PAPEREAD_TEST_PYTHON||'python'
const prepare=String.raw`
import json, pathlib, sys
from server.research.workspace_manifest import WorkspaceManifestStore
from server.research.workspace_transfer import WorkspaceTransfer
r=pathlib.Path(sys.argv[1]); a=r/'sender';b=r/'receiver';a.mkdir();b.mkdir()
(a/'paper.md').write_bytes(b'synthetic-private-project.txt\nsynthetic contents'+b'x'*(5*1024*1024))
(a/'other.md').write_text('unselected')
(b/'paper.md').write_text('recipient changed')
s=WorkspaceManifestStore(r/'sender.db');t=WorkspaceManifestStore(r/'receiver.db')
wa=s.bind('a',a)['workspace_id'];wb=t.bind('b',b)['workspace_id']
payload=WorkspaceTransfer(s).export('a',a,wa,0,['paper.md'],[])
(r/'outgoing.json').write_text(json.dumps(payload),encoding='utf8')
(r/'receiver-id.txt').write_text(wb)
`
const apply=String.raw`
import json, pathlib, sys, hashlib
from server.research.workspace_manifest import WorkspaceManifestStore
from server.research.workspace_transfer import WorkspaceTransfer
r=pathlib.Path(sys.argv[1]);b=r/'receiver';wb=(r/'receiver-id.txt').read_text()
t=WorkspaceManifestStore(r/'receiver.db');x=WorkspaceTransfer(t)
payload=json.loads((r/'received.json').read_text(encoding='utf8'))
preview=x.receive('b',b,wb,0,payload)
assert preview['entries'][0]['status']=='conflict_copy' and len(list(b.iterdir()))==1
res=x.receive('b',b,wb,0,payload,apply=True)
copy=b/res['entries'][0]['target']
assert hashlib.sha256(copy.read_bytes()).hexdigest()==payload['entries'][0]['sha256']
assert (b/'paper.md').read_text()=='recipient changed' and not (b/'other.md').exists()
assert not (r/'sender'/'paper.md').read_bytes()==(b/'paper.md').read_bytes()
`
function runPython(code){
 const result=spawnSync(python,['-c',code,fixture],{cwd:path.resolve(__dirname,'..'),windowsHide:true,encoding:'utf8'})
 assert.equal(result.status,0,result.stderr)
}
const source="from server.device_sync_v2 import Relay, RelayServer\nimport sys\ns=RelayServer(('127.0.0.1',0),Relay(sys.argv[1],lan=True,group_limit=40*1024*1024))\nprint(s.server_address[1],flush=True)\ns.serve_forever()"
test('actual authenticated relay delivers opaque workspace chunks and reclaims after durable receipt', {timeout:120000}, async()=>{
 const server=spawn(python,['-u','-c',source,path.join(fixture,'relay')],{cwd:path.resolve(__dirname,'..'),windowsHide:true,stdio:['ignore','pipe','pipe']})
 try{
  let output='',error='';server.stdout.on('data',x=>output+=x.toString());server.stderr.on('data',x=>error+=x.toString())
  const limit=Date.now()+30000
  while(!/^\d+\n/m.test(output)&&Date.now()<limit){if(server.exitCode!==null)throw Error(error);await delay(100)}
  const port=Number(output.trim().split(/\s+/)[0]);assert(port>0,error)
  const base='http://127.0.0.1:'+port
  const aCred={group:p.newId(),device:p.newId(),verifier:p.newSecret(),key:p.newSecret(),admin:true,lan:[],cloud:base}
  const a=new p.RelayClient(base,aCred);await a.initialize()
  async function pair(){
   const invite={actor:p.newId(),verifier:p.newSecret()};await a.request('POST','/invite',{id:invite.actor,verifier:invite.verifier})
   const device=p.newId(),key=await p.mac(invite.verifier,'device:'+device)
   const creds={...aCred,device,verifier:key,admin:false},client=new p.RelayClient(base,creds)
   await client.request('POST','/join',{device},{invite});return client
  }
  const b=await pair(),c=await pair()
  runPython(prepare)
  const bytes=new Uint8Array(fs.readFileSync(path.join(fixture,'outgoing.json')))
  const encrypted=await crypto.sealWorkspacePackage(aCred.group,aCred.key,bytes)
  const offered=await r.uploadWorkspacePackage(a,encrypted,b.credentials.device,1,()=>true)
  assert(offered.parts===2)
  const response=await b.request('GET','/events?after=0')
  const wire=response.events.find(x=>x.ephemeral)
  assert(wire&&!wire.cipher.includes('synthetic-private-project'))
  const op=await p.decodeEvent(b.credentials,wire)
  assert(r.validWorkspaceOffer(op,b.credentials)&&!r.validWorkspaceOffer(op,c.credentials))
  assert(!r.validWorkspaceOffer({...op,actor:c.credentials.device},b.credentials))
  assert(!r.validWorkspaceOffer({...op,value:{...offered,expires:Date.now()-1}},b.credentials))
  assert.deepEqual(offered,op.value)
  const chunkPath='/chunks/'+offered.target+'/'+offered.transfer+'/0'
  const raw=await b.request('GET',chunkPath,undefined,{binary:true})
  assert(!new TextDecoder().decode(raw.slice(0,100)).includes('synthetic-private-project'))
  await assert.rejects(()=>c.request('GET',chunkPath,undefined,{binary:true}),e=>e.status===403)
  const malicious={credentials:b.credentials,request:async(...args)=>{const x=await b.request(...args);if(args[0]==='GET'&&args[1].startsWith('/chunks/'))x[0]^=1;return x}}
  await assert.rejects(()=>r.fetchWorkspacePackage(malicious,offered,()=>true))
  const packet=await r.fetchWorkspacePackage(b,offered,()=>true)
  assert.deepEqual(packet,encrypted)
  assert.deepEqual(new Uint8Array(await crypto.unsealWorkspacePackage(aCred.group,aCred.key,packet)),bytes)
  // Store and fsync the ciphertext on the synthetic recipient before ACK.
  const file=path.join(fixture,'receiver-package')
  const fd=fs.openSync(file,'wx');fs.writeFileSync(fd,packet);fs.fsyncSync(fd);fs.closeSync(fd)
  assert.deepEqual(fs.readFileSync(file),Buffer.from(encrypted))
  fs.writeFileSync(path.join(fixture,'received.json'),Buffer.from(await crypto.unsealWorkspacePackage(aCred.group,aCred.key,packet)))
  runPython(apply)
  await r.acknowledgeWorkspacePackage(b,offered,()=>true)
  await assert.rejects(()=>b.request('GET',chunkPath,undefined,{binary:true}),e=>e.status===404)
  await assert.rejects(()=>r.uploadWorkspacePackage(a,encrypted,b.credentials.device,2,()=>false))
 }finally{server.kill();await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(1000)])}
})
