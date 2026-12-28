const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/update.ts'),'utf8').replaceAll('import.meta.env.DEV','false')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
const manifest={current:'0.2.51',latest:'0.2.53',has_update:true,availability:'available',notes:'fixture',pub_date:'',release_url:'https://paperead.cn/',url:'https://paperead.cn/updates/stable/artifacts/v0.2.53/Paperead_0.2.53_android-arm64.apk',sha256:'a'.repeat(64),size:2000}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function load(invoke){
 const m={exports:{}},cache=new Map()
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Mozilla Android 16'}})
 globalThis.localStorage={getItem:key=>cache.get(key)||null,setItem:(key,value)=>cache.set(key,value)}
 globalThis.window={__TAURI_INTERNALS__:{invoke}}
 function req(id){if(id==='./mobile')return {isNativeMobileShell:()=>true};if(id==='../../package.json')return {version:'0.2.51'};if(id==='./updateProgress')return {};return require(id)}
 new Function('module','exports','require',compiled)(m,m.exports,req)
 return {api:m.exports,cache}
}
test('automatic/manual checks coalesce, safe-withdrawn result is neutral and native version wins',async()=>{
 let checks=0;const {api}=load(async(cmd)=>{if(cmd==='plugin:app|version')return '0.2.51';if(cmd==='check_apk_update'){checks++;await delay(30);return {current:'0.2.51',has_update:false,availability:'unavailable',unavailable_reason:'暂无可用安全更新'}}})
 const [a,b]=await Promise.all([api.checkUpdate(false),api.checkUpdate(true)])
 assert.equal(checks,1);assert.equal(a.availability,'unavailable');assert.equal(b.has_update,false)
 assert.equal(await api.getCurrentVersion(),'0.2.51')
})
test('failed automatic checks remain silent and back off repeated startup; manual retries are allowed',async()=>{
 let calls=0;const {api}=load(async()=>{calls++;return {status:'error',error_code:'network',error:'请检查网络后重试。'}})
 assert.equal(await api.autoCheckUpdate(),null);assert.equal(await api.autoCheckUpdate(),null);assert.equal(calls,1)
 await assert.rejects(api.checkUpdate(true),e=>e.code==='network'&&e.message.includes('网络'))
 assert.equal(calls,2)
})
test('concurrent install is a single native request; progress uses bytes, cancel releases and retry succeeds',async()=>{
 let installs=0,finish,active=false
 const {api}=load(async(cmd)=>{
  if(cmd==='install_apk_update'){
   installs++;active=true
   if(installs===1)return new Promise(resolve=>{finish=resolve})
   active=false;return {status:'installer_opened'}
  }
  if(cmd==='get_apk_update_status')return {stage:'downloading',active,downloaded:800,total:2000,percent:40,attempt:1,source:'manual'}
  if(cmd==='cancel_apk_update'){active=false;finish({status:'error',error_code:'cancelled',error:'已取消更新'});return {stage:'cancelling',active:true}}
 })
 const progress=[]
 const p1=api.installUpdateInApp(manifest,p=>progress.push(p))
 const p2=api.installUpdateInApp(manifest)
 const settled=Promise.allSettled([p1,p2])
 await delay(420);assert.equal(installs,1);assert.ok(progress.some(p=>p.downloaded===800&&p.percent===40))
 await api.cancelApkUpdate()
 for(const result of await settled){assert.equal(result.status,'rejected');assert.equal(result.reason.code,'cancelled')}
 assert.equal(await api.installUpdateInApp(manifest),'0.2.53');assert.equal(installs,2)
})
test('permission is an explicit separate action, installer-opened is not an installation success',async()=>{
 const calls=[]
 const {api}=load(async(cmd)=>{calls.push(cmd);if(cmd==='install_apk_update')return {status:'error',error_code:'permission_required',error:'请先允许安装未知应用'};if(cmd==='open_apk_install_settings')return {status:'opened'}})
 const progress=[]
 await assert.rejects(api.installUpdateInApp(manifest,p=>progress.push(p)),e=>e.code==='permission_required')
 assert.ok(progress.some(p=>p.stage==='permission-required'&&p.active===false))
 assert.deepEqual(calls,['install_apk_update'])
 await api.openApkInstallSettings();assert.equal(calls.at(-1),'open_apk_install_settings')
})
