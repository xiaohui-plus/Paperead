const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/update.ts'),'utf8').replaceAll('import.meta.env.DEV','false')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
const m={exports:{}}
function localRequire(id){if(id==='./mobile')return {isNativeMobileShell:()=>true};if(id==='../../package.json')return {version:'0.2.51'};if(id==='./updateProgress')return {};return require(id)}
new Function('module','exports','require',compiled)(m,m.exports,localRequire)
test('Settings Android path calls stable endpoint and binds install to verified manifest version and SHA',async()=>{
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Mozilla Android 16'}})
 globalThis.localStorage={getItem:()=>null,setItem:()=>{}}
 const calls=[],manifest={current:'0.2.51',latest:'0.2.52',has_update:true,url:'https://paperead.cn/updates/stable/artifacts/v0.2.52/Paperead_0.2.52_android-arm64.apk',sha256:'a'.repeat(64),size:25000000,source:'official'}
 globalThis.window={__TAURI_INTERNALS__:{invoke:async (cmd,args)=>{calls.push([cmd,args]);return cmd==='check_apk_update'?manifest:{status:'installer_opened'}}}}
 const info=await m.exports.checkUpdate(true)
 assert.deepEqual(calls[0],['check_apk_update',{endpoints:['https://paperead.cn/updates/stable/android.json','https://gitee.com/deng_xiaohui/paperead/releases/download/latest/android.json']}])
 assert.equal(await m.exports.installUpdateInApp(info),'0.2.52')
 assert.equal(calls[1][0],'install_apk_update')
 assert.deepEqual(calls[1][1],{url:manifest.url,fallbackUrls:[],sha256:manifest.sha256,version:'0.2.52',size:manifest.size})
 await assert.rejects(m.exports.installUpdateInApp({...info,sha256:''}))
 await assert.rejects(m.exports.installUpdateInApp({...info,latest:'0.2.50'}))
 assert.equal(calls.length,2)
})
