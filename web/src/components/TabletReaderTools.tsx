import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Expand, Grid2X2, Image, List, Maximize2, MessageSquareText, Minus, Plus, SlidersHorizontal, Sparkles, X, FileDown, FilePlus2 } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { readSupplementOverview } from './TabletSupplementPages'
import { SUPPLEMENT_TEMPLATES, SUPPLEMENT_GUIDE_SPACING, SUPPLEMENT_GUIDE_COLOR, type SupplementPage } from '../lib/tabletSupplementPages'
import { savedInkPath } from '../lib/pdfInkGeometry'
import { dispatchTabletReaderTool, resetTabletShortcuts, TABLET_TOOLS, updateTabletReaderPrefs, useTabletReaderPrefs, type TabletMargin, type TabletReaderTool } from '../lib/tabletReaderPrefs'
import { useTabletToolAvailable } from '../lib/tabletToolAvailability'
import './tablet-reader-tools.css'

const ICONS = {chat:Sparkles,comments:MessageSquareText,outline:List,figures:Image,overview:Grid2X2,focus:Maximize2,margin:Expand}
export function TabletToolIcon({tool}:{tool:TabletReaderTool}) { const Icon=ICONS[tool]; return <Icon /> }

function Thumbnail({doc,page}:{doc:PDFDocumentProxy;page:number}) {
  const canvas=useRef<HTMLCanvasElement>(null)
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    let stopped=false
    let task:ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']>|undefined
    const el=canvas.current
    if(!el)return
    setFailed(false)
    void (async()=>{
      try{
        const pdfPage=await doc.getPage(page)
        if(stopped)return
        const v=pdfPage.getViewport({scale:1})
        const base=Math.min(108/v.width,124/v.height)
        const ratio=Math.min(window.devicePixelRatio || 1,2)
        const view=pdfPage.getViewport({scale:base*ratio})
        el.width=Math.ceil(view.width);el.height=Math.ceil(view.height)
        el.style.width=(v.width*base)+'px';el.style.height=(v.height*base)+'px'
        task=pdfPage.render({canvas:el, canvasContext:el.getContext('2d')!,viewport:view})
        await task.promise
      }catch{if(!stopped)setFailed(true)}
    })()
    return()=>{stopped=true;task?.cancel()}
  },[doc,page])
  return <span className="tablet-thumb-paper">{failed ? <span>无法预览</span> : <canvas ref={canvas} aria-label={'第 '+page+' 页缩略图'}/>}</span>
}

