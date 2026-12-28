import {useEffect,useLayoutEffect,useRef,useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {InkTrace,InkBounds,pointInRect,pointerSamples,rectangleOutline,type InkPoint,type InkTool} from '../lib/pdfInkInput'
import {savedInkPath,eraseInkStroke} from '../lib/pdfInkGeometry'
import {activeTabletInkBrush,penPrefs,eraserPrefs,TABLET_INK_PROFILES} from '../lib/annotationPrefs'
import {ANNOTATION_COLOR_HEX,type PdfStroke} from '../lib/library'
import type {PdfTool} from './Annotations'
import {deleteSupplementPage,listSavedSupplementPages,makeSupplementPage,orderedSupplementPages,putSupplementPage,SUPPLEMENT_TEMPLATES,SUPPLEMENT_POSITIONS,SUPPLEMENT_GUIDE_SPACING,SUPPLEMENT_GUIDE_COLOR,type SupplementPage,type SupplementTemplate,type SupplementPosition} from '../lib/tabletSupplementPages'
import '../tablet-supplement-pages.css'

// Keep unsaved drafts visible even if the reader temporarily unmounts (mode/tab switch).
const unsavedDrafts=new Map<string,SupplementPage>()
export async function readSupplementOverview(paperId:string){
 const saved=await listSavedSupplementPages(paperId)
 const byId=new Map(saved.map(row=>[row.id,row]))
 for(const row of unsavedDrafts.values())if(row.paperId===paperId)byId.set(row.id,row)
 return orderedSupplementPages([...byId.values()])
}
type PagePatch=Partial<Pick<SupplementPage,'strokes'|'image'>>
type Draw={id:number;bounds:InkBounds;tool:InkTool|'eraser';trace?:InkTrace;last:InkPoint;original:PdfStroke[];erased:PdfStroke[];changed:boolean}
function StoredStroke({stroke}:{stroke:PdfStroke}){const path=savedInkPath(stroke);if(path)return <path d={path} fill={stroke.color} fillOpacity={stroke.opacity}/>
 const ps=stroke.points.map(p=>p.join(',')).join(' ');if(!ps)return null
 return <polyline points={stroke.points.length===1?ps+' '+(stroke.points[0][0]+.0001)+','+stroke.points[0][1]:ps} fill="none" stroke={stroke.color} strokeWidth={stroke.width} strokeOpacity={stroke.opacity} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
}
function SupplementSheet({page,width,viewportWidth,tool,onChange,onDelete,onReturn,error,onRetry}:{page:SupplementPage;width:number|undefined;viewportWidth:number;tool:PdfTool|null;onChange:(patch:PagePatch)=>void;onDelete:()=>void;onReturn:()=>void;error?:string;onRetry?:()=>void}){
 const board=useRef<HTMLDivElement>(null),file=useRef<HTMLInputElement>(null),draw=useRef<Draw|null>(null),palmAt=useRef(0),paint=useRef<number|null>(null)
 const [preview,setPreview]=useState<PdfStroke[]|null>(null),[imageUrl,setImageUrl]=useState(''),[message,setMessage]=useState(''),[confirmDelete,setConfirmDelete]=useState(false)
 const [imageAction,setImageAction]=useState<'replace'|'remove'|null>(null)
 const strokesRef=useRef(page.strokes);strokesRef.current=page.strokes
 const pendingTrace=useRef<InkTrace[]>([]),timers=useRef(new Set<number>()), undo=useRef<PdfStroke[][]>([])
 useEffect(()=>{if(!page.image){setImageUrl('');return}const url=URL.createObjectURL(page.image);setImageUrl(url);return ()=>URL.revokeObjectURL(url)},[page.image])
 useLayoutEffect(()=>{for(const trace of pendingTrace.current)trace.dispose();pendingTrace.current=[]},[page.strokes])
 const flush=()=>{if(paint.current!==null){cancelAnimationFrame(paint.current);paint.current=null}}
 const cancel=()=>{const d=draw.current;draw.current=null;d?.bounds.dispose();d?.trace?.dispose();flush();setPreview(null)}
 useEffect(()=>()=>{const d=draw.current;d?.bounds.dispose();d?.trace?.dispose();flush();pendingTrace.current.forEach(t=>t.dispose());timers.current.forEach(clearTimeout)},[])
 useEffect(()=>{if(draw.current)cancel()},[tool])
 const commit=(strokes:PdfStroke[])=>{undo.current.push(strokesRef.current);if(undo.current.length>30)undo.current.shift();setPreview(null);onChange({strokes})}
 const eraseNear=(d:Draw,p:InkPoint,rect:DOMRect)=>{const prefs=eraserPrefs(),radius=Math.max(2,prefs.size/2),distance=Math.hypot((p.x-d.last.x)*rect.width,(p.y-d.last.y)*rect.height),steps=Math.min(64,Math.max(1,Math.ceil(distance/Math.max(2,radius/2))))
   for(let i=1;i<=steps;i++){const t=i/steps,center={x:d.last.x+(p.x-d.last.x)*t,y:d.last.y+(p.y-d.last.y)*t};const next=d.erased.flatMap(stroke=>eraseInkStroke(stroke,center,rect.width,rect.height,radius,prefs.mode) as PdfStroke[]);if(next.length!==d.erased.length||next.some((s,j)=>s!==d.erased[j]))d.changed=true;d.erased=next}d.last=p
   if(d.changed&&paint.current===null)paint.current=requestAnimationFrame(()=>{paint.current=null;setPreview(draw.current===d?d.erased:null)})
 }
 const down=(e:ReactPointerEvent<HTMLDivElement>)=>{
   const pen=e.pointerType==='pen',penEraser=pen&&(e.button===5||Boolean(e.buttons&32))
   if(e.pointerType==='touch'){if(draw.current||palmAt.current&&performance.now()-palmAt.current<250){e.stopPropagation();e.preventDefault();return}if(tool!=='pen'||penPrefs(activeTabletInkBrush()).stylusOnly)return}
   if(!tool||tool==='hand'||!e.isPrimary||(!penEraser&&e.button!==0)||draw.current)return
   if(tool==='lasso'){e.stopPropagation();setMessage('附页支持书写和橡皮，套索暂用于原始 PDF。');return}
   if(e.pointerType!=='pen'&&e.pointerType!=='touch')return
   e.stopPropagation();e.preventDefault();if(pen)palmAt.current=performance.now();setMessage('')
   const rect=e.currentTarget.getBoundingClientRect();if(!rect.width||!rect.height)return
   const start=pointInRect(e.nativeEvent,rect),bounds=new InkBounds(e.currentTarget,rect),key=penEraser?'eraser':tool==='highlight'?'marker':tool
   try{e.currentTarget.setPointerCapture(e.pointerId)}catch{}
   const d:Draw={id:e.pointerId,bounds,tool:key as Draw['tool'],last:start,original:strokesRef.current,erased:strokesRef.current,changed:false}
   draw.current=d
   if(d.tool==='eraser'){eraseNear(d,start,rect);return}
   const prefs=penPrefs(tool==='pen'?activeTabletInkBrush():tool as Exclude<typeof tool,'hand'|'lasso'|'eraser'>),mark=['underline','wavy','highlight'].includes(tool)
   d.trace=new InkTrace(e.currentTarget,d.tool,start,{color:prefs.inkHex??ANNOTATION_COLOR_HEX[prefs.color],width:tool==='highlight'?16:prefs.width,opacity:tool==='highlight'?.38:prefs.opacity},mark||prefs.straight,{width:rect.width,height:rect.height,pressure:prefs.pressure!==false,stylus:pen,profile:tool==='pen'?TABLET_INK_PROFILES[activeTabletInkBrush()]:undefined})
 }
 const move=(e:ReactPointerEvent<HTMLDivElement>,final=false)=>{
   const d=draw.current;if(!d||d.id!==e.pointerId)return false;e.stopPropagation();e.preventDefault();if(e.pointerType==='pen')palmAt.current=performance.now()
   const rect=d.bounds.get(),samples=pointerSamples(e.nativeEvent);let changed=false
   for(let i=0;i<samples.length;i++){const p=pointInRect(samples[i],rect);if(d.tool==='eraser')eraseNear(d,p,rect);else if(d.trace?.add(p,rect,final&&i===samples.length-1))changed=true}
   if(changed&&!final)d.trace?.requestPaint()
   return true
 }
 const end=(e:ReactPointerEvent<HTMLDivElement>,save:boolean)=>{const d=draw.current;if(!d||d.id!==e.pointerId)return;if(save)move(e,true);else e.stopPropagation();draw.current=null;d.bounds.dispose();flush();try{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId)}catch{}
   if(!save){d.trace?.dispose();setPreview(null);return}
   if(d.tool==='eraser'){if(d.changed)commit(d.erased);setPreview(null);return}
   const trace=d.trace;if(!trace)return;trace.flush(true)
   if(d.tool==='laser'){trace.finishLaser();const timer=window.setTimeout(()=>{trace.dispose();timers.current.delete(timer)},1400);timers.current.add(timer);return}
   const points=d.tool==='rect'?rectangleOutline(trace.points[0],trace.points[1]??trace.points[0]):trace.renderedPoints(),strokes:PdfStroke[]=[]
   for(let i=0;i<points.length;i+=19999){const part=points.slice(i,i+20000);if(i&&part.length<2)break;strokes.push({...trace.style,points:part.map(p=>[p.x,p.y]),...(trace.ink?{ink:trace.metadata(part)}:{})})}
   pendingTrace.current.push(trace);commit([...strokesRef.current,...strokes])
 }
 const storeImage=async(f:File)=>{if(!['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>10*1024*1024||!f.size){setMessage('请选择小于 10 MB 的 PNG/JPEG/WebP 图片。');return}
  const url=URL.createObjectURL(f);try{const image=new Image();image.src=url;await image.decode();if(image.naturalWidth*image.naturalHeight>30_000_000)throw new Error('图片像素过大');onChange({image:f});setMessage('')}catch{setMessage('无法解码图片，或图片像素过大。')}finally{URL.revokeObjectURL(url)}
 }
 const position=page.position==='end'?'文档末尾':`原文第 ${page.anchorPage} 页${page.position==='before'?'前':'后'}`
 return <section className="tablet-supplement-row" data-supplement-id={page.id} style={{width,'--supplement-ui-width':viewportWidth+'px'} as CSSProperties} aria-label={'手写附页 · '+position}>
   <header className="tablet-supplement-header" onPointerDown={e=>e.stopPropagation()}><span><strong>补充页</strong> · {position} · {SUPPLEMENT_TEMPLATES[page.template]}</span><div><button type="button" onClick={onReturn}>原文</button><button type="button" disabled={!undo.current.length} onClick={()=>{const previous=undo.current.pop();if(previous)onChange({strokes:previous})}}>撤销笔迹</button><button type="button" onClick={()=>page.image?setImageAction('replace'):file.current?.click()}>图片</button>{page.image&&<button type="button" onClick={()=>setImageAction('remove')}>移除图片</button>}<button type="button" onClick={()=>setConfirmDelete(true)} aria-label="删除此附页">删除</button></div></header>
   <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void storeImage(f)}}/>
   {imageAction&&<div className="tablet-supplement-message" onPointerDown={e=>e.stopPropagation()}>{imageAction==='replace'?'替换当前附页图片？':'移除此附页的图片？'} <button onClick={()=>{const action=imageAction;setImageAction(null);if(action==='replace')file.current?.click();else onChange({image:undefined})}}>确认</button><button onClick={()=>setImageAction(null)}>取消</button></div>}
   {confirmDelete&&<div className="tablet-supplement-message" onPointerDown={e=>e.stopPropagation()}>删除这张附页及其本地笔迹？原 PDF 不受影响。 <button onClick={()=>{setConfirmDelete(false);onDelete()}}>删除附页</button><button onClick={()=>setConfirmDelete(false)}>取消</button></div>}
   {error&&<div className="tablet-supplement-message" role="alert" onPointerDown={e=>e.stopPropagation()}>{error} {onRetry&&<button onClick={onRetry}>重试保存</button>}</div>}{message&&<div className="tablet-supplement-message" role="status">{message}</div>}
   <div ref={board} className="tablet-supplement-canvas" style={{aspectRatio:`${page.width}/${page.height}`}} onPointerDown={down} onPointerMove={e=>{move(e)}} onPointerUp={e=>end(e,true)} onPointerCancel={e=>end(e,false)} onLostPointerCapture={e=>end(e,false)}>
    <svg className="tablet-supplement-template" viewBox={`0 0 ${page.width} ${page.height}`} preserveAspectRatio="none" aria-hidden="true">{page.template!=='blank'&&Array.from({length:Math.floor(page.height/SUPPLEMENT_GUIDE_SPACING)-1},(_,i)=>{const y=(i+1)*SUPPLEMENT_GUIDE_SPACING;return <line key={y} x1="0" y1={y} x2={page.width} y2={y} stroke={SUPPLEMENT_GUIDE_COLOR} strokeWidth=".5"/>})}{page.template==='grid'&&Array.from({length:Math.floor(page.width/SUPPLEMENT_GUIDE_SPACING)},(_,i)=>{const x=(i+1)*SUPPLEMENT_GUIDE_SPACING;return <line key={x} x1={x} y1="0" x2={x} y2={page.height} stroke={SUPPLEMENT_GUIDE_COLOR} strokeWidth=".5"/>})}</svg>
    {imageUrl&&<img className="tablet-supplement-image" src={imageUrl} alt="附页图片" draggable={false}/>}
    <svg className="pdf-draw-layer tablet-supplement-strokes" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">{(preview??page.strokes).map((stroke,i)=><StoredStroke key={i} stroke={stroke}/>)}</svg>
   </div>
 </section>
}

