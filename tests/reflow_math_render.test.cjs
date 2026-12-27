const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path')
const ts=require('../web/node_modules/typescript'), katex=require('../web/node_modules/katex')
const source=fs.readFileSync(path.join(__dirname,'../web/src/lib/math.ts'),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
const m={exports:{}};new Function('module','exports','require',code)(m,m.exports,name=>{assert.equal(name,'katex');return katex})
const {readerMathRanges,conservativeEquationTex,mapInlineMathToTranslation,renderMathHtml}=m.exports
test('reader recognizes explicitly written subscripts, comparisons and literal sim(.) without model intervention',()=>{
  const text='向量 x_i 和 S_ij >= θ，采用 sim(.)。'
  const hits=readerMathRanges(text)
  assert.deepEqual(hits.map(x=>x.source),['x_i','S_ij >= θ','sim(.)'])
  assert.deepEqual(hits.map(x=>x.latex),['x_{i}','S_{ij} \\geq  θ','\\operatorname{sim}(.)'])
  for(const h of hits) {assert.equal(text.slice(h.start,h.end),h.source);assert.match(renderMathHtml(h.latex),/katex/)}
})
test('do not invent missing symbols, interpret identifiers, code or urls as formulas',()=>{
  assert.deepEqual(readerMathRanges('data_file foo_bar x i and S ij. `x_i` https://example.com/x_i'),[])
  assert.equal(conservativeEquationTex('S_ij >= θ'),'S_{ij} \\geq  θ')
  assert.equal(conservativeEquationTex('x i plus y'),null)
  assert.equal(conservativeEquationTex('prefix x_i'),null)
  assert.equal(readerMathRanges('$x_{broken$').length,0)
})
test('keep exact Unicode offsets and don\'t consume translation whitespace after an expression',()=>{
  const text='𝑥, x_i rest', translated='文字 x_i 后续'
  const result=mapInlineMathToTranslation(text, translated,[{start:3,end:6,source:'',latex:'x_{i}',fallback:false}])
  assert.equal(result.length,1)
  assert.equal(result[0].source,'x_i')
  assert.equal(translated.slice(result[0].start,result[0].end),'x_i')
})

test('map protected translated math restored in canonical delimiters rather than raw fragments',()=>{
  const raw='p = |Xm∩Y |', latex='p=\\frac{|X\\cap Y|}{m}', translated='准确率 $'+latex+'$ 和召回率'
  const result=mapInlineMathToTranslation(raw,translated,[{start:0,end:raw.length,source:raw,latex,fallback:false}])
  assert.equal(result.length,1)
  assert.equal(result[0].source,'$'+latex+'$')
  assert.equal(translated.slice(result[0].start,result[0].end),'$'+latex+'$')
})
