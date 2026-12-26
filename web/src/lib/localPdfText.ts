import type { Block } from '../types'

/** Conservative extraction for mobile PDFs with a text layer. This does not
 * claim OCR, formula reconstruction, or BabelDOC-quality original layout. */
export interface ExtractedPdfText {
  blocks: Block[]
  pageSizes: [number,number][]
  indexedPages: number
}
type TextItemLike = { str: string; transform: number[]; width: number; height: number; hasEOL?: boolean }
type Line = { text: string; bbox: number[]; height: number }

const union = (a:number[], b:number[]) => [
  Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3]),
]
const clamp = (n:number, max:number) => Math.max(0,Math.min(max,n))

/** Input order follows the actual PDF text layer. Group adjacent text into
 * lines and short paragraph-sized blocks, preserving page anchors. */
export function textLayerBlocks(
  items: unknown[], page: number, width: number, height: number,
  transform: (m:number[]) => number[], startOrder = 0,
): Block[] {
  const lines: Line[] = []
  let line: Line | null = null
  const pushLine = () => { if (line?.text.trim()) lines.push({...line,text:line.text.trim()}); line=null }
  for (const value of items) {
    const item = value as Partial<TextItemLike>
    if (typeof item.str !== 'string' || !Array.isArray(item.transform)) continue
    const text = item.str.replace(/[\u0000-\u001f]/g,' ').trim()
    if (!text) { if (item.hasEOL) pushLine(); continue }
    const t = transform(item.transform)
    if (!t.every(Number.isFinite)) continue
    const fontHeight = Math.max(1,Math.hypot(t[2],t[3]) || item.height || 1)
    const advance = Math.max(1,item.width || text.length*fontHeight*.5)
    const norm = Math.hypot(t[0],t[1]) || 1
    const endX = t[4] + t[0]/norm*advance, endY = t[5]+t[1]/norm*advance
    const rect = [clamp(Math.min(t[4],endX),width),clamp(Math.min(t[5],endY)-fontHeight,height),
      clamp(Math.max(t[4],endX),width),clamp(Math.max(t[5],endY),height)]
    if (rect[2] <= rect[0] || rect[3] <= rect[1]) continue
    const sameLine = line && Math.abs(line.bbox[3]-rect[3]) <= Math.max(2,fontHeight*.45) &&
      rect[0] >= line.bbox[0]-fontHeight && rect[0]-line.bbox[2] < fontHeight*4
    if (!sameLine) pushLine()
    if (!line) line={text,bbox:rect,height:fontHeight}
    else { line.text += ' '+text; line.bbox=union(line.bbox,rect) }
    if (item.hasEOL) pushLine()
  }
  pushLine()

  const blocks: Block[]=[]
  let paragraph: Line | null = null, previous: Line | null=null
  const push = () => {
    if (!paragraph?.text.trim()) { paragraph=null; return }
    const text=paragraph.text.trim()
    blocks.push({
      id:`local-p${page}-b${blocks.length+1}`, order:startOrder+blocks.length,page,kind:'para',
      level:0,section:'',text,translated:'',image_path:null,table_html:'',caption:'',
      translatable:/[\p{L}\p{N}]/u.test(text),bbox:paragraph.bbox,
    })
    paragraph=null
  }
  for(const row of lines) {
    const gap=previous?row.bbox[1]-previous.bbox[3]:0
    const nearby=paragraph && previous && gap>=-row.height*.45 && gap<=row.height*1.6 &&
      Math.abs(row.bbox[0]-paragraph.bbox[0]) <= Math.max(20,row.height*2) &&
      Math.abs(row.height-paragraph.height) <= paragraph.height*.4 &&
      paragraph.text.length+row.text.length<=1500
    if(!nearby)push()
    if(!paragraph)paragraph={...row}
    else{paragraph.text += ' '+row.text; paragraph.bbox=union(paragraph.bbox,row.bbox)}
    previous=row
  }
  push()
  return blocks
}

export async function extractLocalPdfText(url: string): Promise<ExtractedPdfText> {
  const {pdfjs}=await import('react-pdf')
  const {default:worker}=await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc=worker
  const task=pdfjs.getDocument({url,isEvalSupported:false,disableAutoFetch:true,disableStream:true})
  task.onPassword=()=>{void task.destroy()}
  const blocks:Block[]=[]
  const pageSizes:[number,number][]=[]
  let indexedPages=0, chars=0
  try{
    const doc=await task.promise
    for(let n=1;n<=doc.numPages;n++){
      // Bound indexing on low-memory phones; original PDF remains undiminished.
      if(n>400 || chars>2_000_000)break
      const page=await doc.getPage(n)
      const viewport=page.getViewport({scale:1})
      pageSizes.push([viewport.width,viewport.height])
      try{
        const content=await page.getTextContent()
        const next=textLayerBlocks(content.items,n,viewport.width,viewport.height,
          m=>pdfjs.Util.transform(viewport.transform,m),blocks.length)
        blocks.push(...next)
        chars+=next.reduce((sum,b)=>sum+b.text.length,0)
        indexedPages=n
      }finally{page.cleanup()}
      // Yield the browser main thread between pages while the original renders.
      if(n%3===0)await new Promise(resolve=>setTimeout(resolve,0))
    }
    return{blocks,pageSizes,indexedPages}
  }finally{await task.destroy().catch(()=>undefined)}
}