function SupplementThumbnail({page}:{page:SupplementPage}){
  const [url,setUrl]=useState('')
  useEffect(()=>{
    setUrl('')
    // Only trusted local image Blobs from the app's approved import formats.
    if(!(page.image instanceof Blob)||!['image/png','image/jpeg','image/webp'].includes(page.image.type))return
    const objectUrl=URL.createObjectURL(page.image);setUrl(objectUrl)
    return()=>URL.revokeObjectURL(objectUrl)
  },[page.image])
  return <span className="tablet-thumb-paper"><span className="tablet-thumb-supplement" data-template={page.template}>
    <svg viewBox={'0 0 '+page.width+' '+page.height} preserveAspectRatio="none" aria-hidden="true">
      {page.template!=='blank'&&Array.from({length:Math.floor(page.height/SUPPLEMENT_GUIDE_SPACING)-1},(_,i)=><line key={i} x1="0" y1={(i+1)*SUPPLEMENT_GUIDE_SPACING} x2={page.width} y2={(i+1)*SUPPLEMENT_GUIDE_SPACING} stroke={SUPPLEMENT_GUIDE_COLOR} strokeWidth="2"/>)}
      {page.template==='grid'&&Array.from({length:Math.floor(page.width/SUPPLEMENT_GUIDE_SPACING)},(_,i)=><line key={i} x1={(i+1)*SUPPLEMENT_GUIDE_SPACING} y1="0" x2={(i+1)*SUPPLEMENT_GUIDE_SPACING} y2={page.height} stroke={SUPPLEMENT_GUIDE_COLOR} strokeWidth="2"/>)}
    </svg>
    {url&&<img src={url} alt="" draggable={false}/>}
    <svg className="tablet-thumb-supplement-ink" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">{page.strokes.map((stroke,i)=>{
      const path=savedInkPath(stroke)
      if(path)return <path key={i} d={path} fill={stroke.color} fillOpacity={stroke.opacity}/>
      const points=stroke.points.map(p=>p.join(',')).join(' ')
      return points?<polyline key={i} points={stroke.points.length===1?points+' '+(stroke.points[0][0]+.0001)+','+stroke.points[0][1]:points} fill="none" stroke={stroke.color} strokeWidth={Math.max(.3,stroke.width*.14)} strokeOpacity={stroke.opacity} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>:null
    })}</svg>
  </span></span>
}
type OverviewSheet = {kind:'original';page:number}|{kind:'supplement';page:SupplementPage;index:number}
/** Keep original page indexes distinct from inserted paper, in reader order. */
function buildOverviewSheets(total:number,supplements:SupplementPage[]):OverviewSheet[]{
  const before=new Map<number,OverviewSheet[]>(),after=new Map<number,OverviewSheet[]>(),end:OverviewSheet[]=[]
  supplements.forEach((page,index)=>{
    if(page.position!=='end'&&page.anchorPage>total)return
    const sheet:OverviewSheet={kind:'supplement',page,index:index+1}
    if(page.position==='end'){end.push(sheet);return}
    const target=page.position==='before'?before:after
    const bucket=target.get(page.anchorPage)??[];bucket.push(sheet);target.set(page.anchorPage,bucket)
  })
  const sheets:OverviewSheet[]=[]
  for(let page=1;page<=total;page++)sheets.push(...(before.get(page)??[]),{kind:'original',page},...(after.get(page)??[]))
  return [...sheets,...end]
}

/** Only viewport rows and one row of overscan are mounted. Off-screen work
 * cancels; source PDF bytes are never copied. Supplement previews use local data. */