/** Only mounted paper/side receives events. Reader page numbers never include these sheets. */
export function useTabletSupplementPages({paperId,total,enabled,active,scrollRef,tool,displayWidth,viewportWidth,onReturn,onFocus}:{paperId:string;total:number;enabled:boolean;active:boolean;scrollRef:RefObject<HTMLDivElement|null>;tool:PdfTool|null;displayWidth:number|undefined;viewportWidth:number;onReturn:(page:number)=>void;onFocus:()=>void}){
 const [loaded,setLoaded]=useState(false),[rows,setRows]=useState<SupplementPage[]>([]),[dialog,setDialog]=useState<number|null>(null),[position,setPosition]=useState<SupplementPosition>('after'),[template,setTemplate]=useState<SupplementTemplate>('blank'),[error,setError]=useState(''),[errors,setErrors]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false)
 const rowRef=useRef(rows);rowRef.current=rows;const deleting=useRef(new Set<string>()),jump=useRef<string|null>(null),paperKey=useRef(paperId);paperKey.current=paperId
 useEffect(()=>{let disposed=false;setLoaded(false);setRows([]);setDialog(null);setError('');if(!enabled)return
   const merge=(saved:SupplementPage[])=>{const drafts=[...unsavedDrafts.values()].filter(p=>p.paperId===paperId);const byId=new Map(saved.map(p=>[p.id,p]));drafts.forEach(p=>byId.set(p.id,p));if(!disposed){setRows(orderedSupplementPages([...byId.values()]));setErrors(Object.fromEntries(drafts.map(p=>[p.id,'此附页修改未保存，仍保留在画面上。'])));setLoaded(true)}}
   void listSavedSupplementPages(paperId).then(merge,()=>{if(!disposed){setError('无法读取本地附页，请尝试重新打开文档。');const drafts=[...unsavedDrafts.values()].filter(p=>p.paperId===paperId);if(drafts.length)merge(drafts)}});return ()=>{disposed=true}
 },[paperId,enabled])
 useEffect(()=>{if(!enabled)return;const available=active&&loaded&&total>0,announce=()=>window.dispatchEvent(new CustomEvent('paperead:tablet:tool-availability',{detail:{paperId,tool:'add-supplement-page',available}}))
   const open=(e:Event)=>{const detail=(e as CustomEvent).detail;if(!available||detail?.paperId!==paperId)return;const anchor=Math.max(1,Math.min(total,Math.round(Number(detail.currentPage??detail.page)||1)));setDialog(anchor);setPosition('after');setTemplate('blank');setError('')}
   announce();window.addEventListener('paperead:tablet:query-tools',announce);window.addEventListener('paperead:tablet:add-supplement-page',open)
   return ()=>{window.removeEventListener('paperead:tablet:query-tools',announce);window.removeEventListener('paperead:tablet:add-supplement-page',open);if(available)window.dispatchEvent(new CustomEvent('paperead:tablet:tool-availability',{detail:{paperId,tool:'add-supplement-page',available:false}}))}
 },[enabled,active,loaded,total,paperId])
 const enqueue=(p:SupplementPage)=>{if(deleting.current.has(p.id))return;unsavedDrafts.set(p.id,p);setRows(prev=>orderedSupplementPages(prev.map(x=>x.id===p.id?p:x)))
   void putSupplementPage(p).then(()=>{if(unsavedDrafts.get(p.id)===p){unsavedDrafts.delete(p.id);if(paperKey.current===p.paperId)setErrors(old=>{const n={...old};delete n[p.id];return n})}},()=>{if(unsavedDrafts.get(p.id)===p&&paperKey.current===p.paperId)setErrors(old=>({...old,[p.id]:'此附页修改未保存，仍保留在画面上。'}))})
 }
 const patch=(id:string,change:PagePatch)=>{const current=unsavedDrafts.get(id)??rowRef.current.find(x=>x.id===id);if(current)enqueue({...current,...change})}
 const remove=async(p:SupplementPage)=>{if(deleting.current.has(p.id))return;deleting.current.add(p.id);setRows(prev=>prev.filter(x=>x.id!==p.id));try{await deleteSupplementPage(p.paperId,p.id);unsavedDrafts.delete(p.id);setErrors(old=>{const n={...old};delete n[p.id];return n})}catch{setRows(prev=>orderedSupplementPages([...prev,unsavedDrafts.get(p.id)??p]));setErrors(old=>({...old,[p.id]:'附页删除失败，请重试。'}))}finally{deleting.current.delete(p.id)}}
 const focus=(id:string)=>{const target=Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-supplement-id]')??[]).find(x=>x.dataset.supplementId===id);if(target){onFocus();target.scrollIntoView({block:'start'});return true}return false}
 useLayoutEffect(()=>{if(jump.current&&focus(jump.current))jump.current=null},[rows])
 useEffect(()=>{
   if(!enabled||!active||!loaded)return
   const jumpSupplement=(e:Event)=>{
     const detail=(e as CustomEvent).detail
     if(detail?.paperId!==paperId||typeof detail.supplementId!=='string'||!rowRef.current.some(row=>row.id===detail.supplementId&&row.paperId===paperId))return
     if(!focus(detail.supplementId))jump.current=detail.supplementId
   }
   window.addEventListener('paperead:tablet:jump-supplement-page',jumpSupplement)
   return()=>window.removeEventListener('paperead:tablet:jump-supplement-page',jumpSupplement)
 },[enabled,active,loaded,paperId,scrollRef,onFocus])

 const add=async()=>{if(!dialog||busy)return;setBusy(true);try{const p=makeSupplementPage(paperId,position==='end'?total:dialog,position,template);await putSupplementPage(p);if(paperKey.current!==paperId)return;jump.current=p.id;setRows(prev=>orderedSupplementPages([...prev,p]));setDialog(null)}catch{setError('无法新增本地附页，请重新尝试。')}finally{setBusy(false)}}
 const render=(number:number,where:'before'|'after')=>enabled?rows.filter(p=>p.paperId===paperId&&(p.position===where&&p.anchorPage===number || where==='after'&&number===total&&p.position==='end')).map(p=><SupplementSheet key={p.id} page={p} width={displayWidth} viewportWidth={viewportWidth} tool={tool} error={errors[p.id]} onChange={change=>patch(p.id,change)} onRetry={unsavedDrafts.has(p.id)?()=>{const retry=unsavedDrafts.get(p.id);if(retry)enqueue(retry)}:undefined} onDelete={()=>void remove(p)} onReturn={()=>onReturn(Math.min(total,p.anchorPage))}/>):null
 const overlay=enabled&&active&&dialog!==null?createPortal(<div className="tablet-supplement-dialog" onPointerDown={e=>e.stopPropagation()} onPointerMove={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()} onPointerCancel={e=>e.stopPropagation()} role="dialog" aria-label="添加手写附页"><header><strong>添加手写附页</strong><button aria-label="关闭附页设置" onClick={()=>setDialog(null)}>×</button></header><p>附属于原文，不改变 PDF 或原始页码。</p><div className="tablet-supplement-positions">{Object.entries(SUPPLEMENT_POSITIONS).map(([v,l])=><button key={v} aria-pressed={position===v} onClick={()=>setPosition(v as SupplementPosition)}>{l}</button>)}</div><div className="tablet-supplement-templates">{Object.entries(SUPPLEMENT_TEMPLATES).map(([v,l])=><button key={v} aria-pressed={template===v} onClick={()=>setTemplate(v as SupplementTemplate)}><i data-template={v}/>{l}</button>)}</div><button className="tablet-supplement-add" disabled={busy} onClick={()=>void add()}>{busy?'正在添加…':'添加到文档'}</button>{error&&<p role="alert">{error}</p>}{rows.length>0&&<div className="tablet-supplement-existing"><strong>已有补充页</strong>{rows.map((p,i)=><button key={p.id} onClick={()=>{setDialog(null);if(!focus(p.id))jump.current=p.id}}>补充页 {i+1} · {p.position==='end'?'末尾':`原文${p.anchorPage}页${p.position==='before'?'前':'后'}`} · {SUPPLEMENT_TEMPLATES[p.template]}</button>)}</div>}</div>,document.body):null
 return {render,overlay,error:enabled&&!loaded?error:''}
}
