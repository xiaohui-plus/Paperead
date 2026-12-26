const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('../web/node_modules/typescript')
const Module = require('node:module')
const path = require('node:path')
function load(name) {
  const source = fs.readFileSync(path.join(__dirname, '../web/src/lib', name + '.ts'), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const mod = new Module(name, module); mod._compile(js, name + '.js')
  return mod.exports
}
const { flowViewport, lastFlowIndex, stableJobProgress, translationPollDelay, translationEstimate } = load('readerFlow')
const { FormulaQueue } = load('formulaQueue')
test('reflow viewport matches complete scan on 2000 ordered variable-height blocks with bounded layout reads', () => {
  let y = 40
  const rects = Array.from({ length: 2000 }, (_, i) => {
    const top = y; const bottom = top + 28 + i % 39
    y = bottom + i % 7
    return { top, bottom }
  })
  let maxReads=0
  for(const top of [-100, 0, 40, 1139, 2567, 60000, y-100, y+100]) {
    const bottom=top+580, anchor=top+140
    let reads=0
    const actual=flowViewport(rects.length,i=>{reads++;return rects[i]},top,bottom,anchor)
    const expected=rects.flatMap((rect,i)=>rect.bottom>top&&rect.top<bottom?[i]:[])
    const actualVisible=Array.from({length:actual.end-actual.start},(_,index)=>index+actual.start)
    const expectedAnchor=rects.findLastIndex(rect=>rect.top<=anchor)
    assert.deepEqual(actualVisible,expected)
    assert.equal(actual.index,expectedAnchor)
    assert.equal(lastFlowIndex(rects.length,i=>rects[i].top,anchor),expectedAnchor)
    assert(reads<=36,'layout reads: '+reads)
    maxReads=Math.max(maxReads,reads)
  }
  assert.deepEqual(flowViewport(0,()=>{throw Error('unexpected read')},0,100,10),{start:0,end:0,index:-1})
  console.log('Max block geometry reads per viewport:',maxReads,'(previously 4000)')
})
test('same job progress reuses prior object, real stage changes still repaint',()=>{
  const initial={done:1,total:30,failed:0,stage:'translate',stageDone:5,stageTotal:100}
  assert.equal(stableJobProgress(initial,{...initial}),initial)
  const next={...initial,stageDone:6}
  assert.equal(stableJobProgress(initial,next),next)
})
test('temporary polling errors have bounded exponential backoff; auth and missing job are never silently retried',()=>{
  assert.deepEqual([0,1,2,3,4].map(n=>translationPollDelay(new TypeError('network'),n)),[1200,2400,4800,9600,null])
  assert.equal(translationPollDelay(Object.assign(Error('server'),{status:503}),0),1200)
  assert.equal(translationPollDelay(Object.assign(Error('timeout'),{name:'TimeoutError'}),1),2400)
  assert.equal(translationPollDelay(Object.assign(Error('unauthorized'),{status:401}),0),null)
  assert.equal(translationPollDelay(Object.assign(Error('missing'),{status:404}),0),null)
  assert.match(translationEstimate(4,20,true),/预计 .+首次准备资源可能更久/)
})
test('formula queue limits concurrency, scopes keys, shares inflight work and skips formulas scrolled away',async()=>{
  const q=new FormulaQueue(2)
  let active=0,max=0,calls=0
  const resolver=[]
  const task=()=>new Promise(resolve=>{
    calls++;active++;max=Math.max(max,active)
    resolver.push(()=>{active--;resolve('x^2')})
  })
  const a=q.request('paper1:b1','v1',task,()=>true)
  const same=q.request('paper1:b1','v1',task,()=>true)
  const b=q.request('paper2:b1','v1',task,()=>true)
  let visible=true
  const c=q.request('paper1:b2','v1',task,()=>visible)
  visible=false
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(a,same)
  assert.equal(calls,2)
  resolver.forEach(resolve=>resolve())
  assert.deepEqual(await Promise.all([a,same,b,c]),['x^2','x^2','x^2',null])
  assert.equal(max,2)
  assert.equal(calls,2)
  assert.equal(await q.request('paper1:b1','v1',task,()=>true),'x^2')
  assert.equal(calls,2)
})
test('failed optional formula remains a screenshot, does not repeatedly hit the model, and can be retried', async()=>{
  const q=new FormulaQueue()
  let calls=0
  const fail=async()=>{calls++;throw Error('timeout')}
  assert.equal(await q.request('p:b','v1',fail,()=>true),null)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(await q.request('p:b','v1',fail,()=>true),null)
  assert.equal(calls,1)
  assert.equal(await q.request('p:b','v1',async()=>{calls++;return 'x'},()=>true,true),'x')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,2)
  assert.equal(q.get('p:b'),'x')
  assert.equal(await q.request('p:b','v1',async()=>{calls++;return 'y'},()=>true,true),'y')
  assert.equal(calls,3)
})
