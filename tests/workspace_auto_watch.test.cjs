const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const ts = require('../web/node_modules/typescript'), modules = {}
function load(name) {
 if(modules[name])return modules[name]
 const src=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/'+name+'.ts'),'utf8')
 const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const m={exports:{}};new Function('module','exports','require',js)(m,m.exports,request=>request.startsWith('./')?load(request.slice(2)):require(request));return modules[name]=m.exports
}
const {runWorkspaceWatch,WORKSPACE_WATCH_SEND_INTERVAL}=load('workspaceAutoWatch'),p=load('syncV2Protocol')
const payload={schema:1,entries:[{path:'selected.md',content:'synthetic'}]}
const now=1000000
const watch={projectId:'project',workspaceId:'workspace',target:'chosen-peer',paths:['selected.md'],digest:'old',lastSent:0}
function actions({binding={enabled:true,workspace_id:'workspace',cursor:7},data=payload,active=()=>true}={}){
 let reads=[],sends=[]
 return {reads,sends,active,status:async project=>{assert.equal(project,watch.projectId);return binding},
  selected:async(project,bound,paths)=>{reads.push({project,bound,paths});return data},
  send:async(plain,target,stillActive)=>{assert(stillActive());sends.push({plain:JSON.parse(new TextDecoder().decode(plain)),target})}}
}
test('explicit workspace watcher sends only chosen paths to chosen peer when changed',async()=>{
 const a=actions(),r=await runWorkspaceWatch(watch,a,now)
 assert.equal(r.status,'sent');assert.deepEqual(a.reads,[{project:'project',bound:{workspace_id:'workspace',cursor:7},paths:['selected.md']}])
 assert.deepEqual(a.sends,[{plain:payload,target:'chosen-peer'}])
 const digest=await p.sha256(new TextEncoder().encode(JSON.stringify(payload)))
 const b=actions(),unchanged=await runWorkspaceWatch({...watch,digest},b,now)
 assert.equal(unchanged.status,'unchanged');assert.deepEqual(b.sends,[])
})
test('changed root or binding pauses without reading source files; cooldown avoids file read',async()=>{
 for(const binding of [{enabled:true,workspace_id:'different',cursor:3},{enabled:true,root_changed:true,workspace_id:'workspace',cursor:3},{enabled:false}]){
  const a=actions({binding}),r=await runWorkspaceWatch(watch,a,now);assert.equal(r.status,'paused');assert.deepEqual(a.reads,[]);assert.deepEqual(a.sends,[])
 }
 const a=actions(),r=await runWorkspaceWatch({...watch,lastSent:now-WORKSPACE_WATCH_SEND_INTERVAL+1},a,now)
 assert.equal(r.status,'throttled');assert.deepEqual(a.reads,[])
})
test('cancellation during selected read does not send any package',async()=>{
 let enabled=true;const a=actions({active:()=>enabled})
 const selected=a.selected;a.selected=async(...args)=>{const value=await selected(...args);enabled=false;return value}
 const r=await runWorkspaceWatch(watch,a,now);assert.equal(r.status,'canceled');assert.deepEqual(a.sends,[])
})
