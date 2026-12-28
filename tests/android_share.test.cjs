const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('../web/node_modules/typescript')
const filename = path.resolve(__dirname,'../web/src/lib/androidShare.ts')
const js = ts.transpileModule(fs.readFileSync(filename,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText
const id = 'a'.repeat(64), item={id,name:'论文.pdf',size:262144+18}
function client(overrides={}) {
  const calls=[], events=[], saved=new Map(), m={exports:{}}
  const bytes=Buffer.alloc(item.size, 0x41);bytes.write('%PDF-1.7')
  const command=async(_,args)=>{
    calls.push(args)
    if(overrides.invoke) return overrides.invoke(args,bytes)
    if(args.operation==='list')return {items:[item],staging:false,errors:0}
    if(args.operation==='read')return {data:bytes.subarray(args.offset,args.offset+args.size).toString('base64')}
    return {ok:true}
  }
  const mockStore={
    hasOffline:async key=>saved.has(key),
    importLocalPdf:async(file,metadata,digest)=>{
      if(overrides.failCommit) throw Error('commit failed')
      assert.equal(file.name,item.name)
      assert.equal(digest,id)
      assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes)
      saved.set('localpdf-shared-'+digest,file)
    }
  }
  new Function('module','exports','require','window','navigator',js)(
    m,m.exports,name=>name==='@tauri-apps/api/core'?{invoke:command}:name==='./mobile'?{isNativeMobileShell:()=>true}:name==='./offlineStore'?mockStore:require(name),
    {dispatchEvent:e=>events.push(e.type)},{userAgent:'Android 17'})
  return {api:m.exports,calls,events,saved}
}
test('cold/warm inbox listing is bounded and Android-only',async()=>{
  const f=client(); assert.equal(f.api.supportedAndroidShare(),true)
  assert.deepEqual((await f.api.listSharedPdfs()).items,[item])
  const malformed=client({invoke:()=>({items:[{...item,id:'../path'}],staging:false})})
  await assert.rejects(malformed.api.listSharedPdfs())
  const tooLarge=client({invoke:()=>({items:[{...item,size:201*1024*1024}],staging:false})})
  await assert.rejects(tooLarge.api.listSharedPdfs())
})
test('copies exact chunk bytes, local commit before discard, replay skips reading',async()=>{
  const f=client();const progress=[]
  assert.equal(await f.api.saveSharedPdf(item,v=>progress.push(v)),'saved')
  assert.deepEqual(f.calls.map(r=>r.operation),['read','read','discard'])
  assert.deepEqual(f.calls.filter(r=>r.operation==='read').map(r=>r.size),[262144,18])
  assert.deepEqual(progress,[262144,item.size])
  assert.deepEqual(f.events,[f.api.ANDROID_SHARED_PDF_IMPORTED])
  assert.equal(await f.api.saveSharedPdf(item),'duplicate')
  assert.deepEqual(f.calls.map(r=>r.operation),['read','read','discard','discard'])
  assert.equal(f.saved.size,1)
})
test('failed parse/storage leaves native pending for retry, no library event',async()=>{
  const f=client({failCommit:true})
  await assert.rejects(f.api.saveSharedPdf(item))
  assert.equal(f.calls.some(r=>r.operation==='discard'),false);assert.equal(f.events.length,0)
})
test('native malformed chunk and path traversal rejected before commit',async()=>{
  const f=client({invoke:()=>({data:'YQ=='})})
  await assert.rejects(f.api.saveSharedPdf(item))
  assert.equal(f.saved.size,0);assert.equal(f.calls.length,1)
  await assert.rejects(f.api.discardSharedPdf('../private.pdf'))
  assert.equal(f.calls.length,1)
})
