import { useEffect, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import { IconHand } from '../../components/icons'
import { Maximize2 } from 'lucide-react'
import { useContinuousPages, usePreviewPan } from './continuousPreview'
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
const PDF_OPTIONS={cMapUrl:'/pdfjs-support/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs-support/standard_fonts/',wasmUrl:'/pdfjs-support/wasm/',iccUrl:'/pdfjs-support/iccs/'}

function pdfPixelRatio(): number {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  return Math.min(2.5, Math.max(1.5, dpr * 1.2))
}
export type PdfPreviewMetadata={title?:string;authors?:string;pages:number}
interface Props { url:string;title:string;compact?:boolean;onMetadata?:(metadata:PdfPreviewMetadata)=>void }
const metadataText=(value:unknown)=>typeof value==='string'&&value.trim()?value.trim().slice(0,500):undefined
/** Continuous PDF preview: one actual viewport and nearby-page rendering. */
export function PdfViewer({url,title,onMetadata,compact=false}:Props) {
  const [pages,setPages]=useState(0)
  const [zoom,setZoom]=useState(1)
  const [width,setWidth]=useState(720)
  const [hand,setHand]=useState(false)
  const [ratios,setRatios]=useState<Record<number,number>>({})
  const scrollRef=useRef<HTMLDivElement>(null)
  const {current,hot,jumpTo}=useContinuousPages(pages,scrollRef)
  const pan=usePreviewPan(hand)
  useEffect(()=>{
    const el=scrollRef.current
    if(!el)return
    const observer=new ResizeObserver(entries=>{
      const next=entries[0]?.contentRect.width
      if(next)setWidth(next)
    })
    observer.observe(el);return()=>observer.disconnect()
  },[])
  const pageWidth=Math.max(120,Math.floor(width*zoom))
  return <div className={"pdf-preview"+(compact?" pdf-preview-compact":"")}>
    <div className="pdf-preview-toolbar">
      <span className="pdf-preview-page">{!compact&&"第"}
        <input type="number" aria-label="PDF 页码" min={1} max={pages||1} value={Math.min(current+1,pages||1)}
          onChange={event=>{const next=Number(event.target.value);if(Number.isFinite(next)&&next>=1&&next<=pages)jumpTo(next-1)}}/>
        {compact?' / ':' 页 / 共 '}{pages||'—'}{!compact&&' 页'}
      </span>
      <i className="pdf-preview-sep"/>
      <button type="button" disabled={zoom<=.5} title="缩小" onClick={()=>setZoom(v=>Math.max(.5,v-.25))}>−</button>
      <span className="pdf-preview-zoom">{Math.round(zoom*100)}%</span>
      <button type="button" disabled={zoom>=3} title="放大" onClick={()=>setZoom(v=>Math.min(3,v+.25))}>+</button>
      <button type="button" title="适应宽度" aria-label="适应宽度" onClick={()=>setZoom(1)}>{compact?<Maximize2 size={15}/>:"适应宽度"}</button>
      {!compact&&<button type="button" className="preview-hand-toggle" aria-pressed={hand} aria-label="手形拖动预览" title={hand?'退出手形工具':'按住鼠标左键拖动预览'} onClick={()=>setHand(v=>!v)}><IconHand/></button>}
    </div>
    <div className="pdf-preview-scroll continuous-preview-scroll" ref={scrollRef} aria-label="PDF 连续预览" tabIndex={0} {...pan}>
      <Document file={url} options={PDF_OPTIONS} loading={<p className="project-preview-note">正在加载 PDF…</p>}
        error={<p className="project-preview-note">PDF 加载失败，可右上角下载后查看。</p>}
        onLoadSuccess={doc=>{
          setPages(doc.numPages)
          if(onMetadata)void doc.getMetadata().then(result=>{
            const info=result.info as Record<string,unknown>|undefined
            onMetadata({title:metadataText(info?.Title),authors:metadataText(info?.Author),pages:doc.numPages})
          }).catch(()=>onMetadata({pages:doc.numPages}))
        }}>
        {Array.from({length:pages},(_,index)=>{
          const ratio=ratios[index]||ratios[0]||1.414
          return <div className="pdf-preview-sheet continuous-preview-page" data-preview-page={index} key={index}
              style={{width:pageWidth,minHeight:pageWidth*ratio}}>
            {hot.has(index)?<Page pageNumber={index+1} width={pageWidth}
              devicePixelRatio={pdfPixelRatio()} renderTextLayer renderAnnotationLayer
              onLoadSuccess={pdfPage=>{
                const viewport=pdfPage.getViewport({scale:1})
                const next=viewport.height/Math.max(viewport.width,1)
                setRatios(prev=>Math.abs((prev[index]||0)-next)<.001?prev:{...prev,[index]:next})
              }} loading={<span className="continuous-preview-placeholder">正在渲染第 {index+1} 页…</span>}/>
              :<span className="continuous-preview-placeholder">第 {index+1} 页</span>}
          </div>
        })}
      </Document>
      {!compact&&<p className="pdf-preview-hint">{title}</p>}
    </div>
  </div>
}