function ThumbnailOverview({doc,page,paperId,includeSupplements,onJump,onSupplementJump}:{doc:PDFDocumentProxy;page:number;paperId:string;includeSupplements:boolean;onJump:(page:number)=>void;onSupplementJump:(id:string)=>void}) {
  const scroll=useRef<HTMLDivElement>(null)
  const [area,setArea]=useState({top:0,height:420})
  const [jump,setJump]=useState(String(page))
  const [supplements,setSupplements]=useState<SupplementPage[]>([])
  const [loading,setLoading]=useState(includeSupplements)
  const [error,setError]=useState(false)
  const [currentSupplement,setCurrentSupplement]=useState<string|null>(null)
  useLayoutEffect(()=>{
    if(!includeSupplements)return
    const view=scroll.current?.closest('.app')?.querySelector<HTMLElement>('.pdf-view')
    if(!view)return
    const rect=view.getBoundingClientRect(),sample=rect.top+Math.min(160,rect.height*.25)
    const sheet=Array.from(view.querySelectorAll<HTMLElement>('[data-supplement-id]')).find(el=>{const r=el.getBoundingClientRect();return r.top<=sample&&r.bottom>sample})
    setCurrentSupplement(sheet?.dataset.supplementId??null)
  },[paperId,includeSupplements])
  useEffect(()=>{
    let cancelled=false;setSupplements([]);setError(false);setLoading(includeSupplements)
    if(includeSupplements)void readSupplementOverview(paperId).then(rows=>{
      if(!cancelled){setSupplements(rows);setLoading(false)}
    }).catch(()=>{if(!cancelled){setError(true);setLoading(false)}})
    return()=>{cancelled=true}
  },[paperId,includeSupplements])
  const sheets=useMemo(()=>buildOverviewSheets(doc.numPages,supplements),[doc.numPages,supplements])
  const supplementCount=sheets.length-doc.numPages
  const rowHeight=155,cols=2,rowCount=Math.ceil(sheets.length/cols)
  const activeSupplement=!!currentSupplement&&supplements.some(item=>item.id===currentSupplement)
  const initialRow=Math.max(0,Math.floor(sheets.findIndex(sheet=>activeSupplement?sheet.kind==='supplement'&&sheet.page.id===currentSupplement:sheet.kind==='original'&&sheet.page===page)/cols))
  useLayoutEffect(()=>{
    const el=scroll.current
    if(!el)return
    el.scrollTop=initialRow*rowHeight
    const refresh=()=>setArea({top:el.scrollTop,height:el.clientHeight})
    refresh()
    const ro=new ResizeObserver(refresh);ro.observe(el)
    return()=>ro.disconnect()
  },[doc,supplementCount])
  const first=Math.max(0,Math.floor(area.top/rowHeight)-1), last=Math.min(rowCount,Math.ceil((area.top+area.height)/rowHeight)+1)
  return <>
    <form className="tablet-thumb-jump" onSubmit={e=>{e.preventDefault();const n=Number(jump);if(Number.isInteger(n)&&n>=1&&n<=doc.numPages)onJump(n)}}>
      <span>原文 {doc.numPages} 页{includeSupplements&&!loading&&!error?' · 附页 '+supplementCount+' 张':''}</span><input type="number" aria-label="跳到页码" min={1} max={doc.numPages} value={jump} onChange={e=>setJump(e.target.value)} /><button type="submit">跳转</button>
    </form>
    {loading&&<div className="tablet-thumb-status">正在读取本机附页…</div>}
    {error&&<div className="tablet-thumb-status" role="status">附页暂时无法读取，仍可跳转原文。</div>}
    <div ref={scroll} className="tablet-thumb-viewport" onScroll={e=>setArea({top:e.currentTarget.scrollTop,height:e.currentTarget.clientHeight})}>
      <div style={{height:rowCount*rowHeight,position:'relative'}}>
        {Array.from({length:last-first},(_,i)=>first+i).map(row=><div className="tablet-thumb-row" key={row} style={{top:row*rowHeight,height:rowHeight}}>
          {sheets.slice(row*cols,row*cols+cols).map(sheet=>sheet.kind==='original'?<button className="tablet-thumb" type="button" key={'original-'+sheet.page} aria-label={'跳到第 '+sheet.page+' 页'} aria-current={!activeSupplement&&page===sheet.page?'page':undefined} data-overview-page={sheet.page} onClick={()=>onJump(sheet.page)}>
            <Thumbnail doc={doc} page={sheet.page}/><span>{sheet.page}</span>
          </button>:<button className="tablet-thumb tablet-thumb-supplement-button" type="button" key={sheet.page.id} aria-label={'跳到附页 '+sheet.index} aria-current={sheet.page.id===currentSupplement?'page':undefined} data-overview-supplement-id={sheet.page.id} onClick={()=>onSupplementJump(sheet.page.id)}>
            <SupplementThumbnail page={sheet.page}/><span>附页 {sheet.index} · {SUPPLEMENT_TEMPLATES[sheet.page.template]}</span>
          </button>)}
        </div>)}
      </div>
    </div>
  </>
}
type Screen = 'menu'|'overview'|'margin'|'customize'
interface Props {
  active: boolean; paperId:string; page:number; doc:PDFDocumentProxy|null
  pdfMode:boolean; dualMode:boolean; canShowPdf:boolean
  open:boolean; onOpen:(open:boolean)=>void
  onJump:(page:number)=>void; onFocus:()=>void
  existing:ReactNode
}

