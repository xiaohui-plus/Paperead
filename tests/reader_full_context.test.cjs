const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
const source=path.resolve(__dirname,'../web/src/lib/readerContext.ts')
const js=ts.transpileModule(fs.readFileSync(source,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
function load(fetch=global.fetch){
 const m={exports:{}};new Function('module','exports','require','fetch',js)(m,m.exports,require,fetch);return m.exports
}
const c=load()
const block=(id,page,text,extras={})=>({id,order:Number(id.replace(/\D/g,''))||0,page,kind:'para',section:'',text,translated:'',...extras})
const paper={title:'Synthetic study',authors:'Synthetic',page_count:15,blocks:Array.from({length:15},(_,i)=>block('b'+(i+1),i+1,('Unique page '+(i+1)+' content. ').repeat(145)))}
test('whole ordinary English paper fits once, all page tails retained; source math/table included',()=>{
 const p={...paper,blocks:[...paper.blocks,block('b16',15,'A |x| term.',{inline_math:[{start:2,end:5,latex:'\\frac{x}{y}',source:'|x|',fallback:false}]}),block('b17',15,'',{kind:'table',table_html:'<table><tr><td>Actual cell</td><td>0.72</td></tr></table>'}),block('b18',15,'Reference bibliography',{kind:'reference'})]}
 const result=c.buildReaderPaperContext(p,'summary','system overhead',65536)
 assert.equal(result.coverage.omitted,0);assert.equal(result.coverage.full,true);assert.equal(result.includedIds.size,p.blocks.length)
 assert.match(result.text,/Unique page 15 content/)
 assert.match(result.text,/\$\\frac\{x\}\{y\}\$/);assert.match(result.text,/Actual cell/);assert.match(result.text,/Reference bibliography/)
})
test('over-limit selection is honestly counted, within character and estimated token budget; missing pages are not full',()=>{
 const p={...paper,page_count:30,blocks:paper.blocks.map(x=>({...x,text:x.text.repeat(4)}))}
 const result=c.buildReaderPaperContext(p,'summary','overhead',16384)
 assert(result.coverage.omitted>0);assert(!result.coverage.full);assert.match(result.text,/上下文限制/)
 assert(result.text.length<240000);assert(c.estimatedTokens(result.text)+4000+1024<16384)
 const missing=c.buildReaderPaperContext({...paper,page_count:20},'summary','overhead',65536)
 assert.equal(missing.coverage.omitted,0);assert(!missing.coverage.full);assert.match(c.contextLabel(missing.coverage),/15\/20 页/)
})
test('official web sends exactly explicit user query as POST, no credentials or paper context, rejects unsafe URLs',async()=>{
 let request
 const mod=load(async(url,init)=>{request={url,init};return new Response(JSON.stringify({query:'ignored',provider:'OpenAlex',coverage:'public-knowledge',error:null,
 results:[{title:'Real test source',url:'https://example.org/source',snippet:'Public evidence',source:'OpenAlex'},
 {title:'Bad URL',url:'javascript:alert(1)',snippet:'bad',source:'bad'},
 {title:'Private creds',url:'https://abc:pass@example.com/a',snippet:'bad'}]}),{status:200})})
 const response=await mod.searchReaderWeb('graph neural networks')
 assert.equal(request.url,'https://paperead.cn/api/paperead/discover-v1/web/search')
 assert.equal(request.init.method,'POST')
 assert.deepEqual(JSON.parse(request.init.body),{q:'graph neural networks',limit:5})
 assert.equal(request.init.credentials,'omit');assert.equal(request.init.redirect,'error')
 assert.equal(response.results.length,1);assert.equal(response.coverage,'public-knowledge')
 assert.match(mod.webEvidenceText(response),/非全网/);assert.match(mod.webEvidenceText(response),/独立网页证据/)
})

test('Unicode codepoint math offsets preserve astral prose, reject wrong spans and do not duplicate cells',()=>{
 const unicode=block('b1',1,'🧪 A |x| then tail',{inline_math:[{start:4,end:7,latex:'x/y',source:'|x|',fallback:false},{start:8,end:12,latex:'WRONG',source:'bad match',fallback:false}]})
 const table=block('b2',1,'Actual cell 0.72',{kind:'table',table_html:'<table><tr><td>Actual cell</td><td>0.72</td></tr></table>'})
 const built=c.buildReaderPaperContext({...paper,page_count:2,blocks:[unicode,table]},'summary','overhead',32768)
 assert.match(built.text,/🧪 A \$x\/y\$ then tail/)
 assert(!built.text.includes('WRONG'))
 assert.equal(built.text.split('Actual cell').length-1,1)
 assert.match(c.contextLabel(built.coverage),/文字提取不完整/)
})

test('paired local web provider uses only paired token; official fallback is credential-free',async()=>{
 const calls=[]
 const mod=load(async(url,init)=>{
  calls.push({url,init})
  const paired=url.startsWith('http://192.168.1.5')
  return new Response(JSON.stringify({provider:paired?'Paired research':'OpenAlex',coverage:paired?'public-knowledge':'web',error:null,
    results:[{title:'Actual evidence',url:'https://example.org/a',snippet:'Graph evidence',source:'Test'}]}),{status:200})
 })
 const r=await mod.searchReaderWeb('graph neural networks',undefined,{base:'http://192.168.1.5:8010',token:'paired-secret'})
 assert.equal(r.coverage,'web');assert.equal(calls.length,2)
 assert.equal(calls[0].url,'http://192.168.1.5:8010/api/reading/web/search')
 assert.equal(calls[0].init.headers['X-Paperead-Token'],'paired-secret')
 assert.equal(calls[1].url,'https://paperead.cn/api/paperead/discover-v1/web/search')
 assert.equal(calls[1].init.headers['X-Paperead-Token'],undefined)
 assert.deepEqual(JSON.parse(calls[1].init.body),{q:'graph neural networks',limit:5})
})
