const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=fs.readFileSync(path.join(__dirname,'../web/src/lib/pdfOutline.ts'),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const m={exports:{}};new Function('module','exports',code)(m,m.exports)
const {headingOf,outlineFromBlocks,readPdfOutline}=m.exports
test('actual internal PDF bookmarks resolve named and explicit destinations; external and broken ignored',async()=>{
 const items=await readPdfOutline({numPages:15,getOutline:async()=>[
  {title:'Introduction',dest:'chap1',items:[{title:'Background',dest:[{num:5,gen:0}],items:[]}]},
  {title:'External',url:'https://example.org',items:[]},
  {title:'Broken',dest:[99],items:[]},
 ],getDestination:async()=>[2],getPageIndex:async()=>5})
 assert.deepEqual(items.map(x=>[x.title,x.page,x.level]),[['Introduction',3,1],['Background',6,2]])
})
test('fallback only returns real short text-layer headings and correct pages, no fictitious page entries',async()=>{
 const item=(str,y,size=10)=>({str,transform:[size,0,0,size,20,y],width:str.length*5,height:size,hasEOL:true})
 const doc={numPages:3,getOutline:async()=>null,getPage:async page=>({getTextContent:async()=>({items:page===1?[item('Abstract',700,12),item('This is a long sentence that will not be misidentified as a heading.',680),item('1 Introduction',650,12)]:page===2?[item('2.1 Architecture',700,12),item('The body of the research is written here in long form.',680)]:[item('References',700,12)]})})}
 const items=await readPdfOutline(doc)
 assert.deepEqual(items.map(x=>[x.title,x.page,x.level]),[['Abstract',1,1],['1 Introduction',1,1],['2.1 Architecture',2,2],['References',3,1]])
 assert.equal(headingOf('1 This is a random sentence with a period.'),null)
 assert.equal(headingOf('Page 12'),null)
 assert.deepEqual(await readPdfOutline(doc,()=>true),[])
 assert.deepEqual(outlineFromBlocks([{id:'a',kind:'para',text:'Introduction',page:4}]).map(x=>[x.title,x.page]),[['Introduction',4]])
})