export function TabletReaderTools({active,paperId,page,doc,pdfMode,dualMode,canShowPdf,open,onOpen,onJump,onFocus,existing}:Props){
  const [screen,setScreen]=useState<Screen>('menu')
  const prefs=useTabletReaderPrefs()
  const panel=useRef<HTMLElement>(null)
  const marginFrame=useRef(0)
  useEffect(()=>()=>cancelAnimationFrame(marginFrame.current),[])
  const addAvailable=useTabletToolAvailable(paperId,'add-supplement-page')
  const exportAvailable=useTabletToolAvailable(paperId,'export-annotated-pdf')
  const pdf=!!doc&&(pdfMode||dualMode)
  const close=()=>{onOpen(false);setScreen('menu')}
  const enter=(next:Screen)=>{setScreen(next);onOpen(true)}
  useEffect(()=>{
    if(!active)return
    window.dispatchEvent(new CustomEvent('paperead:tablet:query-tools',{detail:{paperId}}))
    const toolEvent=(e:Event)=>{
      const detail=(e as CustomEvent).detail
      if(detail?.paperId!==paperId)return
      if(detail.tool==='overview'&&pdf)enter('overview')
      else if(detail.tool==='margin'&&(pdfMode||dualMode))enter('margin')
      else if(detail.tool==='focus'){close();onFocus()}
    }
    window.addEventListener('paperead:tablet:reader-tool',toolEvent)
    return()=>window.removeEventListener('paperead:tablet:reader-tool',toolEvent)
  },[active,paperId,pdf,pdfMode,dualMode,onFocus])
  useEffect(()=>{if(!open)setScreen('menu')},[open])
  useEffect(()=>{
    if(!open||!active)return
    const outside=(e:PointerEvent)=>{const target=e.target as HTMLElement|null;if(target&&!panel.current?.contains(target)&&!target.closest('[data-tablet-more], [data-tablet-action]'))close()}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();e.preventDefault();close()}}
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape,true)
    return()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true)}
  },[open,active])
  if(!open||!active)return null
  const select=(tool:TabletReaderTool)=>{
    if(tool==='overview'){if(pdf)enter('overview');return}
    if(tool==='margin'){enter('margin');return}
    if(tool==='focus'){close();onFocus();return}
    close();dispatchTabletReaderTool(paperId,tool)
  }
  const external=(tool:'add-supplement-page'|'export-annotated-pdf')=>{
    close();window.dispatchEvent(new CustomEvent('paperead:tablet:'+tool,{detail:{paperId,page,currentPage:page}}))
  }
  const applyMargin=(margin:TabletMargin)=>{
    if(margin===prefs.margin)return
    cancelAnimationFrame(marginFrame.current)
    const app=panel.current?.closest('.app')
    const anchors=Array.from(app?.querySelectorAll<HTMLElement>('.pdf-view')??[]).flatMap(view=>{
      const top=view.getBoundingClientRect().top
      const frames=Array.from(view.querySelectorAll<HTMLElement>('.pdf-page[data-page] .pdf-page-frame'))
      const frame=frames.find(el=>el.getBoundingClientRect().bottom>top+1)
      if(!frame)return []
      const r=frame.getBoundingClientRect()
      return [{view,frame,offset:Math.max(0,Math.min(1,(top-r.top)/Math.max(1,r.height)))}]
    })
    updateTabletReaderPrefs({margin})
    marginFrame.current=requestAnimationFrame(()=>{marginFrame.current=requestAnimationFrame(()=>{
      for(const {view,frame,offset} of anchors){
        if(!view.isConnected||!frame.isConnected)continue
        const top=view.getBoundingClientRect().top,r=frame.getBoundingClientRect()
        view.scrollTop+=r.top+offset*r.height-top
      }
    })})
  }
  const move=(i:number,d:number)=>{
    const next=[...prefs.shortcuts];if(i+d<0||i+d>=next.length)return
    ;[next[i],next[i+d]]=[next[i+d],next[i]];updateTabletReaderPrefs({shortcuts:next})
  }
  const title={menu:'更多操作',overview:'页面总览',margin:'页面留白',customize:'自定义快捷栏'}[screen]
  const options:{key:TabletMargin;label:string;description:string}[]=[{key:'narrow',label:'窄',description:'尽量使用屏幕'},{key:'default',label:'标准',description:'恢复默认显示'},{key:'wide',label:'宽',description:'保留页面外侧空间'}]
  return <section ref={panel} className="tablet-tool-popover" data-tablet-tool-screen={screen} role="dialog" aria-label={title}>
    <header>{screen!=='menu'&&<button type="button" aria-label="返回更多操作" onClick={()=>setScreen('menu')}><ChevronLeft/></button>}<strong>{title}</strong><button type="button" aria-label="关闭工具菜单" onClick={close}><X/></button></header>
    {screen==='menu'&&<div className="tablet-tool-menu">
      {TABLET_TOOLS.filter(t=>t.key==='overview'||t.key==='focus'||t.key==='margin'||!prefs.shortcuts.includes(t.key)).map(t=>
        (t.key==='overview'&&!pdf || t.key==='margin'&&!(pdfMode||dualMode)) ? null : <button type="button" data-tablet-menu-tool={t.key} key={t.key} onClick={()=>select(t.key)}><TabletToolIcon tool={t.key}/><span>{t.label}</span>{(t.key==='overview'||t.key==='margin')&&<ChevronRight/>}</button>)}
      {addAvailable&&pdfMode&&!dualMode&&<button type="button" onClick={()=>external('add-supplement-page')}><FilePlus2/><span>添加页面</span></button>}
      {exportAvailable&&canShowPdf&&<button type="button" onClick={()=>external('export-annotated-pdf')}><FileDown/><span>导出带笔迹 PDF</span></button>}
      <div className="tablet-tool-menu-divider"/>
      {existing}
      <div className="tablet-tool-menu-divider"/>
      <button type="button" data-tablet-menu-tool="customize" onClick={()=>setScreen('customize')}><SlidersHorizontal/><span>自定义快捷栏</span><ChevronRight/></button>
    </div>}
    {screen==='overview'&&doc&&pdf&&<ThumbnailOverview doc={doc} page={page} paperId={paperId} includeSupplements={pdfMode&&!dualMode&&addAvailable} onJump={n=>{close();onJump(n)}} onSupplementJump={supplementId=>{close();window.dispatchEvent(new CustomEvent('paperead:tablet:jump-supplement-page',{detail:{paperId,supplementId}}))}}/>}
    {screen==='margin'&&<div className="tablet-margin-options">
      <p>仅调整页面外侧留白，不修改 PDF 或批注。</p>
      {options.map(opt=><button type="button" key={opt.key} data-margin={opt.key} aria-pressed={prefs.margin===opt.key} onClick={()=>applyMargin(opt.key)}><i/><span><strong>{opt.label}</strong><small>{opt.description}</small></span>{prefs.margin===opt.key&&<Check/>}</button>)}
    </div>}
    {screen==='customize'&&<div className="tablet-shortcut-options">
      <p>已固定 · 调整显示顺序</p>
      {prefs.shortcuts.map((key,i)=><div className="tablet-shortcut-row" key={key}><TabletToolIcon tool={key}/><span>{TABLET_TOOLS.find(t=>t.key===key)?.label}</span>
        <button type="button" aria-label={'上移 '+key} disabled={i===0} onClick={()=>move(i,-1)}><ArrowUp/></button>
        <button type="button" aria-label={'下移 '+key} disabled={i===prefs.shortcuts.length-1} onClick={()=>move(i,1)}><ArrowDown/></button>
        <button type="button" aria-label={'移除 '+key} onClick={()=>updateTabletReaderPrefs({shortcuts:prefs.shortcuts.filter(k=>k!==key)})}><Minus/></button>
      </div>)}
      <p>其他工具</p>
      {TABLET_TOOLS.filter(t=>!prefs.shortcuts.includes(t.key)).map(t=><button type="button" className="tablet-shortcut-add" aria-label={'添加 '+t.key} key={t.key} onClick={()=>updateTabletReaderPrefs({shortcuts:[...prefs.shortcuts,t.key]})}><TabletToolIcon tool={t.key}/><span>{t.label}</span><Plus/></button>)}
      <button type="button" className="tablet-shortcut-reset" onClick={resetTabletShortcuts}>恢复默认</button>
    </div>}
  </section>
}
