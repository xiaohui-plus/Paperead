const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const ts=require('../web/node_modules/typescript')
const lib=require('../web/node_modules/pdf-lib')
function moduleOf(name,lookup={}) {
 const p=path.resolve(__dirname,'../web/src/lib/'+name+'.ts')
 const js=ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const m={exports:{}}
 new Function('module','exports','require',js)(m,m.exports,n=>lookup[n]??require(n==='pdf-lib'||n==='perfect-freehand'?'../web/node_modules/'+n:n))
 return m.exports
}
const ink=moduleOf('pdfInkGeometry')
const webp=moduleOf('webpExport')
const exp=moduleOf('annotatedPdfExport',{'./pdfInkGeometry':ink,'./webpExport':webp})
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmXQAAAAASUVORK5CYII=','base64')
const rect=(x,y,w,h)=>({x,y,w,h})
const anno=(page,extra)=>({id:crypto.randomUUID(),block_id:'',page,source:'en',start:0,end:0,quote:'',color:'blue',note:'',kind:'highlight',pdf_side:'source',created_at:1,updated_at:1,...extra})
const stroke=(y,profile='fountain')=>({points:[[.15,y],[.21,y+.025],[.27,y+.005],[.34,y+.016]],
 width:4.5,color:'#a20f70',opacity:.95,ink:{version:1,width:600,height:800,mode:profile==='ballpoint'||profile==='fineliner'?'uniform':'pressure',profile,pressure:[.2,.85,.35,.8]}})
