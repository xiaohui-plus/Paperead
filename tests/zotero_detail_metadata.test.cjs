const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/zoteroDetailMetadata.ts'),'utf8')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,require)
test('Zotero native metadata preserves real roles, tags and allowed fields as text',()=>{
 const data=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/zotero-detail-rich.json'),'utf8'))
 const result=m.exports.normalizeZoteroDetailMetadata(data)
 assert.equal(result.item_type,'journalArticle')
 assert.deepEqual(result.creators,[
  {role:'author',name:'Ada Lovelace',first_name:'Ada',last_name:'Lovelace'},
  {role:'editor',name:'Synthetic Institute'},
  {role:'translator',name:'Lin Wang',first_name:'Lin',last_name:'Wang'}
 ])
 assert.deepEqual(result.tags,['machine learning','中文论文'])
 for(const key of ['journalAbbreviation','series','seriesTitle','seriesText','seriesNumber','edition','numberOfVolumes','conferenceName','bookTitle','proceedingsTitle','university','institution','archive','archiveLocation','libraryCatalog','callNumber','rights','shortTitle','accessDate','extra'])assert.equal(result.fields[key],String(data[key]))
 assert.equal(result.fields.extra,'<b>literal text</b>\nCitation hint')
 for(const key of ['password','privateField','archiveToken','publisher','websiteTitle','issue'])assert.equal(Object.hasOwn(result.fields,key),false)
 assert.deepEqual(m.exports.normalizeZoteroDetailMetadata(null),{fields:{},item_type:'',creators:[],tags:[]})
})
