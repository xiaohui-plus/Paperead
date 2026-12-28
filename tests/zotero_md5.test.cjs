const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const ts=require('../web/node_modules/typescript')
const source=fs.readFileSync(path.resolve(__dirname,'../web/src/lib/zoteroMd5.ts'),'utf8')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,require)
test('Zotero upload checksum matches MD5 across block boundaries',()=>{
 for(const n of [0,1,55,56,57,63,64,65,511,1024,4097,250000]){
  const bytes=crypto.randomBytes(n)
  assert.equal(m.exports.zoteroMd5(bytes),crypto.createHash('md5').update(bytes).digest('hex'))
 }
})