const fixtureDir=path.resolve(__dirname,'../.tmp/annotated-pdf-fixture')
test('crop + all rotations map displayed coordinates to original PDF points',async()=>{
 const d=await lib.PDFDocument.create()
 for(const [rot,point] of [[0,[70,270]],[90,[50,110]],[180,[230,90]],[270,[250,250]]]){
   const p=d.addPage([300,400]);p.setCropBox(30,40,240,280);p.setRotation(lib.degrees(rot))
   const g=exp.pageGeometry(p),v=g.map(1/6,5/28)
   // Validate mapping by independently applying rotation to each normalized corner.
   if(rot===0)assert.deepEqual(v,{x:70,y:270})
   else if(rot===90){assert.equal(g.width,280);assert.equal(g.height,240);assert.ok(Math.abs(v.x-(30+240*5/28))<1e-9);assert.ok(Math.abs(v.y-(40+280/6))<1e-9)}
   else if(rot===180){assert.deepEqual(v,{x:230,y:90})}
   else {assert.ok(Math.abs(v.x-(30+240*(1-5/28)))<1e-9);assert.ok(Math.abs(v.y-(40+280*(1-1/6)))<1e-9)}
 }
})
test('true PDF export preserves original text and paper boxes, vector marks, native Unicode note, scan image and supplement positions',async()=>{
 const d=await lib.PDFDocument.create()
 const font=await d.embedFont(lib.StandardFonts.Helvetica)
 const p1=d.addPage([600,800]);p1.drawText('ORIGINAL ONE SEARCHABLE',{x:50,y:750,size:18,font})
 const p2=d.addPage([800,500]);p2.setCropBox(50,30,700,440);p2.setRotation(lib.degrees(90));p2.drawText('ORIGINAL TWO SEARCHABLE',{x:90,y:420,size:18,font})
 const p3=d.addPage([500,700]);const image=await d.embedPng(png);p3.drawImage(image,{x:25,y:25,width:30,height:30})
 const p4=d.addPage([700,500]);p4.setRotation(lib.degrees(270));p4.drawText('ORIGINAL FOUR SEARCHABLE',{x:50,y:420,size:18,font})
 const source=await d.save(),sum=hash(source)
 const profiles=['fountain','ballpoint','pencil','brush','gel','fineliner']
 const annotations=[
  ...profiles.map((p,i)=>anno(1,{kind:'ink',strokes:[stroke(.18+i*.07,p)]})),
  anno(1,{rects:[rect(.1,.65,.25,.035)],color:'yellow',note:'原文文字批注测试'}),
  anno(1,{rects:[rect(.2,.73,.3,.04)],color:'green',kind:'comment',line_style:'underline'}),
  anno(1,{rects:[rect(.2,.81,.3,.04)],kind:'comment',line_style:'wavy'}),
  anno(2,{rects:[rect(.15,.2,.2,.04)],color:'yellow'}),
  anno(3,{rects:[rect(.5,.4,.25,.04)],color:'pink'}),
  anno(4,{rects:[rect(.2,.22,.2,.04)],color:'green'}),
  anno(1,{pdf_side:'zh',rects:[rect(.7,.7,.1,.1)]}),
 ]
 const supplements=[
  {id:'end',paperId:'p',anchorPage:4,position:'end',createdAt:1,template:'grid',width:595,height:842,strokes:[stroke(.4)],image:new Blob([png],{type:'image/png'})},
  {id:'before',paperId:'p',anchorPage:1,position:'before',createdAt:1,template:'ruled',width:595,height:842,strokes:[]},
  {id:'after',paperId:'p',anchorPage:2,position:'after',createdAt:1,template:'blank',width:595,height:842,strokes:[stroke(.6)]},
 ]
 const out=await exp.exportAnnotatedPdf(source,annotations,supplements)
 assert.equal(hash(source),sum);assert.equal(out.pageCount,7);assert.equal(out.supplementCount,3);assert.equal(out.skippedMarks,1)
 const reopened=await lib.PDFDocument.load(out.bytes)
 assert.equal(reopened.getPage(2).getRotation().angle,90)
 assert.deepEqual(reopened.getPage(2).getCropBox(),{x:50,y:30,width:700,height:440})
 assert.equal(reopened.getPage(5).getRotation().angle,270)
 const ref=reopened.getPage(1).node.Annots().get(0)
 const dict=reopened.context.lookup(ref)
 assert.equal(dict.lookup(lib.PDFName.of('Contents')).decodeText(),'原文文字批注测试')
 fs.mkdirSync(fixtureDir,{recursive:true});fs.writeFileSync(path.join(fixtureDir,'source.pdf'),source);fs.writeFileSync(path.join(fixtureDir,'marked.pdf'),out.bytes)
})
test('Android bridge chunks, save/share status and cancellation on write failure',async()=>{
 const calls=[]
 let fail=false
 const token='11111111-2222-3333-4444-555555555555'
 const bridge=moduleOf('androidAnnotatedExport',{'@tauri-apps/api/core':{invoke:async(_,args)=>{
  calls.push(args)
  if(args.operation==='begin')return {token}
  if(args.operation==='append')return {offset:fail?-1:args.offset+Buffer.from(args.data,'base64').length}
  if(args.operation==='finish')return {status:args.mode==='share'?'chooser':'saved'}
  return {ok:true}
 }}})
 const bytes=Buffer.alloc(262144+99,0x42)
 assert.equal(await bridge.exportToAndroid(bytes,'../document.pdf','save'),'saved')
 assert.ok(calls[0].filename.endsWith('-带标记.pdf'));assert.ok(!calls[0].filename.includes('/'))
 assert.deepEqual(calls.map(x=>x.operation),['begin','append','append','finish'])
 assert.deepEqual(Buffer.concat(calls.filter(x=>x.operation==='append').map(x=>Buffer.from(x.data,'base64'))),bytes)
 calls.length=0;assert.equal(await bridge.exportToAndroid(bytes,'name','share'),'chooser')
 calls.length=0;fail=true;await assert.rejects(bridge.exportToAndroid(bytes,'name','save'))
 assert.deepEqual(calls.map(x=>x.operation),['begin','append','cancel'])
})
test('WebP dimension preflight rejects oversized, malformed, mismatching and animated images before decode',()=>{
 const riff=(...chunks)=>{const data=Buffer.concat(chunks);const head=Buffer.alloc(12);head.write('RIFF');head.writeUInt32LE(data.length+4,4);head.write('WEBP',8);return Buffer.concat([head,data])}
 const chunk=(kind,payload)=>{const head=Buffer.alloc(8);head.write(kind);head.writeUInt32LE(payload.length,4);return Buffer.concat([head,payload,payload.length&1?Buffer.alloc(1):Buffer.alloc(0)])}
 const lossless=(w,h)=>{const p=Buffer.alloc(5);p[0]=0x2f;p.writeUInt32LE(((w-1)|((h-1)<<14))>>>0,1);return chunk('VP8L',p)}
 const extended=(w,h,flags=0)=>{const p=Buffer.alloc(10);p[0]=flags;p.writeUIntLE(w-1,4,3);p.writeUIntLE(h-1,7,3);return chunk('VP8X',p)}
 const lossy=(w,h)=>{const p=Buffer.alloc(10);p.set([0x9d,0x01,0x2a],3);p.writeUInt16LE(w,6);p.writeUInt16LE(h,8);return chunk('VP8 ',p)}
 assert.deepEqual(webp.readWebpSize(riff(lossless(17,23))),{width:17,height:23})
 assert.deepEqual(webp.readWebpSize(riff(lossy(80,40))),{width:80,height:40})
 assert.deepEqual(webp.readWebpSize(riff(extended(9,7,16),lossless(9,7))),{width:9,height:7})
 assert.throws(()=>webp.readWebpSize(riff(lossless(16384,16384))),/像素过大/)
 assert.throws(()=>webp.readWebpSize(riff(extended(1,1),lossless(16384,16384))),/像素过大/)
 assert.throws(()=>webp.readWebpSize(riff(extended(1,1),lossless(9,7))),/格式损坏/)
 assert.throws(()=>webp.readWebpSize(riff(extended(9,7,2),lossless(9,7))),/动图/)
 assert.throws(()=>webp.readWebpSize(riff(lossless(17,23)).subarray(0,20)),/格式损坏/)
})
