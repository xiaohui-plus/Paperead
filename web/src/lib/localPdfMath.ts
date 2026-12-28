import { renderMathHtml } from './math'

export interface LocalMathSpan {
  text: string
  bbox: number[]
  height: number
  baseline: number
  fontName: string
  spaceBefore?: boolean
  spaceAfter?: boolean
}
type Row = {text:string; bbox:number[]; height:number; baseline:number; spans:LocalMathSpan[]}
export interface LocalMathRun {text:string; bbox:number[]; spans:LocalMathSpan[]; latex?:string}
const left=(s:LocalMathSpan)=>s.bbox[0], right=(s:LocalMathSpan)=>s.bbox[2]
const union=(a:number[],b:number[])=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])]
const box=(spans:LocalMathSpan[])=>spans.map(s=>s.bbox).reduce(union)
const sorted=(spans:LocalMathSpan[])=>[...spans].sort((a,b)=>left(a)-left(b)||a.baseline-b.baseline)
const median=(v:number[])=>[...v].sort((a,b)=>a-b)[Math.floor(v.length/2)]??0
const mathSymbol=/[=≈≠≤≥∈∉∑∏∫√∞±×÷∇∂∀∃⊂⊆→←↔∩∪|<>−±α-ωΑ-Ωℝℕℤℚℂ]/
const mathChars=/^[A-Za-z0-9\u0370-\u03ff\u2100-\u214f\u2200-\u22ff\s=<>±×÷|()\[\]{},.·+*/−-]+$/u
const prose=/\b(?:[A-Za-z]{2,}\s+){1,}[A-Za-z]{2,}\b|[a-z]{7,}/
const knownFunctions=/^(?:sim|cosine|emb|sin|cos|tan|exp|log|ln|max|min|argmax|argmin|softmax|sigmoid|relu|det|rank|tr)$/i
const greek:Record<string,string>={
 'α':'alpha','β':'beta','γ':'gamma','δ':'delta','ε':'epsilon','ζ':'zeta','η':'eta','θ':'theta','ι':'iota','κ':'kappa','λ':'lambda','μ':'mu','ν':'nu','ξ':'xi','π':'pi','ρ':'rho','σ':'sigma','τ':'tau','υ':'upsilon','φ':'phi','χ':'chi','ψ':'psi','ω':'omega',
 'Γ':'Gamma','Δ':'Delta','Θ':'Theta','Λ':'Lambda','Ξ':'Xi','Π':'Pi','Σ':'Sigma','Υ':'Upsilon','Φ':'Phi','Ψ':'Psi','Ω':'Omega','ϵ':'varepsilon','ϑ':'vartheta','ϕ':'varphi','ς':'varsigma',
}
const symbols:Record<string,string>={
 '≥':'geq','≤':'leq','≠':'neq','≈':'approx','≡':'equiv','∈':'in','∉':'notin','∩':'cap','∪':'cup','⊂':'subset','⊆':'subseteq','⊃':'supset','⊇':'supseteq','×':'times','÷':'div','±':'pm','∓':'mp','·':'cdot','⋅':'cdot','→':'to','←':'leftarrow','↔':'leftrightarrow','∞':'infty','∂':'partial','∇':'nabla','∀':'forall','∃':'exists','∑':'sum','∏':'prod','∫':'int','∅':'emptyset','∥':'parallel','∝':'propto','∼':'sim',
}
const blackboard:Record<string,string>={'ℝ':'R','ℕ':'N','ℤ':'Z','ℚ':'Q','ℂ':'C'}
function literal(text:string):string | undefined {
  if(!mathChars.test(text)||/√/u.test(text))return
  // A root bar or brace geometry may encode structure that cannot be inferred from text.
  const converted=text.replace(/>=|<=|!=/g, m=>({'>=':'\\geq ','<=':'\\leq ','!=':'\\neq '}[m]??m))
  let value='', pos=0
  for(const m of converted.matchAll(/[A-Za-z]{2,}|\\[A-Za-z]+\s*|[^A-Za-z]/gu)){
    const start=m.index??0
    value+=converted.slice(pos,start)
    const raw=m[0]
    if(raw.startsWith('\\'))value+=raw
    else if(greek[raw])value+='\\'+greek[raw]+' '
    else if(symbols[raw])value+='\\'+symbols[raw]+' '
    else if(blackboard[raw])value+='\\mathbb{'+blackboard[raw]+'}'
    else if(raw==='−')value+='-'
    else if(raw==='{'||raw==='}')value+='\\'+raw
    else if(/^[a-z]{2}$/.test(raw))value+=raw
    else if(/^[A-Za-z]{2,}$/.test(raw))value+=(knownFunctions.test(raw)?'\\operatorname{':'\\mathrm{')+raw+'}'
    else if(/^[\s\d=<>|()\[\],.+*/-]$/u.test(raw))value+=raw
    else return
    pos=start+raw.length
  }
  value+=converted.slice(pos)
  return value
}
type Glyph=LocalMathSpan & {tex?:string}
function baselineInfo(spans:Glyph[]){
  const size=Math.max(...spans.map(s=>s.height))
  const base=spans.filter(s=>s.height>=size*.90)
  return {size, baseline:median(base.map(s=>s.baseline))}
}
const isScript=(s:Glyph,size:number,baseline:number)=>s.height<size*.88&&Math.abs(s.baseline-baseline)>size*.085
/** Render a true two-level script tree. A script has to be smaller, displaced,
 * and visually adjacent to the preceding base; it is never inferred from a
 * concatenated raw string like "xi". */
