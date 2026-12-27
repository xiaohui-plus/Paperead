const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('../web/node_modules/typescript')
function load(name, mocks) {
  const filename=path.join(__dirname,'../web/src/lib',name+'.ts')
  const code=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const module={exports:{}}
  new Function('require','module','exports',code)(name=>{if(name in mocks)return mocks[name];throw Error('Unexpected module '+name)},module,module.exports)
  return module.exports
}
function loadLocalPdfText(){
  const math=load('math',{'katex':{default:require('../web/node_modules/katex')}})
  return load('localPdfText',{'./localPdfMath':load('localPdfMath',{'./math':math})})
}
test('literal mobile key routes to native; references use authenticated peer or fail closed',async()=>{
  let connected=true, nativeCalls=0, backendCalls=0
  class Channel{}
  const cfg={baseUrl:'https://example.invalid/v1',apiKey:'synthetic-123456',model:'test'}
  let payload
  const mod=load('localLlm',{
    '@tauri-apps/api/core':{Channel,invoke:async(cmd,args)=>{
      assert.equal(cmd,'llm_stream');nativeCalls++;args.onEvent.onmessage({type:'delta',text:'native'});args.onEvent.onmessage({type:'done'})
    }},
    './mobile':{isNativeMobileShell:()=>true,apiFetch:async(url,init)=>{
      backendCalls++;assert.equal(url,'/api/reading/prompt/stream');payload=JSON.parse(init.body)
      assert.equal(new Headers(init.headers).get('x-paperead-local-action'),'reading-prompt')
      return new Response('data: {"type":"delta","text":"paired"}\n\ndata: {"type":"done"}\n\n',{headers:{'content-type':'text/event-stream'}})
    }},
    './connectivity':{canRunLocally:()=>true,serverReachable:async()=>connected},
  })
  const execute=config=>mod.streamLocalChat({config,messages:[{role:'user',content:'synthetic text'}],onDelta:()=>{}})
  assert.equal(await execute(cfg),'native')
  assert.equal(await execute({...cfg,apiKey:'stored:model:a'}),'paired')
  assert.equal(payload.config.api_key,'stored:model:a')
  assert.equal(nativeCalls,1);assert.equal(backendCalls,1)
  const whole='Synthetic paper. '.repeat(3600)+'FINAL SECTION'
  assert.equal(await mod.streamLocalChat({config:{...cfg,apiKey:'stored:model:a'},messages:[{role:'system',content:'Read the complete paper'},{role:'user',content:whole}],onDelta:()=>{}}),'paired')
  assert.equal(payload.messages.at(-1).content,whole)
  assert.equal(backendCalls,2)
  await assert.rejects(()=>mod.streamLocalChat({config:cfg,messages:[{role:'user',content:'X'.repeat(240001)}],onDelta:()=>{}}))
  await assert.rejects(()=>mod.streamLocalChat({config:cfg,messages:[{role:'system',content:'X'.repeat(30000)},{role:'user',content:'X'.repeat(240000)}],onDelta:()=>{}}))
  connected=false
  await assert.rejects(()=>execute({...cfg,apiKey:'stored:model:a'}))
  assert.equal(nativeCalls,1);assert.equal(backendCalls,2)
})
test('text layer blocks preserve page geometry and exact highlight source quotes',()=>{
  const pdf=loadLocalPdfText()
  const blocks=pdf.textLayerBlocks([
    {str:'A synthetic paper',transform:[10,0,0,-10,50,80],width:90,height:10,hasEOL:true},
    {str:'with evidence.',transform:[10,0,0,-10,50,94],width:75,height:10,hasEOL:true},
    {str:'Second column.',transform:[10,0,0,-10,310,80],width:75,height:10,hasEOL:true}
  ],2,600,800,x=>x)
  assert.equal(blocks.length,2)
  assert.equal(blocks[0].text,'A synthetic paper with evidence.')
  assert.deepEqual(blocks[0].bbox,[50,70,140,94])
  assert.equal(blocks[0].page,2)
  const ai=load('localReadingAi',{'./localLlm':{},'./localSearch':{},'./offlineStore':{},'./readingGuideFormat':load('readingGuideFormat',{})})
  blocks[0].translated='Synthetic translation'
  const valid={block_id:blocks[0].id,category:'method',quote_en:'synthetic paper',quote_zh:'Synthetic'}
  const results=ai.verifyLocalHighlights({blocks},2,[valid,valid,{...valid,quote_en:'made-up quote'},{...valid,block_id:'other'},{...valid,category:'bogus'}])
  assert.equal(results.length,1)
  assert.equal(results[0].start,2)
  assert.equal(results[0].zh_start,0)
})

test('actual synthetic PDF text layer yields words and correct page anchors', async()=>{
  const { getDocument, Util }=await import('../web/node_modules/pdfjs-dist/legacy/build/pdf.mjs')
  const content='BT /F1 12 Tf 40 700 Td (Synthetic PDF paragraph with evidence.) Tj ET'
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+content.length+' >>\nstream\n'+content+'\nendstream',
  ]
  let raw='%PDF-1.4\n', offsets=[0]
  for(let i=0;i<objects.length;i++){offsets.push(raw.length);raw+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n'}
  const xref=raw.length
  raw+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')
  raw+='trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF'
  const task=getDocument({data:new Uint8Array(Buffer.from(raw)),disableFontFace:true,isEvalSupported:false,
    standardFontDataUrl:path.resolve(__dirname,'../web/node_modules/pdfjs-dist/standard_fonts').replaceAll('\\','/')+'/'})
  try{
    const doc=await task.promise,page=await doc.getPage(1),viewport=page.getViewport({scale:1})
    const text=await page.getTextContent()
    const {textLayerBlocks}=loadLocalPdfText()
    const blocks=textLayerBlocks(text.items,1,viewport.width,viewport.height,m=>Util.transform(viewport.transform,m))
    assert.equal(blocks[0].text,'Synthetic PDF paragraph with evidence.')
    assert.equal(blocks[0].page,1)
    assert.equal(blocks[0].bbox[0],40)
    assert.equal(blocks[0].bbox[3],100)
  }finally{await task.destroy()}
})
