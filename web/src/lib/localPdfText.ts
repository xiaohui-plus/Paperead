import type { Block } from '../types'
import { deriveExplicitDisplayEquation, deriveVerifiedLocalMath, selectLocalMathRuns } from './localPdfMath'

/** Local extraction preserves the actual page artwork instead of inventing TeX.
 * The method is heuristic (not OCR or a layout recognition model); retain all
 * unclassified text and the original PDF for ambiguous layouts. */
export const LOCAL_PDF_INDEX_VERSION = 5
export interface LocalPdfMetadata {title?:string;authors?:string;affiliation?:string;bibliography?:{doi?:string;year?:string;venue?:string;keywords?:string[]}}
export interface LocalPdfAsset {path:string;blob:Blob}
export interface ExtractedPdfText {
  blocks: Block[]
  pageSizes: [number,number][]
  indexedPages: number
  assets?:LocalPdfAsset[]
  metadata?:LocalPdfMetadata
  /** An explicit notice for source artwork that could not be captured. */
  artworkIncomplete?:boolean
  legacyIndexPreserved?:boolean
}
type Rect=number[]
type Matrix=number[]
type TextItemLike={str:string;transform:number[];width:number;height:number;hasEOL?:boolean;fontName?:string}
type Span={text:string;bbox:Rect;height:number;baseline:number;fontName:string;spaceBefore:boolean;spaceAfter:boolean}
export type PdfTextLine={text:string;bbox:Rect;height:number;baseline:number;spans:Span[];column:number}
type Artwork={bbox:Rect;kind:'figure'|'table'|'equation';caption?:string;text?:string;tableHtml?:string}
const union=(a:Rect,b:Rect):Rect=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])]
const clamp=(n:number,max:number)=>Math.max(0,Math.min(max,n))
const w=(r:Rect)=>r[2]-r[0],h=(r:Rect)=>r[3]-r[1],area=(r:Rect)=>Math.max(0,w(r))*Math.max(0,h(r))
const overlap=(a:Rect,b:Rect)=>area([Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])])
const contains=(a:Rect,b:Rect)=>overlap(a,b)>=area(b)*.74
const median=(values:number[])=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]??10}
const captionRe=/^(?:Supplementary\s+)?(?:Fig(?:ure)?\.?|Table|Tab\.)\s*(?:\d+[a-z]?(?:\.\d+)*|[IVXLC]+)\s*[:.]/i
const mathRe=/[=≈≠≤≥∈∉∑∏∫√∞±×÷∇∂∀∃⊂⊆→←↔∩∪|]|[α-ωΑ-Ω]|\b[a-zA-Z]\s*[_^]/
const sentenceEnd=/[.!?。！？:：;；]["')\]”’]*$/
const emailRe=/(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/\S+)/i
const clean=(s:string)=>s.replace(/[\u0000-\u001f]/g,' ').trim()
function normalJoin(a:string,b:string,lexicon?:Set<string>){
  if(!a)return b
  // Drop only discretionary soft hyphens; retain printed compound hyphens.
  if(a.endsWith('\u00ad'))return a.slice(0,-1)+b
  if(/[A-Za-z]-$/.test(a)&&/^[a-z]{2}/.test(b)){
    const lhs=a.match(/([A-Za-z]+)-$/)?.[1]?.toLowerCase()??'',rhs=b.match(/^[a-z]+/)?.[0]??''
    const clearSuffix=/^(?:ation|ations|tion|tions|sion|sions|atively|ively|imizing|imization|ilarity|ilarities|guage|guages|uate|uation|uated|ual|uals|ments|ment|ability|abilities|ibility|ibilities|ities|ity|ously|ness|ization|izations)$/.test(rhs)
    const knownBreaks:Record<string,string[]>={en:['sure','sures','sured','suring'],con:['tinue','tinued','tinuous'],respec:['tive','tively'],formu:['late','lated','lation'],prob:['lem','lems'],dif:['ferent','ference','ferences'],pro:['vide','vided','viding','posed'],af:['fect','fects','fected'],ques:['tion','tions'],ex:['pected','pectation'],inter:['pret','preted','pretation']}
    const clearWord=Boolean(knownBreaks[lhs]?.includes(rhs)||lexicon?.has(lhs+rhs))
    return clearSuffix||clearWord?a.slice(0,-1)+b:a+b
  }
  return a+' '+b
}
function spanJoin(spans:Span[]):string{
  let value='',previous:Span|undefined
  for(const span of spans){
    const gap=previous?span.bbox[0]-previous.bbox[2]:0
    const separate=previous&&(previous.spaceAfter||span.spaceBefore||gap>Math.min(span.height,previous.height)*.18)
    value+=(value&&separate?' ':'')+span.text;previous=span
  }
  return value.trim()
}
export function collectPdfLines(items:unknown[],width:number,height:number,transform:(m:number[])=>number[]):PdfTextLine[]{
  const spans:Span[]=[]
  for(const value of items){
    const item=value as Partial<TextItemLike>
    if(typeof item.str!=='string'||!Array.isArray(item.transform))continue
    const text=clean(item.str)
    if(!text)continue
    const t=transform(item.transform)
    if(!t.every(Number.isFinite))continue
    const fontHeight=Math.max(1,Math.hypot(t[2],t[3])||item.height||1)
    const norm=Math.hypot(t[0],t[1])||1
    // Preserve rotated text as a separate span; don't collapse it into rows.
    const advance=Math.max(1,item.width||text.length*fontHeight*.5)
    const endX=t[4]+t[0]/norm*advance,endY=t[5]+t[1]/norm*advance
    const bbox=[clamp(Math.min(t[4],endX),width),clamp(Math.min(t[5],endY)-fontHeight,height),clamp(Math.max(t[4],endX),width),clamp(Math.max(t[5],endY),height)]
    if(area(bbox)<=0)continue
    spans.push({text,bbox,height:fontHeight,baseline:t[5],fontName:item.fontName??'',spaceBefore:/^\s/.test(item.str),spaceAfter:/\s$/.test(item.str)})
  }
  // Detect a narrow central gutter from actual substantial text spans.
  // Do not join opposite columns merely because their baselines agree.
  const mid=width*.5,margin=width*.008
  const side=(r:Rect)=>r[2]<=mid+margin?1:r[0]>=mid-margin?2:0
  const leftCount=spans.filter(span=>side(span.bbox)===1&&w(span.bbox)>width*.12).length
  const rightCount=spans.filter(span=>side(span.bbox)===2&&w(span.bbox)>width*.12).length
  const divided=leftCount>=2&&rightCount>=2
  // Cluster by geometry, not the order that the PDF author painted glyphs.
  const rows:PdfTextLine[]=[]
  spans.sort((a,b)=>a.baseline-b.baseline||a.bbox[0]-b.bbox[0])
  for(const span of spans){
    // Nearby baselines include genuine superscripts/subscripts when separated
    // vertically by less than half of a normal character height.
    let candidate:PdfTextLine|undefined,best=Infinity
    for(let i=rows.length-1;i>=Math.max(0,rows.length-16);i--){
      const row=rows[i],dy=Math.abs(row.baseline-span.baseline)
      const a=side(row.bbox),b=side(span.bbox)
      if(divided&&a&&b&&a!==b)continue
      // A baseline with real displaced formula glyphs can be slightly
      // farther away than adjacent letters; allow only overlapping geometry.
      const fractionCluster=span.height<row.height*.86&&overlap([row.bbox[0],0,row.bbox[2],height],span.bbox)>0
      if(!fractionCluster&&dy>Math.max(row.height,span.height)*.55)continue
      if(dy>Math.max(row.height,span.height)*(fractionCluster?.72:.55))continue
      const gap=Math.max(row.bbox[0]-span.bbox[2],span.bbox[0]-row.bbox[2],0)
      if(gap>Math.max(row.height,span.height)*3.1)continue
      if(dy+gap*.05<best){candidate=row;best=dy+gap*.05}
    }
    if(candidate){candidate.spans.push(span);candidate.bbox=union(candidate.bbox,span.bbox);if(span.height>candidate.height){candidate.height=span.height;candidate.baseline=span.baseline}}
    else rows.push({text:span.text,bbox:span.bbox,height:span.height,baseline:span.baseline,spans:[span],column:0})
  }
  for(const row of rows){row.spans.sort((a,b)=>a.bbox[0]-b.bbox[0]);row.text=spanJoin(row.spans)}
  return rows.filter(row=>row.text)
}
export function orderPdfLines(lines:PdfTextLine[],width:number):PdfTextLine[]{
  // Infer the gutter only from substantial lines, so a centered heading or
  // short equation doesn't falsely establish a second text column.
  const mid=width*.5, gutter=width*.018
  const left=lines.filter(l=>w(l.bbox)>width*.08&&l.bbox[2]<=mid+gutter)
  const right=lines.filter(l=>w(l.bbox)>width*.08&&l.bbox[0]>=mid-gutter)
  const two=(left.length>=2&&right.length>=2)||(left.length>=1&&right.length>=1&&lines.length>=3&&left.some(a=>right.some(b=>Math.abs(a.baseline-b.baseline)<Math.max(a.height,b.height)*2)))
  if(!two)return [...lines].sort((a,b)=>a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0])
  for(const l of lines){
    l.column=l.bbox[2]<=mid+gutter?1:l.bbox[0]>=mid-gutter?2:0
  }
  const spans=lines.filter(l=>l.column===0).sort((a,b)=>a.bbox[1]-b.bbox[1]),result:PdfTextLine[]=[]
  let pending=lines.filter(l=>l.column!==0)
  const emit=(items:PdfTextLine[])=>result.push(...items.sort((a,b)=>a.column-b.column||a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0]))
  for(const line of spans){
    const threshold=line.bbox[1]+line.height*.25
    emit(pending.filter(l=>l.bbox[1]<threshold));pending=pending.filter(l=>l.bbox[1]>=threshold)
    result.push(line)
  }
  emit(pending)
  return result
}
function buildBlock(id:string,page:number,kind:Block['kind'],text:string,bbox:Rect,order:number):Block{
  return {id,order,page,kind,level:kind==='heading'?2:kind==='title'?1:0,section:'',text,translated:'',image_path:null,table_html:'',caption:'',
    translatable:(kind==='para'||kind==='caption'||kind==='heading'||kind==='title')&&/[\p{L}\p{N}]/u.test(text),bbox}
}
function isMathLine(l:PdfTextLine,width:number){
  const t=l.text.replace(/\s/g,'')
  if(!mathRe.test(t)||t.length<3)return false
  const words=l.text.match(/[A-Za-z]{3,}/g)??[]
  const symbols=l.text.match(/[=≈≠≤≥∈∉∑∏∫√∞±×÷∇∂∀∃⊂⊆→←↔]/g)??[]
  const center=(l.bbox[0]+l.bbox[2])/2
  const centered=l.column===0?Math.abs(center-width/2)<width*.19:Math.abs(center-(l.column===1?width*.26:width*.74))<width*.14
  return words.length<=3&&symbols.length>=1&&(centered||/\(\d+(?:\.\d+)*\)\s*$/.test(l.text))
}
function classify(l:PdfTextLine,normal:number,page:number,metadata:LocalPdfMetadata,firstBodyY:number):Block['kind']{
  const text=l.text
  if(captionRe.test(text))return 'caption'
  if(page===1&&/^(?:Proceedings of|July |August |©)/i.test(text)&&l.height<normal*1.03)return 'footnote'
  if(/^\d+\s*https?:\/\//i.test(text)||/^https?:\/\//i.test(text)&&l.height<normal*.85)return 'footnote'
  if(page===1&&l.bbox[1]<firstBodyY){
    const same=(a:string,b:string)=>a.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')===b.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
    if(metadata.title&&(same(text,metadata.title)||text.length>10&&metadata.title.toLowerCase().includes(text.toLowerCase())&&l.height>=normal*1.25))return 'title'
    if(emailRe.test(text)||/\b(?:university|institute|laboratory|department|school of|college of|research center|research centre|national library|library of|academy|hospital|Université)\b/i.test(text)&&text.length<180)return 'affiliation'
    if(metadata.authors&&text.length<200){
      const words=text.match(/[\p{L}][\p{L}.'-]+/gu)??[]
      if(words.length>=2&&words.every(word=>metadata.authors!.toLowerCase().includes(word.toLowerCase())))return 'author'
    }
    if(l.height>normal*1.45&&text.length>12&&l.column===0)return 'title'
  }
  if(/^(?:abstract|introduction|references|acknowledg(?:e)?ments|conclusion|appendix)\s*$/i.test(text)||/^\d+(?:\.\d+)*\s+[A-Z][^.!?()]{3,75}$/.test(text)&&l.height>=normal*.95||l.height>normal*1.22&&text.length<100)return 'heading'
  return 'para'
}
function paragraphRows(lines:PdfTextLine[],page:number,width:number,metadata:LocalPdfMetadata={},startOrder=0,lexicon?:Set<string>):{blocks:Block[];rows:Map<string,PdfTextLine[]>}{
  const ordered=orderPdfLines(lines,width),normal=median(lines.map(l=>l.height))
  const columnWidths=new Map<number,number>()
  for(const column of [0,1,2]){
    const widths=ordered.filter(l=>l.column===column&&l.text.length>=25).map(l=>w(l.bbox)).sort((a,b)=>a-b)
    columnWidths.set(column,widths[Math.floor(widths.length*.85)]??width*.4)
  }
  const firstBodyY=lines.find(l=>/^(?:abstract|1\.?\s+introduction)\b/i.test(l.text))?.bbox[1]??0
  const blocks:Block[]=[],rows=new Map<string,PdfTextLine[]>()
  let group:PdfTextLine[]=[],kind:Block['kind']='para'
  const flush=()=>{
    if(!group.length)return
    const text=group.reduce((a,l)=>normalJoin(a,l.text,lexicon),'')
    const bbox=group.map(l=>l.bbox).reduce(union),id='local-v'+LOCAL_PDF_INDEX_VERSION+'-p'+page+'-b'+(blocks.length+1)
    const b=buildBlock(id,page,kind,text,bbox,startOrder+blocks.length)
    blocks.push(b);rows.set(id,group);group=[]
  }
  for(const line of ordered){
    let nextKind=isMathLine(line,width)?'equation':classify(line,normal,page,metadata,firstBodyY)
    const prev=group.at(-1),first=group[0],gap=prev?line.bbox[1]-prev.bbox[3]:0
    const indent=first?line.bbox[0]-first.bbox[0]:0
    const aligned=prev&&Math.abs(line.bbox[0]-prev.bbox[0])<=Math.max(25,line.height*2.5)
    // A tightly wrapped caption belongs to its own block, not body prose.
    if(prev&&kind==='caption'&&nextKind==='para'&&line.column===prev.column&&gap>=-line.height*.25&&gap<=normal*.65
      &&Math.abs(line.height-prev.height)<=1.1&&Math.abs(line.bbox[0]-prev.bbox[0])<=normal*1.5&&!sentenceEnd.test(prev.text))nextKind='caption'
    const raggedBreak=prev&&nextKind==='para'&&kind==='para'&&sentenceEnd.test(prev.text)&&w(prev.bbox)<(columnWidths.get(prev.column)??width*.4)*.74&&line.text.length>8
    const paragraphBreak=prev&&sentenceEnd.test(prev.text)&&(raggedBreak||indent>line.height*.8&&line.bbox[0]>prev.bbox[0]+line.height*.8)
    const same=prev&&nextKind===kind&&(kind==='para'||kind==='caption'||kind==='title'||kind==='author'||kind==='affiliation')&&line.column===prev.column
      &&gap>=-line.height*.5&&gap<=Math.max(normal,line.height)*.9&&aligned&&!paragraphBreak&&Math.abs(line.height-prev.height)<=Math.max(line.height,prev.height)*.33
    if(!same||group.reduce((n,l)=>n+l.text.length,0)+line.text.length>7000)flush()
    if(!group.length)kind=nextKind
    group.push(line)
    if(kind==='heading'||kind==='equation')flush()
  }
  flush()
  return {blocks,rows}
}
export function textLayerBlocks(items:unknown[],page:number,width:number,height:number,transform:(m:number[])=>number[],startOrder=0):Block[]{
  return paragraphRows(collectPdfLines(items,width,height,transform),page,width,{},startOrder).blocks.map(b=>b.kind==='equation'?{...b,kind:'para',translatable:false}:b)
}
function mergeMatrices(a:Matrix,b:Matrix):Matrix{return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]]}
function mapRect(matrix:Matrix,rect:Rect):Rect{
  const p=[[rect[0],rect[1]],[rect[0],rect[3]],[rect[2],rect[1]],[rect[2],rect[3]]].map(([x,y])=>[matrix[0]*x+matrix[2]*y+matrix[4],matrix[1]*x+matrix[3]*y+matrix[5]])
  return [Math.min(...p.map(v=>v[0])),Math.min(...p.map(v=>v[1])),Math.max(...p.map(v=>v[0])),Math.max(...p.map(v=>v[1]))]
}
/** PDF.js actual image paint transforms and vector path bounds, never guessed pixels. */
export function artworkFromOperators(list:{fnArray:number[];argsArray:unknown[][]},ops:Record<string,number>,viewport:Matrix,width:number,height:number):{images:Rect[];paths:Rect[]}{
  let current=[1,0,0,1,0,0];const stack:Matrix[]=[],images:Rect[]=[],paths:Rect[]=[]
  const imageOps=new Set([ops.paintImageXObject,ops.paintInlineImageXObject,ops.paintImageMaskXObject,ops.paintJpegXObject].filter(x=>x!==undefined))
  for(let i=0;i<list.fnArray.length;i++){
    const fn=list.fnArray[i],args=list.argsArray[i]??[]
    if(fn===ops.save){stack.push(current.slice());continue}
    if(fn===ops.restore){current=stack.pop()??[1,0,0,1,0,0];continue}
    if(fn===ops.transform&&args.length===6){current=mergeMatrices(current,args as Matrix);continue}
    if(fn===ops.paintFormXObjectBegin){stack.push(current.slice());if(Array.isArray(args[0])&&args[0].length===6)current=mergeMatrices(current,args[0] as Matrix);continue}
    if(fn===ops.paintFormXObjectEnd){current=stack.pop()??[1,0,0,1,0,0];continue}
    let rect:Rect|null=null,target:Rect[]|null=null
    if(imageOps.has(fn)){rect=[0,0,1,1];target=images}
    else if(fn===ops.constructPath){const v=args[2] as ArrayLike<number>|undefined;if(v?.length===4&&Array.from(v).every(Number.isFinite)){rect=Array.from(v);target=paths}}
    if(!rect||!target)continue
    const mapped=mapRect(mergeMatrices(viewport,current),rect).map((v,j)=>clamp(v,j%2?height:width))
    if(target===paths){
      if(w(mapped)>=5&&h(mapped)<1){mapped[1]=Math.max(0,mapped[1]-0.6);mapped[3]=Math.min(height,mapped[3]+0.6)}
      if(h(mapped)>=5&&w(mapped)<1){mapped[0]=Math.max(0,mapped[0]-0.6);mapped[2]=Math.min(width,mapped[2]+0.6)}
    }
    if(mapped.every(Number.isFinite)&&w(mapped)>=.5&&h(mapped)>=.5&&area(mapped)<width*height*.8)target.push(mapped)
  }
  return {images,paths}
}
function groupArtwork(rects:Rect[],gap=9):Rect[]{
  const result:Rect[]=[]
  for(const r of rects){
    let merged=r
    for(let i=result.length-1;i>=0;i--){
      const other=result[i],expanded=[merged[0]-gap,merged[1]-gap,merged[2]+gap,merged[3]+gap]
      if(overlap(expanded,other)>0){merged=union(merged,other);result.splice(i,1)}
    }
    result.push(merged)
  }
  return result
}
const tableCaptionRe=/^(?:Supplementary\s+)?(?:Table|Tab\.)\s*(?:\d+[a-z]?(?:\.\d+)*|[IVXLC]+)\s*[:.]/i
const sameHorizontal=(a:Rect,b:Rect)=>Math.min(a[2],b[2])-Math.max(a[0],b[0])>=Math.min(w(a),w(b))*.82
const overlapX=(a:Rect,b:Rect)=>Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))
function tableRows(lines:PdfTextLine[],box:Rect):PdfTextLine[][]{
  const selected=lines.filter(l=>overlapX(l.bbox,box)>=w(l.bbox)*.80&&l.bbox[1]>=box[1]-3&&l.bbox[3]<=box[3]+3)
    .sort((a,b)=>a.baseline-b.baseline||a.bbox[0]-b.bbox[0])
  const rows:PdfTextLine[][]=[]
  for(const line of selected){
    const prev=rows.at(-1)
    if(prev&&Math.abs(prev[0].baseline-line.baseline)<=Math.min(prev[0].height,line.height)*.32)prev.push(line)
    else rows.push([line])
  }
  const size=median(rows.flatMap(row=>row.map(l=>l.height)))
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i]
    if(!row.every(l=>l.height<size*.83&&l.spans.every(span=>/^\d{1,3}$/.test(span.text))))continue
    const main=rows.filter((target,j)=>j!==i&&target.some(l=>l.height>=size*.9)&&Math.abs(target[0].baseline-row[0].baseline)<size*.58)
      .sort((a,b)=>Math.abs(a[0].baseline-row[0].baseline)-Math.abs(b[0].baseline-row[0].baseline))[0]
    if(main){main.push(...row);rows.splice(i,1)}
  }
  return rows.map(row=>row.sort((a,b)=>a.bbox[0]-b.bbox[0]))
}
function cellsForRow(row:PdfTextLine[]):{text:string;x:number}[]{
  const spans=row.flatMap(l=>l.spans).sort((a,b)=>a.bbox[0]-b.bbox[0]),groups:Span[][]=[]
  const normal=median(spans.map(s=>s.height))
  for(const span of spans){
    const group=groups.at(-1),prior=group?.at(-1)
    if(!group||!prior||span.bbox[0]-prior.bbox[2]>normal*1.65)groups.push([span]);else group.push(span)
  }
  return groups.map(group=>({text:spanJoin(group),x:group[0].bbox[0]}))
}
const escapeCell=(text:string)=>text.replace(/[&<>"']/g,v=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[v]!))
function strictTableHtml(rows:PdfTextLine[][]):string{
  const cells=rows.map(cellsForRow)
  const count=cells[0]?.length??0
  // Only issue a structured table for consistent straight rows/cells. Other
  // tables remain complete original crops, no fabricated cell boundaries.
  if(cells.length<3||count<2||count>16||cells.some(row=>row.length!==count))return ''
  if(cells.some(row=>row.some((cell,i)=>Math.abs(cell.x-cells[0][i].x)>12)))return ''
  return '<table data-paperead-verified="1"><tbody>'+cells.map(row=>'<tr>'+row.map(cell=>'<td>'+escapeCell(cell.text)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
}
function wrappedCaption(caption:PdfTextLine,lines:PdfTextLine[]):string{
  let text=caption.text,prev=caption
  for(const line of lines.filter(l=>l!==caption&&l.bbox[1]>=caption.bbox[1]&&l.column===caption.column).sort((a,b)=>a.bbox[1]-b.bbox[1])){
    const gap=line.bbox[1]-prev.bbox[3]
    if(captionRe.test(line.text)||sentenceEnd.test(text)||gap<-.5*caption.height||gap>caption.height*.7||Math.abs(line.height-caption.height)>1.15||Math.abs(line.bbox[0]-caption.bbox[0])>caption.height*1.5)break
    text=normalJoin(text,line.text);prev=line
  }
  return text
}
function exampleTableHtml(rows:PdfTextLine[][]):string{
  // Geometry-led one-column example tables: only explicit source labels,
  // stand-alone colon headings followed by numbered items, and tightly
  // wrapped continuation lines. No document-specific heading names.
  const texts=rows.map(row=>row.map(l=>l.text).join(' '))
  const regions:{kind:'label'|'body'|'item';text:string}[]=[]
  const numbered=/^\d+[.)]\s+/
  const heading=(text:string)=>text.length<=100&&/[:：]$/.test(text)&&!numbered.test(text)
  const leadingLabel=/^[\p{L}][\p{L}\s()\d./'-]{0,38}[:：]\s+\S/u
  let labelCount=0,headings=0,items=0,activeHeader=false,itemsInHeader=0
  const normal=median(rows.flatMap(row=>row.map(l=>l.height)))
  for(let i=0;i<texts.length;i++){
    const text=texts[i], row=rows[i], previous=rows[i-1]
    if(heading(text)&&numbered.test(texts[i+1]??'')){
      if(activeHeader&&itemsInHeader===0)return ''
      headings++;activeHeader=true;itemsInHeader=0;regions.push({kind:'label',text});continue
    }
    if(numbered.test(text)&&activeHeader){
      items++;itemsInHeader++;regions.push({kind:'item',text});continue
    }
    if(leadingLabel.test(text)&&!heading(text)){
      labelCount++;regions.push({kind:'body',text});continue
    }
    const prev=regions.at(-1),gap=previous?Math.min(...row.map(l=>l.bbox[1]))-Math.max(...previous.map(l=>l.bbox[3])):Infinity
    if(!prev||prev.kind==='label'||gap>normal*1.35)return ''
    prev.text=normalJoin(prev.text,text)
  }
  if(labelCount<1||headings<2||items<4||itemsInHeader<1)return ''
  return '<table data-paperead-verified="1"><tbody>'+regions.map(r=>'<tr><'+(r.kind==='label'?'th':'td')+'>'+escapeCell(r.text)+'</'+(r.kind==='label'?'th':'td')+'></tr>').join('')+'</tbody></table>'
}
/** Repeated numeric columns can be verified directly from their physical
 * centers even if the PDF paints ten neighboring short values in one line. */
function numericTableHtml(rows:PdfTextLine[][]):string{
  const spans=rows.map(row=>row.flatMap(l=>l.spans).sort((a,b)=>a.bbox[0]-b.bbox[0]))
  const center=(span:Span)=>(span.bbox[0]+span.bbox[2])/2
  const number=(span:Span)=>/^[−+-]?\d+(?:[.,]\d+)?%?$/.test(span.text)
  const dataRows=spans.map((row,i)=>{
    const first=row.findIndex(number)
    return first>0&&row.length-first>=3&&row.slice(first).every(number)?{i,label:spanJoin(row.slice(0,first)),values:row.slice(first)}:null
  }).filter((row):row is NonNullable<typeof row>=>Boolean(row))
  if(dataRows.length<3||dataRows.at(-1)!.i!==rows.length-1)return ''
  const first=dataRows[0].i,count=dataRows[0].values.length
  if(first<1||first>4||count>16||dataRows.length!==rows.length-first||dataRows.some(r=>r.values.length!==count))return ''
  const centers=Array.from({length:count},(_,j)=>median(dataRows.map(r=>center(r.values[j]))))
  if(dataRows.some(r=>r.values.some((s,j)=>Math.abs(center(s)-centers[j])>Math.min(12,(centers[1]-centers[0])*.48))))return ''
  const headerSpans=spans.slice(0,first)
  const labelBoundary=(dataRows[0].values[0].bbox[0]+Math.max(...spans[first].filter(s=>!number(s)).map(s=>s.bbox[2])))/2
  const label=headerSpans.flat().filter(s=>s.bbox[2]<labelBoundary)
  if(!label.length||label.length>4)return ''
  const lower=headerSpans.at(-1)!.filter(s=>s.bbox[0]>=labelBoundary),slots:Span[][]=Array.from({length:count},()=>[])
  const nearest=(x:number)=>centers.reduce((best,c,i)=>Math.abs(c-x)<Math.abs(centers[best]-x)?i:best,0)
  for(const s of lower){const i=nearest(center(s));if(Math.abs(center(s)-centers[i])>Math.max(14,(centers[1]-centers[0])*.6))return '';slots[i].push(s)}
  if(slots.some(slot=>!slot.length))return ''
  const groups=headerSpans.slice(0,-1).flat().filter(s=>s.bbox[0]>=labelBoundary).sort((a,b)=>center(a)-center(b))
  if(groups.length>count||groups.length>8)return ''
  // Each top label is centered over a contiguous range of actual numeric
  // column centers. Choose the least-error partition, require tight fit.
  let best:{sizes:number[];cost:number}|null=null
  function visit(group:number,start:number,sizes:number[],cost:number){
    if(group===groups.length){if(start===count&&(!best||cost<best.cost))best={sizes,cost};return}
    for(let end=start+1;end<=count-(groups.length-group-1);end++){
      const expected=(centers[start]+centers[end-1])/2,error=Math.abs(center(groups[group])-expected)
      if(error>Math.max(10,(centers[1]-centers[0])*.62))continue
      visit(group+1,end,[...sizes,end-start],cost+error*error)
    }
  }
  if(groups.length)visit(0,0,[],0)
  const partition=best as {sizes:number[];cost:number}|null
  if(groups.length&&!partition)return ''
  const labelHtml='<th'+(groups.length?' rowspan="2"':'')+'>'+escapeCell(spanJoin(label))+'</th>'
  const upper=groups.length?'<tr>'+labelHtml+groups.map((s,i)=>'<th colspan="'+partition!.sizes[i]+'">'+escapeCell(s.text)+'</th>').join('')+'</tr>':''
  const lowerHtml='<tr>'+(groups.length?'':labelHtml)+slots.map(slot=>'<th>'+escapeCell(spanJoin(slot))+'</th>').join('')+'</tr>'
  return '<table data-paperead-verified="1"><thead>'+upper+lowerHtml+'</thead><tbody>'+dataRows.map(r=>'<tr><td>'+escapeCell(r.label)+'</td>'+r.values.map(v=>'<td>'+escapeCell(v.text)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
}
function sourceCellMarkup(spans:Span[]):string{
  const ordered=[...spans].sort((a,b)=>a.bbox[0]-b.bbox[0]),normal=Math.max(...ordered.map(s=>s.height))
  const baseline=median(ordered.filter(s=>s.height>=normal*.9).map(s=>s.baseline))
  let value='',previous:Span|undefined
  for(const span of ordered){
    const gap=previous?span.bbox[0]-previous.bbox[2]:0
    const separate=previous&&(previous.spaceAfter||span.spaceBefore||gap>Math.min(span.height,previous.height)*.18)
    const script=span.height<normal*.85&&Math.abs(span.baseline-baseline)>normal*.10?(span.baseline<baseline?'sup':'sub'):''
    value+=(value&&separate?' ':'')+(script?'<'+script+'>'+escapeCell(span.text)+'</'+script+'>':escapeCell(span.text))
    previous=span
  }
  return value
}
/** Stable left-aligned columns: each row must expose an actual span start
 * for each observed header anchor. Preserve small printed note markers via
 * their real superscript/subscript geometry, rather than flattening 7B¹⁶. */
function stableTextTableHtml(rows:PdfTextLine[][]):string{
  const heads=cellsForRow(rows[0]??[]),count=heads.length
  if(rows.length<3||count<2||count>16)return ''
  const anchors=heads.map(c=>c.x)
  if(anchors.some((x,i)=>i>0&&x-anchors[i-1]<24))return ''
  const all:Span[][][]=[]
  for(const row of rows){
    const spans=row.flatMap(l=>l.spans).sort((a,b)=>a.bbox[0]-b.bbox[0])
    if(anchors.some(x=>!spans.some(s=>Math.abs(s.bbox[0]-x)<8)))return ''
    const cells:Span[][]=anchors.map(()=>[])
    for(const span of spans){
      let index=anchors.length-1
      while(index>0&&span.bbox[0]<anchors[index]-5)index--
      if(index+1<anchors.length&&span.bbox[2]>anchors[index+1]+3)return ''
      cells[index].push(span)
    }
    if(cells.some(cell=>!cell.length))return ''
    all.push(cells)
  }
  const header='<thead><tr>'+all[0].map(cell=>'<th>'+sourceCellMarkup(cell)+'</th>').join('')+'</tr></thead>'
  return '<table data-paperead-verified="1">'+header+'<tbody>'+all.slice(1).map(row=>'<tr>'+row.map(cell=>'<td>'+sourceCellMarkup(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
}
function tableArtwork(bbox:Rect,caption:PdfTextLine,lines:PdfTextLine[]):Artwork|null{
  const rows=tableRows(lines,bbox)
  if(rows.length<2)return null
  let full=bbox
  for(const row of rows)for(const cell of row)full=union(full,cell.bbox)
  const text=rows.map(row=>row.map(line=>line.text).join(' | ')).join('\n')
  return {bbox:full,kind:'table',caption:wrappedCaption(caption,lines),text,tableHtml:exampleTableHtml(rows)||numericTableHtml(rows)||stableTextTableHtml(rows)||strictTableHtml(rows)}
}
export function tableRegions(lines:PdfTextLine[],paths:Rect[],width:number,height:number):Artwork[]{
  const detected:Artwork[]=[]
  for(const caption of lines.filter(l=>tableCaptionRe.test(l.text))){
    const previous=lines.filter(l=>l!==caption&&captionRe.test(l.text)&&l.bbox[3]<caption.bbox[1]&&overlapX(l.bbox,caption.bbox)>w(caption.bbox)*.35).sort((a,b)=>b.bbox[3]-a.bbox[3])[0]
    const floor=previous?previous.bbox[3]+1:Math.max(0,caption.bbox[1]-height*.65)
    const columnOk=(r:Rect)=>caption.column===1?r[2]<width*.58:caption.column===2?r[0]>width*.42:true
    const rules=paths.filter(r=>h(r)<4&&w(r)>Math.max(55,width*.13)&&w(r)>h(r)*22&&columnOk(r)&&sameHorizontal(r,caption.bbox)&&r[1]>=floor&&r[3]<=caption.bbox[1]+3)
      .sort((a,b)=>b[3]-a[3])
    const bottom=rules[0]
    let found:Artwork|null=null
    // Matched horizontal rules establish both outer bounds. A tall table is
    // not bounded by internal body prose or a fixed short distance to caption.
    if(bottom&&caption.bbox[1]-bottom[3]<Math.max(28,height*.045)){
      const topCandidates=rules.filter(r=>bottom[1]-r[3]>Math.max(25,height*.035)&&sameHorizontal(r,bottom)&&Math.abs(w(r)-w(bottom))<=Math.max(15,w(bottom)*.18))
        .sort((a,b)=>a[1]-b[1])
      for(const top of topCandidates){
        const box=[Math.min(top[0],bottom[0])-2,top[1]-3,Math.max(top[2],bottom[2])+2,bottom[3]+2]
        const rows=tableRows(lines,box)
        if(rows.length<2)continue
        const normal=median(rows.flatMap(row=>row.map(l=>l.height))),rowY=rows.map(row=>Math.min(...row.map(l=>l.bbox[1])))
        const largestGap=Math.max(0,...rowY.slice(1).map((y,i)=>y-rowY[i]))
        // Start/end rules alone are not enough: ensure the region is a
        // connected sequence of physical rows, not two unrelated objects.
        if(largestGap>Math.max(45,normal*4.2))continue
        found=tableArtwork(box,caption,lines);if(found)break
      }
    }
    // Strict borderless fallback from stable repeated cell starts or explicit
    // label-led example sections. Start at the text immediately before the
    // caption and stop at the first meaningful vertical whitespace break.
    if(!found){
      const lane=lines.filter(l=>l!==caption&&!captionRe.test(l.text)&&l.bbox[3]<=caption.bbox[1]&&l.bbox[1]>=floor&&columnOk(l.bbox)
        &&(caption.column!==0||overlapX(l.bbox,[0,0,width,height])>0))
        .sort((a,b)=>b.bbox[3]-a.bbox[3])
      const selected:PdfTextLine[]=[];let edge=caption.bbox[1]
      for(const line of lane){
        if(edge-line.bbox[3]>Math.max(16,line.height*1.7))break
        selected.push(line);edge=Math.min(edge,line.bbox[1])
      }
      if(selected.length>=3){
        const bbox=selected.map(l=>l.bbox).reduce(union),rows=tableRows(lines,bbox)
        const structured=strictTableHtml(rows)

        const exampleLabels=Boolean(exampleTableHtml(rows))
        if(structured||exampleLabels)found=tableArtwork(bbox,caption,lines)
      }
    }
    if(found)detected.push(found)
  }
  return detected
}
export function figureRegions(lines:PdfTextLine[],images:Rect[],paths:Rect[],width:number,height:number):Artwork[]{
  const usable=images.filter(r=>w(r)>width*.06&&h(r)>height*.025)
  const tableArt=tableRegions(lines,paths,width,height)
  const output:Artwork[]=[...groupArtwork(usable).filter(bbox=>!tableArt.some(table=>contains(table.bbox,bbox))).map(bbox=>({bbox,kind:'figure' as const})),...tableArt]
  for(const caption of lines.filter(l=>captionRe.test(l.text)&&!tableCaptionRe.test(l.text))){
    // Caption-associated paths provide strong evidence of an actual vector
    // chart/table. Never crop an arbitrary whitespace-only guess.
    const column=caption.column,center=(caption.bbox[0]+caption.bbox[2])/2
    const all=[...usable,...paths].filter(r=>{
      const horizontal=overlap([caption.bbox[0]-width*.05,0,caption.bbox[2]+width*.05,height],r)>0||
        (r[0]<=center&&r[2]>=center)
      return horizontal&&r[3]<=caption.bbox[1]+8&&caption.bbox[1]-r[3]<height*.38
        &&(column!==1||r[2]<=width*.59)&&(column!==2||r[0]>=width*.41)
    })
    if(!all.length)continue
    const closest=Math.max(...all.map(r=>r[3]))
    if(caption.bbox[1]-closest>Math.max(50,height*.09))continue
    let candidates=all.filter(r=>closest-r[3]<height*.32)
    // Stop at a preceding substantial prose line: prevents capturing another paragraph.
    const preceding=lines.filter(l=>l!==caption&&!captionRe.test(l.text)&&l.column===column&&l.bbox[3]<closest&&l.text.length>45&&w(l.bbox)>width*.24)
      .sort((a,b)=>b.bbox[3]-a.bbox[3])[0]
    if(preceding)candidates=candidates.filter(r=>r[1]>=preceding.bbox[3]-4)
    const previousCaption=lines.filter(l=>l!==caption&&captionRe.test(l.text)&&l.bbox[3]<closest
      &&overlap([caption.bbox[0]-35,0,caption.bbox[2]+35,height],l.bbox)>0).sort((a,b)=>b.bbox[3]-a.bbox[3])[0]
    if(previousCaption)candidates=candidates.filter(r=>r[1]>=previousCaption.bbox[3]-1)
    if(!candidates.length)continue
    let bbox=candidates.reduce(union)
    const labels=lines.filter(l=>l!==caption&&!captionRe.test(l.text)&&l.text.length<44
      &&l.bbox[1]>=bbox[1]-18&&l.bbox[3]<=Math.min(caption.bbox[1]-1,bbox[3]+18)
      &&l.bbox[0]>=bbox[0]-25&&l.bbox[2]<=bbox[2]+25)
    for(const label of labels)bbox=union(bbox,label.bbox)
    if(w(bbox)<width*.1||h(bbox)<height*.035||area(bbox)>width*height*.55)continue
    for(let i=output.length-1;i>=0;i--)if(contains(bbox,output[i].bbox))output.splice(i,1)
    output.push({bbox,kind:/^(?:Supplementary\s+)?(?:Table|Tab\.)/i.test(caption.text)?'table':'figure',caption:wrappedCaption(caption,lines)})
  }
  return output
}
function metadataText(value:unknown):string|undefined{
  if(Array.isArray(value))value=value.filter(v=>typeof v==='string').join(', ')
  if(typeof value!=='string')return undefined
  const text=clean(value).replace(/\s+/g,' ')
  return text&&text.length<=600&&!/^(?:untitled|unknown|anonymous|microsoft word|latex|document)$/i.test(text)?text:undefined
}
function inferMetadata(lines:PdfTextLine[],width:number,provided:LocalPdfMetadata):LocalPdfMetadata{
  const normal=median(lines.map(l=>l.height))
  const sorted=[...lines].sort((a,b)=>a.bbox[1]-b.bbox[1])
  const body=sorted.find(l=>/^(?:abstract|1\.?\s+introduction)\b/i.test(l.text))
  if(!body)return provided
  const top=sorted.filter(l=>l.bbox[1]<body.bbox[1]&&l.bbox[1]<body.bbox[1]-normal/2)
  const centered=top.filter(l=>l.height>=normal*1.22&&Math.abs((l.bbox[0]+l.bbox[2])/2-width*.5)<width*.2&&l.text.length>8)
  const title=provided.title??metadataText(centered.length?centered.map(l=>l.text).join(' '):undefined)
  const afterTitle=top.filter(l=>centered.length&&l.bbox[1]>=centered.at(-1)!.bbox[3]&&l.text.length<160)
  const affiliation=provided.affiliation??metadataText(afterTitle.filter(l=>emailRe.test(l.text)||/\b(?:university|institute|laboratory|department|school of|college of|research center|research centre|national library|library of|academy|hospital)\b/i.test(l.text)).map(l=>l.text).join(' · '))
  // Prefer metadata authors; infer only clearly name-like centered rows below title.
  const names=afterTitle.filter(l=>!emailRe.test(l.text)&&!/(?:university|institute|department|laboratory|school|college|research|abstract|conference|proceedings|library|hospital|academy)/i.test(l.text)
    &&Math.abs((l.bbox[0]+l.bbox[2])/2-width*.5)<width*.2&&(l.text.match(/\b\p{Lu}[\p{L}.'-]+/gu)??[]).length>=3&&(l.text.match(/\b\p{Ll}[\p{L}.'-]+/gu)??[]).every(v=>['and','de','van','von'].includes(v)))
  const authors=provided.authors??metadataText(names.map(l=>l.text).join(', '))
  const details={...provided.bibliography}
  const published=sorted.find(l=>/^(?:Proceedings of|Published in|Journal of|Conference on)\b/i.test(l.text))
  if(published&&!details.venue)details.venue=published.text
  if(published&&!details.year)details.year=(published.text+' '+sorted.filter(l=>Math.abs(l.bbox[1]-published.bbox[3])<25).map(l=>l.text).join(' ')).match(/\b(?:19|20)\d{2}\b/)?.[0]
  const doi=top.find(l=>/^\s*(?:doi\s*:|https?:\/\/doi\.org\/)/i.test(l.text))?.text.match(/10\.\d{4,9}\/[^\s]+/i)?.[0]
  if(doi&&!details.doi)details.doi=doi.replace(/[.,;]+$/,'')
  const keywords=sorted.find(l=>/^\s*keywords?\s*[:：]/i.test(l.text))?.text.replace(/^\s*keywords?\s*[:：]\s*/i,'')
  if(keywords&&!details.keywords)details.keywords=keywords.split(/[;,，；]/).map(v=>v.trim()).filter(Boolean).slice(0,20)
  return {title,authors,affiliation,bibliography:Object.keys(details).length?details:undefined}
}
/** Safe cross-column/page continuation only for short-incomplete boundary
 * sentences. The block retains its first page and real per-page bounding boxes. */
export function stitchPageContinuations(blocks:Block[],sizes:[number,number][],lexicon?:Set<string>):Block[]{
  const result:Block[]=[]
  const isFloat=(b:Block)=>b.kind==='figure'||b.kind==='table'||b.kind==='caption'||b.kind==='footnote'
  for(const b of blocks){
    let prior=result.length-1
    while(prior>=0&&isFloat(result[prior]))prior--
    const prev=result[prior],skipped=result.slice(prior+1),aPage=prev?.bboxes?.at(-1)?.[0]??prev?.page
    if(prev&&prev.kind==='para'&&b.kind==='para'&&aPage&&(b.page===aPage+1||b.page===aPage)&&prev.text.length+b.text.length<9000){
      const old=prev.bboxes?.at(-1)?.slice(1)??prev.bbox,oldSize=sizes[aPage-1],newSize=sizes[b.page-1]
      const floatOnNewLane=skipped.filter(f=>(f.kind==='figure'||f.kind==='table')&&f.page===b.page&&overlapX(f.bbox,b.bbox)>=Math.min(w(f.bbox),w(b.bbox))*.6&&f.bbox[3]<=b.bbox[1]+5)
      const lastFloatEnd=floatOnNewLane.length?Math.max(...skipped.filter(f=>f.page===b.page&&f.kind!=='footnote'&&overlapX(f.bbox,b.bbox)>=Math.min(w(f.bbox),w(b.bbox))*.5).map(f=>f.bbox[3])):0
      const floatAbove=newSize&&floatOnNewLane.some(f=>f.bbox[1]<newSize[1]*.28)&&lastFloatEnd>0&&b.bbox[1]-lastFloatEnd<newSize[1]*.09
      const atPageBoundary=oldSize&&newSize&&b.page===aPage+1&&old[3]>oldSize[1]*.68&&(b.bbox[1]<newSize[1]*.28||floatAbove)
      const atColumnBoundary=oldSize&&b.page===aPage&&old[2]<=oldSize[0]*.55&&b.bbox[0]>=oldSize[0]*.45&&old[3]>oldSize[1]*.64&&(b.bbox[1]<oldSize[1]*.42||floatAbove)
      // An explicit printed split word is strongest evidence when jumping
      // over an in-flow float. Otherwise require a lowercase continuation and
      // the preceding incomplete sentence, never a separate heading.
      const splitWord=/[A-Za-z-]{2,}[-\u00ad]$/.test(prev.text)&&/^[a-z]{2}/.test(b.text)
      const continuation=/^[a-z\p{Ll}\d(=−+]|^[A-Z]\s*=/u.test(b.text)
      const onlyMargin=skipped.every(f=>f.kind==='footnote')
      if((atPageBoundary||atColumnBoundary)&&!sentenceEnd.test(prev.text)&&continuation&&(onlyMargin||floatAbove&&(splitWord||/^[a-z\p{Ll}]/u.test(b.text)))){
        const merged=normalJoin(prev.text,b.text,lexicon)
        const offset=Array.from(merged.slice(0,merged.length-b.text.length)).length
        if(b.inline_math?.length)prev.inline_math=[...(prev.inline_math??[]),...b.inline_math.map(m=>({...m,start:m.start+offset,end:m.end+offset}))]
        prev.text=merged
        prev.bboxes=[...(prev.bboxes??[[prev.page,...prev.bbox]]),[b.page,...b.bbox]]
        continue
      }
    }
    result.push({...b})
  }
  return result.map((b,i)=>({...b,order:i}))
}
/** Inline math is safely retained as a source crop only when PDF.js exposes
 * the complete formula as a contiguous cluster of actual text spans. */
export function inlineMathRegions(row:PdfTextLine):{text:string;bbox:Rect}[]{
  const spans=row.spans,regions:{text:string;bbox:Rect}[]=[]
  const compact=(span:Span)=>span.text.length<=28&&!/[A-Za-z]{4,}/.test(span.text)&&(!/\b[A-Za-z]{2,3}\s+[A-Za-z]{2,3}\b/.test(span.text)||mathRe.test(span.text))&&/^[\p{L}\p{N}\p{Sm}\s|=≈≠≤≥∈∉∑∏∫√∞±×÷∇∂∀∃⊂⊆→←↔∩∪_^{}/()[\].,+*−-]+$/u.test(span.text)
  for(let i=0;i<spans.length;i++){
    const displaced=spans[i].height<row.height*.85&&Math.abs(spans[i].baseline-row.baseline)>1&&spans[i].text.length<=3
    if((!mathRe.test(spans[i].text)&&!displaced)||!compact(spans[i]))continue
    let left=i,right=i
    while(left>0&&compact(spans[left-1])&&spans[left].bbox[0]-spans[left-1].bbox[2]<row.height*.7&&right-left<8)left--
    while(right+1<spans.length&&compact(spans[right+1])&&spans[right+1].bbox[0]-spans[right].bbox[2]<row.height*.7&&right-left<8)right++
    const run=spans.slice(left,right+1),text=spanJoin(run)
    if(text.length>=2&&text.length<=80&&(mathRe.test(text)||displaced)){regions.push({text,bbox:run.map(s=>s.bbox).reduce(union)});i=right}
  }
  return regions
}
export async function extractLocalPdfText(url:string):Promise<ExtractedPdfText>{
  const {pdfjs}=await import('react-pdf')
  const {default:worker}=await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc=worker
  const task=pdfjs.getDocument({url,isEvalSupported:false,disableAutoFetch:true,disableStream:true})
  task.onPassword=()=>{void task.destroy()}
  const blocks:Block[]=[],assets:LocalPdfAsset[]=[],pageSizes:[number,number][]=[]
  let indexedPages=0,chars=0,assetBytes=0,artworkIncomplete=false,metadata:LocalPdfMetadata={}
  const lexicon=new Set<string>()
  try{
    const doc=await task.promise
    const info=await doc.getMetadata().catch(()=>null)
    const metaInfo=info?.info as {Title?:string;Author?:string}|undefined
    const xmp=info?.metadata
    const identifier=metadataText(xmp?.get('prism:doi'))??metadataText(xmp?.get('dc:identifier'))
    const doi=identifier?.match(/10\.\d{4,9}\/[^\s]+/i)?.[0]
    const year=metadataText(xmp?.get('prism:publicationDate')??xmp?.get('dcterms:issued'))?.match(/^(?:19|20)\d{2}/)?.[0]
    const venue=metadataText(xmp?.get('prism:publicationName'))
    const subject=xmp?.get('dc:subject')??xmp?.get('pdf:keywords')
    const keywords=(Array.isArray(subject)?subject:typeof subject==='string'?subject.split(/[;,]/):[]).filter(v=>typeof v==='string'&&v.trim()).map(v=>String(v).trim()).slice(0,20)
    metadata={title:metadataText(metaInfo?.Title)??metadataText(xmp?.get('dc:title')),authors:metadataText(metaInfo?.Author)??metadataText(xmp?.get('dc:creator')),
      bibliography:doi||year||venue||keywords.length?{doi,year,venue,keywords:keywords.length?keywords:undefined}:undefined}
    for(let n=1;n<=doc.numPages;n++){
      if(n>400||chars>2_000_000)break
      const page=await doc.getPage(n),viewport=page.getViewport({scale:1}),width=viewport.width,height=viewport.height
      pageSizes.push([width,height])
      let canvas:HTMLCanvasElement|null=null
      try{
        const content=await page.getTextContent(),lines=collectPdfLines(content.items,width,height,m=>pdfjs.Util.transform(viewport.transform,m))
        // Drop only obvious standalone page numbers at the physical margins.
        for(const line of lines)for(const word of line.text.match(/\b[A-Za-z]{5,35}\b/g)??[])lexicon.add(word.toLowerCase())
        const usable=lines.filter(l=>!( /^\d{1,5}$/.test(l.text)&& ((l.bbox[1]>height*.90&&Math.abs((l.bbox[0]+l.bbox[2])/2-width*.5)<width*.09)||l.bbox[3]<height*.035)))
        if(n===1)metadata=inferMetadata(usable,width,metadata)
        const ordered=orderPdfLines(usable,width)
        let art:Artwork[]=[],artworkPaths:Rect[]=[]
        try{
          const ops=await page.getOperatorList()
          const rects=artworkFromOperators(ops as unknown as {fnArray:number[];argsArray:unknown[][]},pdfjs.OPS as unknown as Record<string,number>,viewport.transform,width,height)
          artworkPaths=rects.paths
          art=figureRegions(ordered,rects.images,rects.paths,width,height)
          if(ordered.some(line=>captionRe.test(line.text)&&!art.some(region=>region.caption?.startsWith(line.text))))artworkIncomplete=true
        }catch{artworkIncomplete=true}
        // An image-only/scan page has no searchable text. Preserve the entire
        // original page rather than displaying isolated raster patches or an
        // empty paragraph, and mark it explicitly as not OCR processed.
        if(!usable.length){
          art=[{kind:'figure',bbox:[0,0,width,height],caption:`第 ${n} 页原始图像（无可提取文本，未进行 OCR）`}]
          artworkIncomplete=true
        }
        const next=paragraphRows(usable.filter(l=>!art.some(a=>contains(a.bbox,l.bbox)&&!captionRe.test(l.text))),n,width,metadata,blocks.length,lexicon)
        const capture=async(b:Block,bbox:Rect,suffix='',skipBlank=false):Promise<string|null>=>{
          if(assets.length>=600||assetBytes>=75*1024*1024){artworkIncomplete=true;return null}
          try{
            // Render one page at a bounded 2x resolution and crop from actual pixels.
            const scale=Math.min(2.2,Math.sqrt(5_500_000/(width*height)),3200/Math.max(width,height))
            if(!canvas){
              canvas=document.createElement('canvas');const v=page.getViewport({scale})
              canvas.width=Math.ceil(v.width);canvas.height=Math.ceil(v.height)
              const ctx=canvas.getContext('2d');if(!ctx)throw new Error('canvas')
              await page.render({canvas,canvasContext:ctx,viewport:v}).promise
            }
            // A pure white canvas is an actual blank page, not a source
            // scan. Preserve any visible ink (including very faint scans).
            if(skipBlank){
              const pixels=canvas.getContext('2d')?.getImageData(0,0,canvas.width,canvas.height).data
              if(pixels){
                let visible=false
                for(let i=0;i<pixels.length;i+=4){
                  if(pixels[i+3]&&(pixels[i]!==255||pixels[i+1]!==255||pixels[i+2]!==255)){visible=true;break}
                }
                if(!visible)return null
              }
            }
            const pad=suffix?2:5,x=Math.max(0,Math.floor((bbox[0]-pad)*scale)),y=Math.max(0,Math.floor((bbox[1]-pad)*scale))
            const right=Math.min(canvas.width,Math.ceil((bbox[2]+pad)*scale)),bottom=Math.min(canvas.height,Math.ceil((bbox[3]+pad)*scale))
            if(right<=x||bottom<=y)return null
            const crop=document.createElement('canvas');crop.width=right-x;crop.height=bottom-y
            const ctx=crop.getContext('2d');if(!ctx)return null
            ctx.drawImage(canvas,x,y,crop.width,crop.height,0,0,crop.width,crop.height)
            const blob=await new Promise<Blob|null>(resolve=>crop.toBlob(resolve,'image/png'));crop.width=0;crop.height=0
            if(!blob||assetBytes+blob.size>75*1024*1024){artworkIncomplete=true;return null}
            const path='local-pdf-index/'+b.id+suffix+'.png';assets.push({path,blob});assetBytes+=blob.size;return path
          }catch{artworkIncomplete=true;return null}
        }
        for(const b of next.blocks){
          if(b.kind==='equation'){
            const path=await capture(b,b.bbox)
            const sourceSpans=(next.rows.get(b.id)??[]).flatMap(row=>row.spans)
            const explicit=deriveExplicitDisplayEquation(b.text)
            const latex=explicit?.latex??deriveVerifiedLocalMath(sourceSpans,b.text,artworkPaths)
            if(latex)b.latex=latex
            if(explicit?.number)b.eq_number=explicit.number
            if(path)b.image_path=path
            else if(!latex){b.kind='para';b.translatable=false}
          }else if(b.kind==='para'){
            let cursor=0
            for(const row of next.rows.get(b.id)??[]){
              for(const region of selectLocalMathRuns(row,artworkPaths)){
                const start=b.text.indexOf(region.text,cursor)
                if(start<0)continue
                const from=Array.from(b.text.slice(0,start)).length,to=from+Array.from(region.text).length
                if(b.inline_math?.some(m=>m.start<to&&m.end>from))continue
                const path=region.latex?null:await capture(b,region.bbox,'-inline'+(b.inline_math?.length??0))
                if(path||region.latex)(b.inline_math??=[]).push({start:from,end:to,latex:region.latex??'',source:region.text,fallback:!region.latex,image_path:path})
                cursor=start+region.text.length
              }
            }
          }
        }
        for(let i=0;i<art.length;i++){
          const a=art[i],b=buildBlock('local-v'+LOCAL_PDF_INDEX_VERSION+'-p'+n+'-art'+(i+1),n,a.kind,a.text??'',a.bbox,0)
          const path=await capture(b,b.bbox,'',!usable.length)
          if(path){b.image_path=path;b.caption=a.caption??'';b.table_html=a.tableHtml??'';next.blocks.push(b)}
          else{
            // Keep text within a failed artwork region instead of silently deleting it.
            next.blocks.push(...paragraphRows(usable.filter(l=>contains(a.bbox,l.bbox)),n,width,metadata).blocks.map((r,j)=>({...r,id:b.id+'-text'+j})))
          }
        }
        // Keep artwork with its nearest column and reading order.
        const columns=orderPdfLines(next.blocks.map(b=>({text:b.text,bbox:b.bbox,height:median(usable.map(l=>l.height)),baseline:b.bbox[3],spans:[],column:0})),width)
        const byRect=new Map(next.blocks.map(b=>[b.bbox,b]))
        const pageBlocks=columns.map(l=>byRect.get(l.bbox)!).filter(Boolean)
        blocks.push(...pageBlocks)
        chars+=pageBlocks.reduce((sum,b)=>sum+b.text.length,0);indexedPages=n
      }finally{
        // TypeScript cannot observe assignment inside the async closure.
        const allocated=canvas as HTMLCanvasElement|null;if(allocated){allocated.width=0;allocated.height=0}
        page.cleanup()
      }
      if(n%2===0)await new Promise(resolve=>setTimeout(resolve,0))
    }
    return {blocks:stitchPageContinuations(blocks,pageSizes,lexicon),pageSizes,indexedPages,assets,metadata,artworkIncomplete}
  }finally{await task.destroy().catch(()=>undefined)}
}
