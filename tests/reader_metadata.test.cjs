const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=fs.readFileSync(path.join(__dirname,'../web/src/lib/readerMetadata.ts'),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const m={exports:{}};new Function('module','exports',code)(m,m.exports)
const {mergeExtractedMetadata,readerMetadata}=m.exports
const make=(fields={})=>({paper_id:'localpdf-fixture',title:'Article',authors:'',affiliation:'',page_count:4,columns:1,glossary:{},blocks:[],...fields})
test('collapse only real nonempty bibliographic facts and translated document title',()=>{
 const paper=make({blocks:[{kind:'title',text:'Article',translated:'论文'},{kind:'author',text:'Alice & Bob'},{kind:'affiliation',text:'University'}]})
 const data=readerMetadata(mergeExtractedMetadata(paper,{bibliography:{doi:'https://doi.org/10.5555/example',year:'2025',venue:'Fixture proceedings',keywords:['Test','Test','Design']}}))
 assert.equal(data.titleZh,'论文');assert.equal(data.authors,'Alice & Bob');assert.equal(data.affiliation,'University')
 assert.deepEqual(data.fields.map(x=>x.label),['作者','作者单位','期刊 / 会议','发表年份','DOI','关键词'])
 assert.equal(data.fields.at(-2).value,'10.5555/example');assert.equal(data.fields.at(-1).value,'Test；Design')
})
test('absent or invalid fields remain absent and existing valid metadata is retained',()=>{
 const p=make({authors:'Actual author',bibliography:{year:'2024'}})
 const next=mergeExtractedMetadata(p,{authors:'unknown',bibliography:{doi:'not a DOI',year:'December 2026',keywords:[]}})
 assert.equal(next.authors,'Actual author');assert.equal(next.bibliography.year,'2024');assert.equal(next.bibliography.doi,undefined)
 assert.deepEqual(readerMetadata(make()).fields,[])
 assert.deepEqual(readerMetadata(make({bibliography:{keywords:'invalid formatted input'}})).fields,[])
})
