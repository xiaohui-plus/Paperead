const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript');const file=path.resolve(__dirname,'../web/src/lib/pdfInkEdit.ts');const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,require)
const {lassoHits,inkBox,moveInk,scaleInk,transformInk,snapInkShape}=m.exports
const stroke={points:[[.1,.5],[.9,.5]],width:4,color:'#000',opacity:1,ink:{mode:'pressure',version:1,width:600,height:800,pressure:[.2,.8]}}
test('lasso intersects continuous sparse stroke, not nearby non-intersection',()=>{
 const poly=[{x:.4,y:.4},{x:.6,y:.4},{x:.6,y:.6},{x:.4,y:.6}]
 assert(lassoHits([stroke],poly));assert(!lassoHits([{...stroke,points:[[.1,.1],[.9,.1]]}],poly))
 assert(lassoHits([{...stroke,points:[[.5,.5]]}],poly))
})
test('group move and uniform resize preserve pressure, page bounds, and source',()=>{
 const box=inkBox([stroke]),moved=moveInk(box,.6,.8)
 const result=transformInk([stroke],box,moved)[0]
 assert(result.points.every(p=>p.every(x=>x>=0&&x<=1)));assert.equal(result.width,4);assert.deepEqual(result.ink.pressure,[.2,.8])
 const b={x:.1,y:.1,w:.2,h:.2};const to=scaleInk(b,{x:.5,y:.5},{x:.3,y:.3},600,800)
 assert(Math.abs(to.w-.4)<1e-6);const scaled=transformInk([{...stroke,points:[[.1,.1],[.3,.3]]}],b,to)[0]
 assert(Math.abs(scaled.width-8)<1e-6);assert.deepEqual(stroke.points,[[.1,.5],[.9,.5]])
})
test('hold fitting recognizes line, rectangle, circle, triangle, rejects writing',()=>{
 const sample=(a,b,n=18)=>Array.from({length:n},(_,i)=>({x:a[0]+(b[0]-a[0])*i/(n-1),y:a[1]+(b[1]-a[1])*i/(n-1)}))
 const cycle=pts=>pts.flatMap((a,i)=>sample(a,pts[(i+1)%pts.length]))
 assert.equal(snapInkShape(sample([.1,.1],[.6,.2]),600,800).kind,'line')
 assert.equal(snapInkShape(cycle([[.2,.2],[.7,.2],[.7,.6],[.2,.6]]),600,800).kind,'rectangle')
 assert.equal(snapInkShape(Array.from({length:72},(_,i)=>({x:.5+.2*Math.cos(i*2*Math.PI/71),y:.5+.15*Math.sin(i*2*Math.PI/71)})),600,800).kind,'ellipse')
 assert.equal(snapInkShape(cycle([[.2,.6],[.45,.2],[.7,.6]]),600,800).kind,'triangle')
 assert.equal(snapInkShape(Array.from({length:35},(_,i)=>({x:.2+i*.01,y:.4+.06*Math.sin(i*.7)})),600,800),null)
})
