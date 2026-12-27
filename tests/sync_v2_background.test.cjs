const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=path.resolve(__dirname,'../web/src/lib/syncV2Background.ts')
const compiled=ts.transpileModule(fs.readFileSync(source,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const cloud='https://paperead.cn/api/paperead/sync-v2'
const group='a'.repeat(32),device='b'.repeat(32),verifier='c'.repeat(64)
function load(native=true, invoke=async()=>({result:'{}'})){
 const m={exports:{}}
 const requireMock=name=>name==='@tauri-apps/api/core'?{invoke}:{CLOUD_SYNC:cloud}
 new Function('module','exports','require','window','navigator',compiled)(m,m.exports,requireMock,native?{__TAURI_INTERNALS__:{}}:{},{userAgent:'Android',platform:'Linux',maxTouchPoints:1})
 return m.exports
}
const wire=(id,ephemeral=false)=>({id:id.repeat(32),actor:device,tag:'0'.repeat(64),clock:1,cipher:'ciphertext',ephemeral})
const snapshot={credentials:{group,device,verifier,cloud,key:'plaintext AES key never published'},cursors:{cloud:3},outbox:{a:{wire:wire('a'),sent:{}},b:{wire:wire('b',true),sent:{}},c:{wire:wire('c'),sent:{cloud:true}}}}
test('publish includes only paired encrypted pending metadata, not group AES key, sent or ephemeral events',async()=>{
 const calls=[],api=load(true,async(command,args)=>{calls.push([command,JSON.parse(args.payload)]);return {result:'{}'}})
 await api.publishNativeSyncBackground(snapshot);await api.publishNativeSyncBackground(snapshot)
 assert.equal(calls.length,1)
 const [command,payload]=calls[0]
 assert.equal(command,'native_sync_background');assert.equal(payload.enabled,true)
 assert.deepEqual(payload.outgoing,[snapshot.outbox.a.wire])
 assert(!JSON.stringify(payload).includes(snapshot.credentials.key));assert.equal(payload.cursor,3)
 await api.publishNativeSyncBackground({...snapshot,paused:true})
 assert.deepEqual(calls[1][1],{action:'publish',group,device,enabled:false})
})
test('reject arbitrary cloud endpoint, browser no-op, older native shell fallback',async()=>{
 const calls=[],api=load(true,async(_,args)=>{calls.push(JSON.parse(args.payload));return {result:'{}'}})
 await api.publishNativeSyncBackground({...snapshot,credentials:{...snapshot.credentials,cloud:'https://example.org'}})
 assert.equal(calls[0].enabled,false);assert(!('verifier' in calls[0]))
 const browser=load(false,()=>{throw Error('not called')})
 await browser.publishNativeSyncBackground(snapshot)
 assert.deepEqual(await browser.drainNativeSyncBackground(group,device),{events:[],accepted:[]})
 const unsupported=load(true,async()=>{throw Error('old shell')})
 assert.deepEqual(await unsupported.drainNativeSyncBackground(group,device),{events:[],accepted:[]})
})
test('drain and explicit confirmation are separate; confirm is serialized after dequeue',async()=>{
 const calls=[],api=load(true,async(_,args)=>{const p=JSON.parse(args.payload);calls.push(p);return {result:JSON.stringify(p.action==='drain'?{events:[wire('a')],accepted:[wire('b').id]}:{})}})
 assert.deepEqual(await api.drainNativeSyncBackground(group,device),{events:[wire('a')],accepted:[wire('b').id]})
 assert.equal(calls.length,1)
 await api.confirmNativeSyncBackground(group,device,[wire('a').id],[wire('b').id])
 assert.deepEqual(calls[1],{action:'confirm',group,device,events:[wire('a').id],accepted:[wire('b').id]})
})
