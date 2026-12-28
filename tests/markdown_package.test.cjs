const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript'),JSZip=require('../web/node_modules/jszip')
const compiled=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../web/src/lib/markdownPackage.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,name=>{assert.equal(name,'jszip');return JSZip});const api=m.exports
async function archive(files){const z=new JSZip();for(const [name,data] of files)z.file(name,data,{createFolders:false});return new File([await z.generateAsync({type:'nodebuffer',compression:'DEFLATE'})],'fixture.zip')}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTiQAAAAASUVORK5CYII=','base64')
test('relative references preserve Chinese, spaces and percent encoding; reject URL and traversal',()=>{
 assert.equal(api.markdownResourcePath('./images/%E5%9B%BE%20%E7%89%87.png'),'images/\u56fe \u7247.png')
 for(const p of ['../a.png','a/../b.png','%2e%2e/a.png','a%2fb.png','a%5cb.png','/a.png','//example.com/a.png','https://example.com/a.png','C:/a.png','a\\b.png','file:///tmp/a.png','data:image/png;base64,AAAA','a/%00b.png'])assert.equal(api.markdownResourcePath(p),null,p)
})
test('ZIP imports exactly one original Markdown and safe relative resources, not siblings or active content',async()=>{
 const source=Buffer.from('# test\r\n![image](img/a.png)\r\n')
 const doc=await api.readMarkdownPackage(await archive([['notes/main.md',source],['notes/img/a.png',png],['notes/appendix.csv','x,y'],['notes/active.svg','<svg/>'],['notes/run.exe','exe'],['unrelated.png',png]]))
 assert.equal(doc.file.name,'main.md');assert.deepEqual(Buffer.from(await doc.file.arrayBuffer()),source)
 assert.deepEqual(doc.resources.map(r=>r.path),['img/a.png','appendix.csv'])
 assert.equal(doc.resources[0].blob.type,'image/png');assert.equal(doc.resources[1].image,false)
 assert.deepEqual(Buffer.from(await doc.resources[0].blob.arrayBuffer()),png)
})
test('reject traversal ZIP, multiple notes, fake image and oversized inflated asset',async()=>{
 await assert.rejects(()=>archive([['a.md','# X'],['../escape.png',png]]).then(api.readMarkdownPackage))
 await assert.rejects(()=>archive([['a.md','# X'],['b.md','# Y']]).then(api.readMarkdownPackage))
 await assert.rejects(()=>archive([['a.md','# X'],['evil.png','<script>alert(1)</script>']]).then(api.readMarkdownPackage))
 await assert.rejects(()=>archive([['a.md','# X'],['large.txt',Buffer.alloc(21*1024*1024)]]).then(api.readMarkdownPackage))
})
