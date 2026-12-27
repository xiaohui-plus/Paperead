const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const filename=path.resolve(__dirname,'../web/src/lib/discovery.ts')
const compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
function fixture(native=true){
 const m={exports:{}},storage=new Map(),requests=[]
 const navigator={onLine:true}
 let responder=()=>new Response(JSON.stringify({value:42}),{status:200})
 const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)}
 const fetch=async(url,options)=>{requests.push({url,options});return responder(url,options)}
 new Function('module','exports','require','localStorage','navigator','fetch',compiled)(
  m,m.exports,name=>name==='./mobile'?{isNativeMobileShell:()=>native}:require(name),localStorage,navigator,fetch)
 return {client:m.exports,storage,requests,navigator,respond:fn=>responder=fn}
}
const valid=data=>!!data&&typeof data.value==='number'
test('native requests only selected official public endpoint and never forward credentials',async()=>{
 const f=fixture()
 const data=await f.client.discoveryJson('/api/scholar/daily?round=0',valid,{headers:{'X-Paperead-Token':'secret','Authorization':'secret'}})
 assert.equal(data.value,42)
 const {url,options}=f.requests[0]
 assert.equal(url,'https://paperead.cn/api/paperead/discover-v1/scholar/daily?round=0')
 assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.headers,undefined)
 await assert.rejects(()=>f.client.discoveryJson('/api/papers/private',valid))
 await assert.rejects(()=>f.client.discoveryJson('/api/scholar/daily?token=secret',valid))
 await assert.rejects(()=>f.client.discoveryJson('https://example.com/api/scholar/daily',valid))
 await assert.rejects(()=>f.client.discoveryJson('/api/scholar/import',valid,{method:'POST',body:'{}'}))
 assert.equal(f.requests.length,1)
})
test('public note POST sends only valid paths, never arbitrary payloads',async()=>{
 const f=fixture()
 await f.client.discoveryJson('/api/notes/catalog/descriptions',valid,{method:'POST',body:JSON.stringify({paths:['docs/C/F/example.md'],private:'secret'})})
 assert.deepEqual(JSON.parse(f.requests[0].options.body),{paths:['docs/C/F/example.md']})
 await assert.rejects(()=>f.client.discoveryJson('/api/notes/catalog/descriptions',valid,{method:'POST',body:JSON.stringify({paths:['D:/private/paper.md']})}))
 await assert.rejects(()=>f.client.discoveryJson('/api/notes/online?path=..%2Fprivate.md',valid))
 assert.equal(f.requests.length,1)
})
test('HTML success, malformed objects and offline fallback cannot crash views',async()=>{
 const f=fixture()
 f.respond(()=>new Response('<html>index</html>'))
 await assert.rejects(()=>f.client.discoveryJson('/api/notes/catalog/overview',valid))
 f.respond(()=>new Response('{}'))
 await assert.rejects(()=>f.client.discoveryJson('/api/notes/catalog/overview',valid))
 f.respond(()=>new Response('{"value":1}'))
 assert.equal((await f.client.discoveryJson('/api/notes/catalog/overview',valid)).value,1)
 f.respond(()=>{throw new TypeError('offline')})
 const data=await f.client.discoveryJson('/api/notes/catalog/overview',valid)
 assert.equal(data.value,1);assert.equal(data.discovery_cache,true)
 f.navigator.onLine=false
 const count=f.requests.length
 assert.equal((await f.client.discoveryJson('/api/notes/catalog/overview',valid)).discovery_cache,true)
 assert.equal(f.requests.length,count)
 await assert.rejects(()=>f.client.discoveryJson('/api/scholar/daily?round=0',valid))
})
test('desktop remains on relative API and never stores public fallback data',async()=>{
 const f=fixture(false)
 await f.client.discoveryJson('/api/scholar/daily?round=0',valid)
 assert.equal(f.requests[0].url,'/api/scholar/daily?round=0');assert.equal(f.storage.size,0)
})
