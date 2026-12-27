const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path')
const ts=require('../web/node_modules/typescript')
const compiled=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../web/src/lib/mobilePdfTranslation.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
let model={apiKey:'synthetic-test-key',baseUrl:'https://api.deepseek.com/v1',model:'deepseek-flash'}
const mod={exports:{}}
new Function('module','exports','require',compiled)(mod,mod.exports,n=>n==='./mobile'?{isNativeMobileShell:()=>true,loadMobileServer:()=>({base:'http://192.168.1.8:8010',token:'paired-test-token'})}:n==='./settings'?{answerModel:()=>model,toPayload:m=>({base_url:m.baseUrl,api_key:m.apiKey,model:m.model}),BASE_URL_OPTIONS:[{url:'https://api.deepseek.com/v1'}]}:require(n))
const {translationServer,newPdfJob,probePdfTranslation,uploadPdfTranslation,readPdfTranslationJob,hostedModelConfig}=mod.exports
test('official BYOK only sends literal test credential on explicitly submitted fixed HTTPS job',async()=>{
 const calls=[],orig=global.fetch
 try{
  const server=translationServer('official'),handle=newPdfJob(server)
  assert.equal(server.base,'https://translate.paperead.cn')
  assert(!JSON.stringify(handle).includes('synthetic-test-key'))
  global.fetch=async(url,opts)=>{calls.push({url,headers:opts.headers,redirect:opts.redirect});return new Response(JSON.stringify(calls.length===1?{ready:true}:{id:handle.id,status:'running'}),{status:200})}
  await probePdfTranslation('zh-Hans',undefined,'official')
  await uploadPdfTranslation(handle,'zh-Hans',new Blob(['%PDF synthetic']),new AbortController().signal)
  await readPdfTranslationJob(handle)
  assert(calls.every(c=>c.url.startsWith('https://translate.paperead.cn/api/paperead/pdf-translation-v1')&&c.redirect==='error'))
  assert.equal(calls[0].headers.get('X-Paperead-Model-Key'),null)
  assert.equal(calls[1].headers.get('X-Paperead-Model-Key'),'synthetic-test-key')
  assert.equal(calls[1].headers.get('X-Paperead-Token'),null)
  assert.equal(calls[2].headers.get('X-Paperead-Model-Key'),null)
  await assert.rejects(readPdfTranslationJob({...handle,base:'https://example.com'}))
  assert.equal(calls.length,3)
 }finally{global.fetch=orig}
})
test('reject env references, unsupported providers, and preserve paired endpoint',()=>{
 const orig=model
 try{model={...orig,apiKey:'stored:model:123'};assert.throws(hostedModelConfig)
 model={...orig,baseUrl:'https://evil.example/v1'};assert.throws(hostedModelConfig)
 const pair=translationServer('paired');assert.equal(pair.base,'http://192.168.1.8:8010');assert.equal(pair.token,'paired-test-token')
 }finally{model=orig}
})
