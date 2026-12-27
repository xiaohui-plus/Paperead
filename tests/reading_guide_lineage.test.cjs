const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript')
function load(name,provided={}){
 const filename=path.resolve(__dirname,'../web/src/lib/'+name+'.ts')
 const js=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const m={exports:{}};new Function('module','exports','require',js)(m,m.exports,x=>provided[x]??require(x));return m.exports
}
const fmt=load('readingGuideFormat'), lineage=load('localLineage',{'./readingGuideFormat':fmt})
const content={summary:'研究了图神经网络。',oneliner:'图结构学习',domains:['图学习'],difficulty:{stars:99,minutes:0},overview:{problem:'预测连接',approach:'构建模型',findings:['观察到变化']},glossary:[{en:'Graph',zh:'图',kind:'term',explain:'节点与边'}],outline:[{section:'引言',what:'背景'}],questions:['核心方法是什么？']}
test('guide parses exact JSON, fenced prose, think prefix and wrapper into same structured cards',()=>{
 for(const raw of [JSON.stringify(content),'Here is the result:\n```json\n'+JSON.stringify(content)+'\n```\nDone','<think>not for display</think>\n'+JSON.stringify(content),JSON.stringify({guide:content})]){
  const guide=fmt.parseGuideResponse(raw);assert.equal(guide.summary,content.summary);assert.equal(guide.overview.problem,'预测连接');assert.equal(guide.glossary[0].en,'Graph');assert.equal(guide.difficulty.stars,5)
 }
})
test('old raw JSON summary cache is repaired; malformed/unknown JSON never becomes visible',()=>{
 const cached={status:'ready',summary:'Model output:\n```json\n'+JSON.stringify(content)+'\n```',degraded:true,domains:[],difficulty:{},prereqs:[],path:[]}
 assert.equal(fmt.normalizeGuide(cached).summary,content.summary)
 assert.equal(fmt.normalizeGuide('{ "summary": "broken'),null)
 assert.equal(fmt.normalizeGuide('Here follows JSON: {"unexpected": 42}'),null)
 assert.equal(fmt.normalizeGuide({summary:'<think>internal</think>{"unexpected":42}'}),null)
 assert.equal(fmt.normalizeGuide({summary:'正常中文摘要。',difficulty:{stars:-1},glossary:[null,{en:'Graph'}]}).difficulty.stars,3)
 assert.throws(()=>fmt.parseGuideResponse(' ```json\n{"summary":'),/导读结构/)
})
test('backend rich guide fields remain structured; malformed array entries are discarded',()=>{
 const guide=fmt.normalizeGuide({...content,prereqs:[null,{concept:'图',paper:{title:'原论文',year:2024},why:'了解基础'}],path:[{title:'本文',kind:'paper',minutes:18}],glossary:[{},null,...content.glossary]})
 assert.equal(guide.prereqs[0].paper.title,'原论文')
 assert.equal(guide.path[0].kind,'paper')
 assert.equal(guide.glossary.length,1)
})
const paper={blocks:[
 {id:'intro',page:1,kind:'para',section:'',text:'Graphs are commonly studied in previous work [1, 2]. The authors compare methods.',translated:'图是先前研究中的常见对象。'},
 {id:'no',page:2,kind:'para',text:'This sentence contains no citation.'},
 {id:'author',page:3,kind:'para',text:'This related approach was considered previously (Smith et al., 2024).'},
 {id:'ref-heading',page:4,kind:'heading',text:'References'},
 {id:'ref',page:4,kind:'para',text:'[1] Smith and others. Example work. 2024.'}
]}
test('lineage evidence has only real original fragments and pages, separates references',()=>{
 const rows=lineage.collectLocalCitationEvidence(paper)
 assert.deepEqual(rows.map(x=>[x.blockId,x.page,x.kind]),[['intro',1,'citation'],['author',3,'citation'],['ref',4,'reference']])
 assert.deepEqual(rows[0].markers,['[1, 2]'])
 assert(rows.every(row=>paper.blocks.some(block=>block.id===row.blockId&&block.text.includes(row.original))))
 assert.match(lineage.evidenceDescription(rows[0]),/不推断文献关系/)
})
test('rejects invented evidence, foreign IDs, English-only explanation and duplicated claims',()=>{
 const items=lineage.collectLocalCitationEvidence(paper)
 const valid={id:items[0].id,quote:'Graphs are commonly studied',explanation:'该段说明此前已有图相关研究。'}
 const results=lineage.validateLocalCitationExplanations([valid,{...valid,id:'not-real'},{id:items[1].id,quote:'fake quote',explanation:'虚构来源。'},{...valid,explanation:'English only'},valid],items)
 assert.deepEqual(results,[valid]);assert.deepEqual(lineage.parseLocalCitationExplanations('```json\n'+JSON.stringify([valid])+'\n```',items),[valid])
 assert.notEqual(lineage.citationEvidenceKey(items),lineage.citationEvidenceKey(items.slice(1)))
})