function sequence(input:Glyph[],depth=0):string|undefined{
  if(!input.length||depth>4)return
  const spans=sorted(input) as Glyph[], {size,baseline}=baselineInfo(spans)
  let tex='',i=0
  while(i<spans.length){
    const base=spans[i]
    if(isScript(base,size,baseline)||Math.abs(base.baseline-baseline)>size*.22)return
    const body=base.tex??literal(base.text)
    if(!body)return
    if(i>0&&left(base)<right(spans[i-1])-size*.55&&!spans[i-1].tex&&!base.tex)return
    tex+=body
    i++
    let end=right(base), sub:Glyph[]=[],sup:Glyph[]=[]
    while(i<spans.length&&isScript(spans[i],size,baseline)){
      const child=spans[i]
      if(left(child)>end+size*.35||left(child)<right(base)-size*.36)return
      if(/[=<>+*/−,.(\[]\s*$/.test(base.text))return
      ;(child.baseline>baseline?sub:sup).push(child)
      end=Math.max(end,right(child));i++
    }
    if(sub.length){const val=sequence(sub,depth+1);if(!val)return;tex+='_{'+val+'}'}
    if(sup.length){const val=sequence(sup,depth+1);if(!val)return;tex+='^{'+val+'}'}
  }
  return tex
}
/** Fraction bar is a real path in page coordinates. Require both sets of
 * smaller glyphs, a near-axis bar and overlap/centering, not just an apparent
 * stack of scripts. Remove precisely those glyphs and insert the derived atom. */
function fractionAtoms(input:LocalMathSpan[],paths:number[][]):Glyph[]{
  let spans:Glyph[]=[...input]
  const {size,baseline}=baselineInfo(spans)
  for(const bar of paths){
    const width=bar[2]-bar[0], bh=bar[3]-bar[1], y=(bar[1]+bar[3])/2
    if(width<size*.48||width>size*12||bh>Math.max(1.7,size*.17)||y<baseline-size*.55||y>baseline-size*.08)continue
    const within=(s:Glyph)=>!s.tex&&s.height<size*.91&&left(s)>=bar[0]-size*.15&&right(s)<=bar[2]+size*.15
    const top=spans.filter(s=>within(s)&&s.baseline<y-size*.045&&s.baseline>y-size*1.1)
    const bottom=spans.filter(s=>within(s)&&s.baseline>y+size*.28&&s.baseline<y+size*1.27)
    if(!top.length||!bottom.length)continue
    const a=box(top), b=box(bottom), mid=(bar[0]+bar[2])/2
    if(Math.abs((a[0]+a[2])/2-mid)>size*.45||Math.abs((b[0]+b[2])/2-mid)>size*.45)continue
    if(Math.max(a[2]-a[0],b[2]-b[0])<width*.58)continue
    const numerator=sequence(top),denominator=sequence(bottom)
    if(!numerator||!denominator)continue
    const used=new Set([...top,...bottom]);spans=spans.filter(s=>!used.has(s))
    spans.push({text:'fraction',tex:'\\frac{'+numerator+'}{'+denominator+'}',bbox:union(union(a,b),bar),height:size,baseline,fontName:'fraction'})
  }
  return spans
}
function hasEvidence(spans:LocalMathSpan[]){
  const base=baselineInfo(spans)
  return spans.some(s=>mathSymbol.test(s.text)||isScript(s,base.size,base.baseline))||
    spans.some(s=>knownFunctions.test(s.text))
}
/** Source-only layout reconstruction. Undefined means use the original crop
 * or unaltered source; it is NOT a request for language-model reconstruction. */
/** Explicit printed script + a single-letter relation, without inferring
 * missing operators or ambiguous flattened x i notation. A trailing printed
 * equation number is separated only when the whole source matches. */
export function deriveExplicitDisplayEquation(source:string):{latex:string;number:string}|undefined{
  const m=source.trim().match(/^([A-Za-z])\s*=\s*((?:[A-Za-z]\s+)?[A-Za-z])([_^])([A-Za-z0-9]{1,3})(?:\s+\(([A-Z]?\d{1,3}(?:\.\d+)?)\))?$/)
  if(!m)return
  const latex=m[1]+' = '+m[2]+m[3]+'{'+m[4]+'}'
  return renderMathHtml(latex)?{latex,number:m[5]??''}:undefined
}
export function deriveVerifiedLocalMath(spans:LocalMathSpan[],source:string,paths:number[][]=[]):string|undefined{
  if(!spans.length||spans.length>80||source.length>350||!hasEvidence(spans))return
  if(spans.some(s=>!mathChars.test(s.text)||prose.test(s.text)&&!knownFunctions.test(s.text)))return
  const atoms=fractionAtoms(spans,paths)
  // A vertical stack unaccounted for by a proven fraction should never be
  // flattened into a run of sub/superscripts.
  const {size,baseline}=baselineInfo(atoms)
  const displaced=atoms.filter(s=>isScript(s,size,baseline))
  for(const a of displaced)for(const b of displaced){
    if(a===b||Math.sign(a.baseline-baseline)===Math.sign(b.baseline-baseline))continue
    const overlap=Math.min(right(a),right(b))-Math.max(left(a),left(b))
    if(overlap>Math.min(right(a)-left(a),right(b)-left(b))*.55&&Math.abs(left(a)-left(b))>size*.18)return
  }
  const tex=sequence(atoms)?.replace(/>\s*=|<\s*=|!\s*=/g, op=>op[0]==='>'?'\\geq ':op[0]==='<'?'\\leq ':'\\neq ')
  if(!tex||!renderMathHtml(tex))return
  return tex
}
function join(spans:LocalMathSpan[]):string{
  let value='',prev:LocalMathSpan|undefined
  for(const s of spans){
    const separate=prev&&(prev.spaceAfter||s.spaceBefore||left(s)-right(prev)>Math.min(s.height,prev.height)*.18)
    value+=(value&&separate?' ':'')+s.text;prev=s
  }
  return value
}
/** Select math-font/position runs, stop at prose and punctuation spans.
 * Exact run text is taken with the parser's own join semantics so offsets
 * correspond to the source paragraph even where scripts are serialized flat. */
export function selectLocalMathRuns(row:Row,paths:number[][]=[]):LocalMathRun[]{
  const spans=row.spans
  if(!spans.length)return []
  const bodyFonts=new Set(spans.filter(s=>prose.test(s.text)&&s.height>=row.height*.9&&!mathSymbol.test(s.text)).map(s=>s.fontName))
  const mathFonts=new Set(spans.filter(s=>mathSymbol.test(s.text)||knownFunctions.test(s.text)||
    /^[A-Za-z]$/.test(s.text)&&s.height>=row.height*.92&&!bodyFonts.has(s.fontName)).map(s=>s.fontName))
  const scripts=spans.map(s=>s.height<row.height*.86&&Math.abs(s.baseline-row.baseline)>row.height*.075)
  // A baseline token adjacent to a real script provides strong evidence, even
  // when the PDF uses the same font for Latin prose and variables.
  const hasChild=(i:number)=>i+1<spans.length&&scripts[i+1]&&(!bodyFonts.has(spans[i].fontName)||/^[A-Za-z]$|^[A-Z]{2,8}$/.test(spans[i].text)&&spans[i].fontName!==spans[i+1].fontName)&&left(spans[i+1])-right(spans[i])<row.height*.3&&
    left(spans[i+1])>=right(spans[i])-row.height*.35
  const acceptable=(s:LocalMathSpan,i:number)=>{
    if(!mathChars.test(s.text)||prose.test(s.text)&&!knownFunctions.test(s.text))return false
    if(scripts[i])return i>0&&!bodyFonts.has(spans[i].fontName)||mathSymbol.test(s.text)
    if(bodyFonts.has(s.fontName)&&!mathSymbol.test(s.text)&&!hasChild(i))return false
    return mathSymbol.test(s.text)||knownFunctions.test(s.text)||hasChild(i)||
      mathFonts.has(s.fontName)&&s.text.length<=16||
      !bodyFonts.has(s.fontName)&&(/^[\d.,()\[\]{}+*/−-]+$/.test(s.text)||/^[A-Z]{1,8}$/.test(s.text))
  }
  const out:LocalMathRun[]=[]
  let from=0
  while(from<spans.length){
    if(!acceptable(spans[from],from)){from++;continue}
    let to=from+1
    while(to<spans.length&&to-from<75&&acceptable(spans[to],to)&&left(spans[to])-right(spans[to-1])<row.height*.84)to++
    // Do not crop prose sentence punctuation around a run. Keep paired math
    // parens and comma arguments inside the run itself.
    let a=from,b=to
    while(a<b&&/^[,.;:]+$/.test(spans[a].text))a++
    while(b>a&&/^[,.;:]+$/.test(spans[b-1].text))b--
    if(b>a){
      const group=spans.slice(a,b),text=join(group)
      if(text&&text.length<=350&&row.text.includes(text)&&hasEvidence(group)){
        const latex=deriveVerifiedLocalMath(group,text,paths)
        // Crop only a tightly bounded formula. Ambiguous long or mixed runs
        // stay source text rather than replacing surrounding prose.
        if(latex||group.length<=12&&text.length<=50&&mathSymbol.test(text))
          out.push({text,bbox:box(group),spans:group,latex})
      }
    }
    from=to
  }
  return out
}
