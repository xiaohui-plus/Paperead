const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ts=require('../web/node_modules/typescript');const src=fs.readFileSync(path.join(__dirname,'../web/src/lib/localTranslate.ts'),'utf8')
const code=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const m={exports:{}};new Function('module','exports','require',code)(m,m.exports,(id)=>id==='./translation'?{langLabel:x=>x}:id==='./localLlm'?{streamLocalChat:async()=>{throw Error('No real provider')}}:id==='./text'?{stripDotLeaders:s=>s,isDotLeaderOnly:()=>false}:require(id))
const {buildLocalTranslationPrompt}=m.exports
test('local sentence continuation gets minimal same-section adjacent context not reference or unrelated data',()=>{
 const b={kind:'para',page:2,section:'Methods',text:'matrix S is assigned to x_i and the precision p ='}
 const preceding={kind:'para',page:1,section:'Methods',text:'A'.repeat(1000)+' previous sentence context'}
 const following={kind:'para',page:2,section:'Methods',text:'following formula detail '+'B'.repeat(1000)}
 const prompt=buildLocalTranslationPrompt(b,'简体中文',preceding,following)
 assert.ok(prompt.includes('previous sentence context')&&prompt.includes('following formula detail'))
 assert.ok(prompt.includes('x_i')&&prompt.includes('precision p =')&&prompt.length<1050)
 const unrelated=buildLocalTranslationPrompt(b,'简体中文',{...preceding,section:'Different'},{...following,kind:'reference'})
 assert.ok(!unrelated.includes('previous sentence context')&&!unrelated.includes('following formula detail'))
})

test('protect geometry-derived formula through translation, including actual fraction and Unicode offsets',()=>{
 const {protectLocalTranslationMath}=m.exports
 const text='𝑄: precision p = |Xm∩Y | and recall r = |Xn∩Y |.'
 const src1='p = |Xm∩Y |',src2='r = |Xn∩Y |'
 const range=(source,latex)=>{const start=Array.from(text.slice(0,text.indexOf(source))).length;return {start,end:start+Array.from(source).length,source,latex,fallback:false}}
 const block={kind:'para',text,page:3,section:'Metrics',inline_math:[range(src1,String.raw`p=\frac{|X\cap Y|}{m}`),range(src2,String.raw`r=\frac{|X\cap Y|}{n}`)]}
 const math=protectLocalTranslationMath(block)
 assert.equal(math.entries.length,2)
 assert.equal(math.body,'𝑄: precision [[PR_MATH_0001]] and recall [[PR_MATH_0002]].')
 const prompt=buildLocalTranslationPrompt(block,'简体中文')
 assert.ok(prompt.includes(String.raw`p=\frac{|X\cap Y|}{m}`))
 assert.ok(!prompt.includes(src1),'do not give the model a misordered fraction')
 assert.equal(math.restore('精确率 [[PR_MATH_0001]]，召回率 [[PR_MATH_0002]]。'),String.raw`精确率 $p=\frac{|X\cap Y|}{m}$，召回率 $r=\frac{|X\cap Y|}{n}$。`)
 assert.equal(math.restore('精确率 [[PR_MATH_0001]]'),null)
 assert.equal(math.restore('[[PR_MATH_0001]] [[PR_MATH_0001]] [[PR_MATH_0002]]'),null)
 assert.equal(math.restore('精确率 [[PR_MAT',true),'精确率 ')
 assert.equal(math.restore('[[PR_MATH_0002]] 与 [[PR_MATH_0001]]'),String.raw`$r=\frac{|X\cap Y|}{n}$ 与 $p=\frac{|X\cap Y|}{m}$`)
})
