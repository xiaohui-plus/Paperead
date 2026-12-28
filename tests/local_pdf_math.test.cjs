const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript'),katex=require('../web/node_modules/katex')
const cache=new Map
function load(f){if(cache.has(f))return cache.get(f).exports;const m={exports:{}};cache.set(f,m);const code=ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;new Function('module','exports','require',code)(m,m.exports,n=>n==='katex'?katex:load(path.resolve(path.dirname(f),n+'.ts')));return m.exports}
const {deriveExplicitDisplayEquation:explicit,deriveVerifiedLocalMath:derive,selectLocalMathRuns:select}=load(path.resolve(__dirname,'../web/src/lib/localPdfMath.ts'))
const g=(text,x,baseline,size=10,w=5,fontName='math')=>({text,bbox:[x,baseline-size,x+w,baseline],height:size,baseline,fontName})
test('actual glyph geometry creates a subscript and superscript, not flattened text guesses',()=>{
 const spans=[g('X',10,100,10,8),g('i',18,102,7,3),g('∈',24,100,10,7),g('X',34,100,10,8)]
 assert.equal(derive(spans,'Xi ∈ X'),'X_{i}\\in X')
 const matrix=[g('S',10,100,10,8),g('∈ R',22,100,10,19),g('m',41,96,7,5),g('×',46,96,7,6),g('n',52,96,7,5)]
 assert.equal(derive(matrix,'S ∈ Rm×n'),'S\\in  R^{m\\times n}')
 const nested=[g('emb',10,100,10,19),g('x',29,102,7,4),g('i',33,103.3,5.3,3)]
 assert.equal(derive(nested,'embxi'),'\\operatorname{emb}_{x_{i}}')
 assert.equal(derive([g('xi',10,100,10,10)],'xi'),undefined)
})
test('fraction is derived only with the actual fraction bar and correct numerator/denominator order',()=>{
 const spans=[g('p',10,100),g('=',18,100,10,7),g('|',30,95,7,2),g('X',32,95,7,5),g('m',37,104,7,6),g('∩',38,95,7,5),g('Y',43,95,7,5),g('|',48,95,7,2)]
 assert.equal(derive(spans,'p=|Xm∩Y|',[[30,97,50,98]]),'p=\\frac{|X\\cap Y|}{m}')
 assert.equal(derive(spans,'p=|Xm∩Y|',[]),undefined)
})
test('formula ranges preserve exact surrounding prose, omit footnotes and acronyms without scripts',()=>{
 const spans=[g('the former variant',0,100,10,75,'body'),g('QRD',78,100,10,25,'math'),g('all',103,102,7,10,'script'),g('and another term',117,100,10,80,'body'),g('QGD',200,100,10,25,'math'),g('seq',225,102,7,11,'script'),g('.',236,100,10,2,'body')]
 const text='the former variant QRDall and another term QGDseq.'
 const r=select({text,bbox:[0,90,238,102],height:10,baseline:100,spans})
 assert.deepEqual(r.map(v=>[v.text,v.latex]),[['QRDall','\\mathrm{QRD}_{\\mathrm{all}}'],['QGDseq','\\mathrm{QGD}_{\\mathrm{seq}}']])
 let last=0, reconstructed=''
 for(const item of r){const index=text.indexOf(item.text,last);assert.ok(index>=last);reconstructed+=text.slice(last,index)+item.text;last=index+item.text.length}
 assert.equal(reconstructed+text.slice(last),text)
 const foot=[g('paper',0,100,10,20,'body'),g('2',20,96,7,4,'body'),g(' discusses the QRD method',28,100,10,120,'body')]
 assert.deepEqual(select({text:'paper2 discusses the QRD method',bbox:[0,90,148,100],height:10,baseline:100,spans:foot}),[])
})

test('explicit display equation uses exact printed script, separates number, never guesses missing geometry',()=>{
 assert.deepEqual(explicit('E = m c^2 (1)'),{latex:'E = m c^{2}',number:'1'})
 assert.deepEqual(explicit('x = y_i'),{latex:'x = y_{i}',number:''})
 assert.equal(explicit('E = m c2 (1)'),undefined)
 assert.equal(explicit('The result x = y_i'),undefined)
})
