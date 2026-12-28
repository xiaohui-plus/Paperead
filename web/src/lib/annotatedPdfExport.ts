/** Vector export of a *copy* of a PDF. Nothing here mutates the stored source.
 * pdf-lib is MIT, pinned in web/package-lock.json. Original content streams,
 * searchable text and page boxes remain PDF content, not screenshots. */
import { BlendMode, LineCapStyle, PDFDocument, PDFHexString, PDFName, rgb, type PDFPage, type RGB } from 'pdf-lib'
import type { Annotation, PdfRect, PdfStroke } from './library'
import { savedInkPath } from './pdfInkGeometry'
import { isWebpImage, webpToPng } from './webpExport'

type XY = { x: number; y: number }
export interface ExportSupplement {
  id: string; paperId: string; anchorPage: number; position: 'before' | 'after' | 'end'; createdAt: number
  template: 'blank' | 'ruled' | 'grid'; width: number; height: number; strokes: PdfStroke[]; image?: Blob
}
export interface AnnotatedExportResult { bytes: Uint8Array<ArrayBuffer>; pageCount: number; skippedMarks: number; supplementCount: number }
const PALETTE: Record<string,string> = { yellow:'#f2c200', green:'#3fbf6f', blue:'#3f86d6', pink:'#e35d9b' }
const clamp = (n:number, low=0, high=1) => Math.min(high, Math.max(low,n))
const finite = (n:unknown):n is number => typeof n==='number' && Number.isFinite(n)
function color(hex: string): RGB {
  let value = PALETTE[hex] || hex
  if (!/^#[a-f\d]{6}$/i.test(value)) value='#3f86d6'
  return rgb(parseInt(value.slice(1,3),16)/255,parseInt(value.slice(3,5),16)/255,parseInt(value.slice(5,7),16)/255)
}
interface Geometry { width: number; height:number; map(x:number,y:number):XY }
/** Same visual top-left, rotated CropBox/MediaBox intersection as PDF.js
 * PageViewport. PDF geometry units are the source PDF's user units. */
export function pageGeometry(page:PDFPage): Geometry {
  const media=page.getMediaBox(), crop=page.getCropBox()
  let x=Math.max(media.x,crop.x), y=Math.max(media.y,crop.y)
  let w=Math.min(media.x+media.width,crop.x+crop.width)-x, h=Math.min(media.y+media.height,crop.y+crop.height)-y
  if (!(w>0&&h>0)) { x=media.x; y=media.y; w=media.width; h=media.height }
  if (!finite(w)||!finite(h)||w<=0||h<=0) throw new Error('无法确定 PDF 页面尺寸')
  const rotation=((page.getRotation().angle % 360)+360)%360
  switch (rotation) {
    case 90: return {width:h,height:w,map:(nx,ny)=>({x:x+ny*w,y:y+nx*h})}
    case 180: return {width:w,height:h,map:(nx,ny)=>({x:x+(1-nx)*w,y:y+ny*h})}
    case 270: return {width:h,height:w,map:(nx,ny)=>({x:x+(1-ny)*w,y:y+(1-nx)*h})}
    default:return {width:w,height:h,map:(nx,ny)=>({x:x+nx*w,y:y+(1-ny)*h})}
  }
}
const svgXY=(p:XY)=>`${p.x.toFixed(5)},${(-p.y).toFixed(5)}`
function pathPoint(g: Geometry,x:number,y:number) { return svgXY(g.map(x,y)) }
function rectFit(rect:PdfRect):PdfRect|null {
  if(!rect||![rect.x,rect.y,rect.w,rect.h].every(finite)||rect.w<=0||rect.h<=0)return null
  const x=clamp(rect.x),y=clamp(rect.y),w=clamp(rect.x+rect.w)-x,h=clamp(rect.y+rect.h)-y
  return w>0&&h>0?{x,y,w,h}:null
}
function strokePath(path:string,g:Geometry):string {
  // savedInkPath generates only absolute M/Q/Z and decimal coordinate pairs.
  // Map *all* control/end points through rotation + crop; no rasterization.
  return path.replace(/(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?),(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi,(_,x,y)=>pathPoint(g,Number(x),Number(y)))
}
function drawInk(page:PDFPage,g:Geometry,stroke:PdfStroke,marker=false):boolean {
  if(!stroke?.points?.length||stroke.points.length>100000||!finite(stroke.width)||stroke.width<=0||!finite(stroke.opacity)
    ||stroke.points.some(p=>!Array.isArray(p)||p.length!==2||!finite(p[0])||!finite(p[1])))return false
  const tint=color(stroke.color), opacity=clamp(stroke.opacity), blendMode=marker?BlendMode.Multiply:BlendMode.Normal
  const smooth=savedInkPath(stroke)
  if(smooth){
    page.drawSvgPath(strokePath(smooth,g),{x:0,y:0,color:tint,opacity,blendMode})
    return true
  }
  // Legacy non-scaling SVG widths were CSS px. Use 72/96 pt per CSS px.
  const thickness=clamp(stroke.width*.75,.15,96)
  const pts=stroke.points.map(([x,y])=>g.map(clamp(x),clamp(y)))
  if(pts.length===1){page.drawCircle({x:pts[0].x,y:pts[0].y,size:thickness/2,color:tint,opacity,blendMode});return true}
  let path='M'+svgXY(pts[0])
  for(const p of pts.slice(1))path+='L'+svgXY(p)
  page.drawSvgPath(path,{x:0,y:0,borderColor:tint,borderWidth:thickness,borderOpacity:opacity,borderLineCap:LineCapStyle.Round,blendMode})
  return true
}
function drawRect(page:PDFPage,g:Geometry,rect:PdfRect,item:Annotation):void {
  const {x,y,w,h}=rect, tint=color(item.color)
  if(item.kind==='highlight'){
    const path='M'+pathPoint(g,x,y)+'L'+pathPoint(g,x+w,y)+'L'+pathPoint(g,x+w,y+h)+'L'+pathPoint(g,x,y+h)+'Z'
    page.drawSvgPath(path,{x:0,y:0,color:tint,opacity:.30,blendMode:BlendMode.Multiply})
  } else {
    // Underline / wavy are in visual reading order, including rotated pages.
    const baseline=clamp(y+h-0.6/g.height)
    if(item.line_style==='wavy'){
      const cycles=Math.max(1,Math.round(w*g.width/5)), steps=Math.min(4000,cycles*8)
      const amplitude=Math.min(1.25,h*g.height*.13)/g.height
      let path='M'+pathPoint(g,x,baseline)
      for(let i=1;i<=steps;i++)path+='L'+pathPoint(g,x+w*i/steps,clamp(baseline+amplitude*Math.sin(2*Math.PI*cycles*i/steps)))
      page.drawSvgPath(path,{x:0,y:0,borderColor:tint,borderWidth:.85,borderOpacity:.95,borderLineCap:LineCapStyle.Round})
    } else {
      page.drawLine({start:g.map(x,baseline),end:g.map(x+w,baseline),color:tint,thickness:1.15,opacity:.95,lineCap:LineCapStyle.Round})
    }
  }
}
function addNote(doc:PDFDocument,page:PDFPage,g:Geometry,item:Annotation,anchor:XY|null):boolean {
  const note=item.note?.trim()
  if(!note || !anchor)return false
  // Standard PDF Text annotation preserves Unicode note text (including CJK)
  // without embedding an extra font or covering the original paper.
  const size=14, nx=clamp(anchor.x,0,Math.max(0,1-size/g.width)), ny=clamp(anchor.y,0,Math.max(0,1-size/g.height))
  const a=g.map(nx,ny), b=g.map(nx+size/g.width,ny+size/g.height)
  const c=color(item.color)
  const annot=doc.context.obj({
    Type:PDFName.of('Annot'),Subtype:PDFName.of('Text'),
    Rect:[Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y)],
    Contents:PDFHexString.fromText(note.slice(0,12000)),
    T:PDFHexString.fromText('Paperead'),Name:PDFName.of('Comment'),
    C:[c.red,c.green,c.blue],F:4,Open:false,
  })
  page.node.addAnnot(doc.context.register(annot))
  return true
}
async function insertSupplement(doc:PDFDocument,index:number,s:ExportSupplement){
  // The supplement store defines A4 pages, but respect checked dimensions.
  if(!finite(s.width)||!finite(s.height)||s.width<100||s.height<100||s.width>2000||s.height>2000)throw new Error('附页尺寸无效')
  const page=doc.insertPage(index,[s.width,s.height]), g=pageGeometry(page)
  const guides=rgb(0.863,0.898,0.929)
  if(s.template==='ruled'||s.template==='grid'){
    for(let y=24;y<s.height;y+=24)page.drawLine({start:{x:0,y},end:{x:s.width,y},color:guides,thickness:.5})
    if(s.template==='grid')for(let x=24;x<s.width;x+=24)page.drawLine({start:{x,y:0},end:{x,y:s.height},color:guides,thickness:.5})
  }
  if(s.image){
    if(s.image.size>15*1024*1024)throw new Error('附页图片过大')
    const bytes=await s.image.arrayBuffer()
    if(bytes.byteLength>15*1024*1024)throw new Error('附页图片过大')
    const head=new Uint8Array(bytes,0,Math.min(8,bytes.byteLength))
    const image=head[0]===0x89&&head[1]===0x50&&head[2]===0x4e&&head[3]===0x47?await doc.embedPng(bytes)
      :head[0]===0xff&&head[1]===0xd8?await doc.embedJpg(bytes)
      :isWebpImage(new Uint8Array(bytes))?await doc.embedPng(await webpToPng(new Uint8Array(bytes))):null
    if(!image)throw new Error('附页图片暂不支持此格式')
    const dims=image.scaleToFit(s.width,s.height)
    page.drawImage(image,{x:(s.width-dims.width)/2,y:(s.height-dims.height)/2,...dims})
  }
  for(const stroke of s.strokes||[])if(!drawInk(page,g,stroke))throw new Error('附页包含无法导出的笔迹')
}
export async function exportAnnotatedPdf(source:Blob|Uint8Array, annotations:Annotation[], supplements:ExportSupplement[]=[],
  onProgress?:(done:number,total:number)=>void):Promise<AnnotatedExportResult>{
  const bytes=source instanceof Blob?new Uint8Array(await source.arrayBuffer()):source
  if(bytes.byteLength>200*1024*1024)throw new Error('本机导出暂支持 200 MB 以内的原文 PDF')
  // Reject encryption/read failures, never bypass restrictions with ignoreEncryption.
  const doc=await PDFDocument.load(bytes,{updateMetadata:false})
  const pages=doc.getPages()
  const count=pages.length
  const geometries=pages.map(pageGeometry)
  let skippedMarks=0
  for(const item of annotations){
    if(item.pdf_side==='zh'||!Number.isInteger(item.page)||!item.page||item.page<1||item.page>count){skippedMarks++;continue}
    const page=pages[item.page-1],g=geometries[item.page-1]
    let painted=false,anchor:XY|null=null
    if(item.strokes?.length){
      for(const stroke of item.strokes){
        if(drawInk(page,g,stroke,item.kind==='highlight')){
          painted=true
          if(!anchor){const [x,y]=stroke.points[0];anchor={x,y}}
        }
      }
    }else for(const raw of item.rects??[]){
      const rect=rectFit(raw)
      if(!rect)continue
      drawRect(page,g,rect,item);painted=true
      if(!anchor)anchor={x:rect.x+rect.w,y:rect.y}
    }
    if(addNote(doc,page,g,item,anchor))painted=true
    if(!painted)skippedMarks++
  }
  // Draw all original annotations before inserting pages; anchor uses the
  // original PDF page number (never shifted by a previous supplement).
  const order=supplements.slice().sort((a,b)=>{
    const pos=(s:ExportSupplement)=>s.position==='end'?count*2+1:clamp(s.anchorPage,1,count)*2+(s.position==='before'?-1:0)
    return pos(a)-pos(b)||a.createdAt-b.createdAt||a.id.localeCompare(b.id)
  })
  let inserted=0
  for(const s of order){
    const originalIndex=s.position==='end'?count:clamp(s.anchorPage,1,count)+(s.position==='before'?-1:0)
    await insertSupplement(doc,originalIndex+inserted,s)
    inserted++;onProgress?.(inserted,order.length)
  }
  const output=await doc.save({useObjectStreams:true})
  // A separate copy avoids mutation of the original, even if callers reuse input.
  return {bytes:new Uint8Array(output),pageCount:doc.getPageCount(),skippedMarks,supplementCount:inserted}
}
