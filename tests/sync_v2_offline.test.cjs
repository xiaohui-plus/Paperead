const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const transpile=name=>ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../web/src/lib/'+name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
function load(name,mocks={},globals={}){
 const module={exports:{}}
 new Function('module','exports','require',...Object.keys(globals),transpile(name))(module,module.exports,key=>{assert(key in mocks,`Unexpected import ${key}`);return mocks[key]},...Object.values(globals))
 return module.exports
}
const protocol=load('syncV2Protocol')
const group='a'.repeat(32),device='b'.repeat(32),peer='c'.repeat(32),id='d'.repeat(32),key=protocol.newSecret(),creds={group,device,key,verifier:protocol.newSecret(),lan:[],cloud:protocol.CLOUD_SYNC,admin:false}
const folder={id:'e'.repeat(32),actor:peer,clock:9,kind:'folder',key:'folder:'+id,value:{name:'Offline receipt',createdAt:1},base:null,deleted:false,ephemeral:false}
function harness(saved,incoming){
 let current=structuredClone(saved),queue=incoming.slice(),created=[],calls=[]
 const indexedDB={open:()=>{const request={};queueMicrotask(()=>{request.result={close(){},transaction(){const tx={objectStore(){return {get(){const req={};queueMicrotask(()=>{req.result=structuredClone(current);req.onsuccess()});return req},put(value){current=structuredClone(value);queueMicrotask(()=>tx.oncomplete())}}}};return tx}};request.onsuccess()});return request}}
 const api=load('syncV2',{
  './mobile':{isMobileShell:()=>true},'./library':{},'./offlineStore':{listOffline:async()=>[]},
  './localPdfState':{listLocalFolders:()=>created,readAllLocalSyncState:async()=>new Map(),isLocalFolder:()=>true,createLocalFolder:name=>{const f={id:'local-folder',name,created_at:1};created.push(f);calls.push('materialize');return f}},
  './syncV2Protocol':{...protocol,RelayClient:class{async health(){calls.push('offline-probe');return false}}},'./syncV2P2P':{},
  './syncV2Background':{drainNativeSyncBackground:async()=>({events:queue,accepted:[]}),publishNativeSyncBackground:async()=>{},confirmNativeSyncBackground:async(group,device,events)=>{for(const wireId of events)assert.equal(current.records[folder.key].id,wireId,'receipt may be removed only after durable save');queue=[];calls.push('confirm')}},
  './nutstore':{pumpNutstore:async()=>{}}, './workspaceTransferRelay':{}, './workspaceTransferApi':{}, './workspaceAutoWatch':{}
 },{indexedDB,window:{dispatchEvent(){}},document:{hidden:false}})
 return {api,created,calls,saved:()=>current}
}
const initial=()=>({version:2,credentials:creds,clock:0,records:{},baseline:{},docs:{},folders:{},hashes:{},outbox:{},cursors:{lan:0,cloud:0},downloads:{},served:{},deletes:[],peers:{}})
test('native background folder receipt materializes when foreground starts offline',async()=>{
 const wire=await protocol.encodeEvent({...creds,device:peer},folder),h=harness(initial(),[wire])
 await h.api.tick()
 assert.deepEqual(h.created.map(f=>f.name),['Offline receipt'])
 assert.equal(h.saved().folders[id],'local-folder')
 assert.deepEqual(h.calls,['confirm','materialize','offline-probe'])
 await h.api.tick();assert.equal(h.created.length,1,'retry must not duplicate the folder')
 assert.equal(h.api.syncV2Status().route,null)
})
test('persisted remote operation left by an earlier interrupted tick materializes offline',async()=>{
 const saved=initial();saved.records[folder.key]=folder
 const h=harness(saved,[]);await h.api.tick()
 assert.deepEqual(h.created.map(f=>f.name),['Offline receipt'])
 assert.deepEqual(h.calls,['materialize','offline-probe'])
 assert.equal(h.saved().folders[id],'local-folder')
})
