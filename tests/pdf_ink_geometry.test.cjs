const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript');const file=path.resolve(__dirname,'../web/src/lib/pdfInkGeometry.ts');const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,n=>n==='perfect-freehand'?require('../web/node_modules/perfect-freehand'):require(n));const {smoothInkPath,savedInkPath,eraseInkStroke,validInk}=m.exports
const geom={version:1,width:600,height:800,mode:'pressure'}
const samples=p=>Array.from({length:21},(_,i)=>({x:.15+i*.028,y:.5,p}))
function spread(path){const ys=[...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map(m=>Number(m[2]));return Math.max(...ys)-Math.min(...ys)}
test('actual pressure changes filled stroke width; no pressure difference in uniform mode',()=>{
 const low=smoothInkPath(samples(.1),10,geom),high=smoothInkPath(samples(.9),10,geom)
 assert(low.endsWith('Z')&&high.endsWith('Z'));assert(spread(high)>spread(low)*1.3,[spread(low),spread(high)])
 assert.equal(smoothInkPath(samples(.1),10,{...geom,mode:'uniform'}),smoothInkPath(samples(.9),10,{...geom,mode:'uniform'}))
 const stored={points:samples(.7).map(p=>[p.x,p.y]),color:'#123456',width:6,opacity:.8,ink:{...geom,pressure:samples(.7).map(p=>p.p)}}
 assert.equal(savedInkPath(stored),smoothInkPath(samples(.7),6,geom));assert.equal(savedInkPath({...stored,ink:null}),null)
 assert.equal(validInk({...geom,pressure:[.5]},21),null)
})
test('dot and long stroke paths stay valid and bounded',()=>{
 assert(smoothInkPath([{x:.2,y:.2,p:.7}],3,geom).endsWith('Z'))
 const long=Array.from({length:20000},(_,i)=>({x:.1+i*.00004,y:.5+Math.sin(i/130)*.02,p:.5}))
 const result=smoothInkPath(long,3,geom)
 assert(result.endsWith('Z')&&!/NaN|Infinity/.test(result)&&result.length<250000,result.length)
})
test('pixel eraser crosses a sparse line between vertices, preserves interpolated pressure and untouched strokes',()=>{
 const stroke={points:[[.1,.5],[.9,.5]],width:4,color:'#000',opacity:1,ink:{...geom,pressure:[.2,.8]}}
 const results=eraseInkStroke(stroke,{x:.5,y:.5},600,800,25,'pixel')
 assert.equal(results.length,2);assert(results[0].points.at(-1)[0]<.5&&results[1].points[0][0]>.5)
 assert.equal(results[0].ink.pressure.length,results[0].points.length);assert.equal(results[1].ink.pressure.length,results[1].points.length)
 assert(results[0].ink.pressure.at(-1)>.2&&results[1].ink.pressure[0]<.8)
 assert.equal(eraseInkStroke(stroke,{x:.5,y:.5},600,800,25,'stroke').length,0)
 assert.equal(eraseInkStroke(stroke,{x:.5,y:.8},600,800,25,'pixel')[0],stroke)
 const legacy={...stroke,ink:undefined};assert.equal(eraseInkStroke(legacy,{x:.5,y:.5},600,800,25,'pixel').length,2)
})


test('tablet nib profiles change geometry and preserve their identity through erasing and reload',()=>{
 const inputs=samples(.45)
 const styles=['fountain','ballpoint','pencil','brush','gel','fineliner']
 const paths=styles.map(profile=>smoothInkPath(inputs,6,{...geom,profile}))
 assert.equal(new Set(paths).size,styles.length)
 const profile='brush';const meta={...geom,profile,pressure:inputs.map(p=>p.p)}
 const stroke={points:inputs.map(p=>[p.x,p.y]),width:6,color:'#123456',opacity:.8,ink:meta}
 assert.equal(savedInkPath(stroke),smoothInkPath(inputs,6,meta))
 assert(eraseInkStroke(stroke,{x:.4,y:.5},600,800,8,'pixel').every(p=>p.ink.profile==='brush'))
 assert.equal(validInk({...meta,profile:'unknown'},inputs.length),null)
})
