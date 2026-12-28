import { useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode } from 'react'
import {createPortal} from 'react-dom'
import type {Folder,PaperRow} from '../lib/library'
import {isLocalFolder} from '../lib/localPdfState'
import {IconClose,IconFolder,IconMore,IconPlus} from './icons'
import {DocumentCover} from './DocumentCover'
import './mobile-library-grid.css'
type Entry={id:string;kind:'paper';paper:PaperRow}|{id:string;kind:'folder';folder:Folder}
type Order={scope:string|null;kind:Entry['kind'];ids:string[]}
type Hover={id:string;kind:'merge'|'folder'|'reorder'|'out'|'blocked';side?:'before'|'after';ready?:boolean}
type Landing={folderId:string;paperIds:string[];pending:boolean}
type Props={toolbar:ReactNode;landing:Landing|null;onDragBegin:()=>void;folders:Folder[];allPapers:PaperRow[];rootPapers:PaperRow[];folderPapers:PaperRow[];activeFolderId:string|null;view:'grid'|'list';canArrange:boolean;canReorder:boolean;folderOrder:string[];renderPaper:(p:PaperRow)=>ReactNode;onOpenFolder:(id:string|null)=>void;onImport:()=>void;onCreate:(name:string)=>Promise<boolean>;onRename:(id:string,name:string)=>Promise<boolean>;onDelete:(f:Folder)=>void;onReorder:(o:Order)=>void;onMove:(p:PaperRow,id:string|null)=>Promise<boolean>;onMerge:(a:PaperRow,b:PaperRow)=>Promise<string|null>;canMove:(p:PaperRow,id:string|null)=>boolean;onBlocked:()=>void}
type Point={x:number;y:number}
type Gesture={source:Entry;scope:string|null;origin:string|null;start:Point;point:Point;last:Point;touch:number|null;node:HTMLElement;rect:DOMRect;active:boolean;ghost?:HTMLElement;press?:number;dwell?:number;spring?:number;raf?:number;hover?:Hover;order?:Order;opened:boolean;inside:boolean}
function ordered<T extends {id:string}>(rows:T[],ids:string[]){const rank=new Map(ids.map((id,i)=>[id,i]));return [...rows].sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity))}
function reorder(ids:string[],id:string,target:string,side:'before'|'after'){const arr=ids.filter(i=>i!==id),at=arr.indexOf(target);arr.splice(at<0?arr.length:at+(side==='after'?1:0),0,id);return arr}
function Mini({papers,incoming}:{papers:PaperRow[];incoming?:string}){return <div className="mobile-folder-mini" aria-hidden="true">{papers.slice(0,4).map(p=><span key={p.id} data-incoming={incoming===p.id}><DocumentCover paper={p} mini/></span>)}{!papers.length&&<IconFolder/>}{papers.length>4&&<em>+{papers.length-4}</em>}</div>}
export function MergeFolderPreview({papers}:{papers:PaperRow[]}){
 return <div className="mobile-merge-preview"><div className="mobile-folder-cover"><Mini papers={papers}/></div><b>松手合并</b><small>2 篇文献</small></div>
}
export function MobileLibraryGrid(props:Props){
 const p=useRef(props);p.current=props
 const root=useRef<HTMLDivElement>(null),panel=useRef<HTMLDivElement>(null),gesture=useRef<Gesture|null>(null),blockClick=useRef(0)
 const [drag,setDrag]=useState<Entry|null>(null),[dragOrigin,setDragOrigin]=useState<string|null>(null),[hover,setHover]=useState<Hover|null>(null),[preview,setPreview]=useState<Order|null>(null),[pending,setPending]=useState(false)
 const [edit,setEdit]=useState<{folder?:Folder;name:string;mode:'create'|'manage'|'rename'}|null>(null),[saving,setSaving]=useState(false)
 const positions=useRef(new Map<string,DOMRect>())
 const anchor=useRef<DOMRect|null>(null),openedPanel=useRef<string|null>(null)
 const [incoming,setIncoming]=useState<{paper:PaperRow;folderId:string}|null>(null)
 const [mergeLanding,setMergeLanding]=useState<{source:PaperRow;target:PaperRow}|null>(null)
 const rememberAnchor=(id:string)=>{
  const node=Array.from(root.current?.querySelectorAll<HTMLElement>('[data-mobile-entry]')??[]).find(n=>n.dataset.mobileEntry===id)
  anchor.current=node?.getBoundingClientRect()??null
 }
 const openFolder=(id:string|null)=>{if(id)rememberAnchor(id);props.onOpenFolder(id)}
 useLayoutEffect(()=>{
  if(!props.activeFolderId){openedPanel.current=null;return}
  const node=panel.current
  if(!node||openedPanel.current===props.activeFolderId)return
  openedPanel.current=props.activeFolderId
  const from=anchor.current;anchor.current=null
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return
  if(!from){node.animate([{opacity:0,transform:'scale(.96) translateY(5px)'},{opacity:1,transform:'none'}],{duration:240,easing:'cubic-bezier(.18,.8,.22,1)'});return}
  const to=node.getBoundingClientRect()
  const dx=from.left+from.width/2-(to.left+to.width/2),dy=from.top+from.height/2-(to.top+to.height/2)
  node.animate([{transform:'translate('+dx+'px,'+dy+'px) scale('+Math.max(.22,Math.min(.75,from.width/to.width))+')',opacity:.6,borderRadius:'16px'},{transform:'none',opacity:1,borderRadius:'26px'}],{duration:310,easing:'cubic-bezier(.18,.8,.22,1)',fill:'both'})
 },[props.activeFolderId])

 const members=useMemo(()=>{const grouped=new Map<string,PaperRow[]>();for(const paper of props.allPapers)if(paper.folder_id){const rows=grouped.get(paper.folder_id)??[];rows.push(paper);grouped.set(paper.folder_id,rows)}return grouped},[props.allPapers])
 const entries=(scope:string|null):Entry[]=>{
  const folders=scope?[]:ordered(props.folders,preview?.kind==='folder'?preview.ids:props.folderOrder)
  let rows=scope?(scope===props.activeFolderId?props.folderPapers:props.allPapers.filter(p=>p.folder_id===scope)):props.rootPapers
  if(scope&&incoming?.folderId===scope&&!rows.some(row=>row.id===incoming.paper.id))rows=[...rows,incoming.paper]
  return [...folders.map(folder=>({id:folder.id,kind:'folder' as const,folder})),...(preview?.kind==='paper'&&preview.scope===scope?ordered(rows,preview.ids):rows).map(paper=>({id:paper.id,kind:'paper' as const,paper}))]
 }
 const entriesRef=useRef(entries);entriesRef.current=entries
 useLayoutEffect(()=>{const next=new Map<string,DOMRect>();for(const c of [root.current,panel.current])c?.querySelectorAll<HTMLElement>('[data-mobile-entry]').forEach(n=>{const key=n.dataset.mobileScope+':'+n.dataset.mobileEntry,old=positions.current.get(key),r=n.getBoundingClientRect();next.set(key,r);if(old&&drag?.id!==n.dataset.mobileEntry&&!matchMedia('(prefers-reduced-motion: reduce)').matches){const x=old.left-r.left,y=old.top-r.top;if(Math.abs(x)+Math.abs(y)>3)n.animate([{transform:'translate('+x+'px,'+y+'px)'},{transform:'none'}],{duration:210,easing:'cubic-bezier(.2,.8,.2,1)'})}});positions.current=next})
 useEffect(()=>{
  const clear=(g:Gesture)=>{clearTimeout(g.press);clearTimeout(g.dwell);clearTimeout(g.spring);g.node.removeEventListener('touchmove',tm);g.node.removeEventListener('touchend',te);g.node.removeEventListener('touchcancel',tc)}
  const hoverTo=(g:Gesture,h?:Hover)=>{
   if(g.hover?.kind===h?.kind&&g.hover?.id===h?.id&&g.hover?.side===h?.side)return
   clearTimeout(g.dwell);clearTimeout(g.spring);g.hover=h;setHover(h??null)
   if(!h)return
   if(h.kind==='reorder')g.dwell=window.setTimeout(()=>{if(gesture.current!==g||g.hover!==h)return;const ids=entriesRef.current(g.scope).filter(e=>e.kind===g.source.kind).map(e=>e.id);if(!ids.includes(g.source.id))return;g.order={scope:g.scope,kind:g.source.kind,ids:reorder(ids,g.source.id,h.id,h.side!)};setPreview(g.order)},150)
   if(h.kind==='merge'||h.kind==='folder')g.dwell=window.setTimeout(()=>{if(gesture.current===g&&g.hover===h){h.ready=true;setHover({...h})}},420)
   if(h.kind==='folder')g.spring=window.setTimeout(()=>{if(gesture.current!==g||g.hover!==h)return;rememberAnchor(h.id);if(g.source.kind==='paper')setIncoming({paper:g.source.paper,folderId:h.id});g.scope=h.id;g.opened=true;g.inside=false;g.hover=undefined;g.order=undefined;setHover(null);setPreview(null);p.current.onOpenFolder(h.id)},800)
   if(h.kind==='out')g.spring=window.setTimeout(()=>{if(gesture.current!==g||g.hover!==h)return;setIncoming(null);g.scope=null;g.opened=false;g.hover=undefined;g.order=undefined;setHover(null);setPreview(null);p.current.onOpenFolder(null)},240)
  }
  const hit=(g:Gesture)=>{
   const {x,y}=g.point,el=document.elementFromPoint(x,y),inside=!!panel.current?.contains(el)
   if(g.scope){if(inside)g.inside=true;if(!inside&&(!g.opened||g.inside)){hoverTo(g,{id:'out',kind:'out'});return}if(!inside)return}
   const n=el?.closest<HTMLElement>('[data-mobile-entry]'),scope=n?.dataset.mobileScope||null
   const target=n&&scope===g.scope?entriesRef.current(scope).find(e=>e.id===n.dataset.mobileEntry):undefined
   if(!target||!n||target.id===g.source.id){hoverTo(g);return}
   const r=n.getBoundingClientRect(),ratio=p.current.view==='list'?(y-r.top)/r.height:(x-r.left)/r.width
   if(g.source.kind==='paper'&&!g.scope&&ratio>.23&&ratio<.77){
    if(target.kind==='folder'){hoverTo(g,{id:target.id,kind:p.current.canMove(g.source.paper,target.id)?'folder':'blocked'});return}
    const ok=p.current.canMove(g.source.paper,null)&&p.current.canMove(target.paper,null)
    hoverTo(g,{id:target.id,kind:ok?'merge':'blocked'});return
   }
   if(p.current.canReorder&&target.kind===g.source.kind)hoverTo(g,{id:target.id,kind:'reorder',side:ratio<.5?'before':'after'})
   else hoverTo(g)
  }
  const frame=(g:Gesture)=>{
   if(gesture.current!==g||!g.active)return
   if(g.ghost)g.ghost.style.transform='translate3d('+(g.point.x-(g.start.x-g.rect.left))+'px,'+(g.point.y-(g.start.y-g.rect.top))+'px,0) scale(.94)'
   const scroll=g.scope?panel.current?.querySelector<HTMLElement>('.mobile-folder-preview-scroll'):root.current?.closest<HTMLElement>('.library-main')
   if(scroll){const r=scroll.getBoundingClientRect(),y=g.point.y,dy=y>=r.top&&y<r.top+45?-Math.ceil((r.top+45-y)/5):y<=r.bottom&&y>r.bottom-45?Math.ceil((y-r.bottom+45)/5):0;if(dy){const old=scroll.scrollTop;scroll.scrollTop+=dy;if(old!==scroll.scrollTop)hit(g)}}
   g.raf=requestAnimationFrame(()=>frame(g))
  }
  const activate=(g:Gesture)=>{if(gesture.current!==g||g.active)return;g.active=true;p.current.onDragBegin();clearTimeout(g.press);const clone=g.node.cloneNode(true) as HTMLElement;clone.className='mobile-library-drag-ghost workspace-glass';clone.removeAttribute('data-mobile-entry');clone.removeAttribute('data-mobile-scope');clone.setAttribute('aria-hidden','true');clone.inert=true;clone.style.width=g.rect.width+'px';clone.style.height=g.rect.height+'px';document.body.appendChild(clone);g.ghost=clone;document.documentElement.classList.add('mobile-library-dragging');navigator.vibrate?.(12);setDragOrigin(g.origin);setDrag(g.source);frame(g)}
  const begin=(target:EventTarget|null,point:Point,touch:number|null)=>{
   if(gesture.current||!p.current.canArrange||pending||edit)return
   const el=target instanceof Element?target:null;if(!el||el.closest('button,input,select,textarea,[role=menu]'))return
   const n=el.closest<HTMLElement>('[data-mobile-entry]');if(!n||(!root.current?.contains(n)&&!panel.current?.contains(n)))return
   const scope=n.dataset.mobileScope||null,source=entriesRef.current(scope).find(e=>e.id===n.dataset.mobileEntry)
   if(!source||scope!==p.current.activeFolderId)return
   const g:Gesture={source,scope,origin:scope,start:point,point,last:point,touch,node:n,rect:n.getBoundingClientRect(),active:false,opened:false,inside:!!scope};gesture.current=g;if(touch!==null){n.addEventListener('touchmove',tm,{passive:false});n.addEventListener('touchend',te,{passive:false});n.addEventListener('touchcancel',tc)}g.press=window.setTimeout(()=>activate(g),330)
  }
  const move=(point:Point,event:Event)=>{const g=gesture.current;if(!g)return;if(!g.active){if(Math.hypot(point.x-g.start.x,point.y-g.start.y)>10){if(g.touch!==null){clear(g);gesture.current=null;return}activate(g)}else return}if(event.cancelable)event.preventDefault();g.point=point;if(Math.hypot(point.x-g.last.x,point.y-g.last.y)>5){g.last=point;hit(g)}}
  const finish=(cancel:boolean,event?:Event)=>{
   const g=gesture.current;if(!g)return;gesture.current=null;clear(g);if(!g.active)return
   if(event?.cancelable)event.preventDefault();cancelAnimationFrame(g.raf??0);if(g.ghost){
    const ghost=g.ghost
    const hitTarget=g.hover?.ready&&['merge','folder'].includes(g.hover.kind)?Array.from(root.current?.querySelectorAll<HTMLElement>('[data-mobile-entry]')??[]).find(n=>n.dataset.mobileEntry===g.hover?.id):undefined
    const destination=hitTarget??(g.opened?panel.current?.querySelector<HTMLElement>('[data-folder-landing=preview]'):undefined)
    const to=destination?.getBoundingClientRect()
    if(!cancel&&to&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      const transform=getComputedStyle(ghost).transform
      ghost.animate([{transform,opacity:.45},{transform:'translate3d('+(to.left+to.width/2-g.rect.width/2)+'px,'+(to.top+to.height/2-g.rect.height/2)+'px,0) scale(.32)',opacity:0}],{duration:170,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'})
      window.setTimeout(()=>ghost.remove(),180)
    }else ghost.remove()
   }
   document.documentElement.classList.remove('mobile-library-dragging');blockClick.current=Date.now()+420;setDrag(null);setDragOrigin(null);setHover(null);setPreview(null)
   const c=p.current,h=g.hover,s=g.source
   if(cancel){setIncoming(null);c.onOpenFolder(g.origin);return}
   if(h?.kind==='blocked'){setIncoming(null);c.onBlocked();c.onOpenFolder(g.origin);return}
   const target=h?.id?entriesRef.current(g.scope).find(e=>e.id===h.id):undefined
   if(s.kind==='paper'&&h?.kind==='merge'&&target?.kind==='paper'){
    if(!h.ready){c.onOpenFolder(g.origin);return}
    rememberAnchor(target.id);setMergeLanding({source:s.paper,target:target.paper})
    setPending(true);void c.onMerge(s.paper,target.paper).then(id=>c.onOpenFolder(id??g.origin)).finally(()=>{setMergeLanding(null);setPending(false)});return
   }
   if(h?.kind==='folder'&&!h.ready){setIncoming(null);c.onOpenFolder(g.origin);return}
   let dest=g.scope;if(h?.kind==='out')dest=null;if(h?.kind==='folder'&&target?.kind==='folder')dest=target.id
   let order=g.order?.scope===dest?g.order:undefined
   if(h?.kind==='reorder'&&target?.kind===s.kind){const ids=entriesRef.current(dest).filter(e=>e.kind===s.kind).map(e=>e.id);order={scope:dest,kind:s.kind,ids:reorder(ids,s.id,target.id,h.side!)}}
   if(s.kind==='folder'||(s.paper.folder_id??null)===dest){setIncoming(null);if(order)c.onReorder(order);return}
   if(!c.canMove(s.paper,dest)){setIncoming(null);c.onBlocked();c.onOpenFolder(g.origin);return}
   // Open a single destination preview with an explicitly provisional card;
   // it becomes a normal card only after the metadata move succeeds.
   if(dest){if(!g.opened)rememberAnchor(dest);setIncoming({paper:s.paper,folderId:dest})}
   setPending(true);c.onOpenFolder(dest);void c.onMove(s.paper,dest).then(ok=>{if(ok&&order)c.onReorder(order);if(!ok)c.onOpenFolder(g.origin)}).finally(()=>{setIncoming(null);setPending(false)})
  }
  const ts=(e:TouchEvent)=>{if(e.touches.length!==1){finish(true);return}const t=e.changedTouches[0];begin(e.target,{x:t.clientX,y:t.clientY},t.identifier)}
  const seenMoves=new WeakSet<Event>();const tm=(e:TouchEvent)=>{if(seenMoves.has(e))return;seenMoves.add(e);const g=gesture.current;if(!g||g.touch===null)return;const t=Array.from(e.touches).find(t=>t.identifier===g.touch);if(t)move({x:t.clientX,y:t.clientY},e)}
  const te=(e:TouchEvent)=>{const g=gesture.current;if(g&&g.touch!==null&&Array.from(e.changedTouches).some(t=>t.identifier===g.touch))finish(false,e)}
  const tc=()=>finish(true),pd=(e:PointerEvent)=>{if(e.pointerType!=='touch'&&e.button===0)begin(e.target,{x:e.clientX,y:e.clientY},null)},pm=(e:PointerEvent)=>{if(e.pointerType!=='touch'&&gesture.current?.touch===null)move({x:e.clientX,y:e.clientY},e)},pu=(e:PointerEvent)=>{if(e.pointerType!=='touch'&&gesture.current?.touch===null)finish(false,e)},pc=(e:PointerEvent)=>{if(e.pointerType!=='touch')finish(true)}
  const ctx=(e:MouseEvent)=>{if((e.target as Element)?.closest?.('[data-mobile-entry]'))e.preventDefault()},click=(e:MouseEvent)=>{if(Date.now()<blockClick.current&&(e.target as Element)?.closest?.('[data-mobile-entry]')){e.preventDefault();e.stopImmediatePropagation()}},key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&gesture.current){e.preventDefault();finish(true)}}
  document.addEventListener('touchstart',ts,{capture:true,passive:true});document.addEventListener('touchmove',tm,{capture:true,passive:false});document.addEventListener('touchend',te,{capture:true,passive:false});document.addEventListener('touchcancel',tc,true)
  document.addEventListener('pointerdown',pd,true);document.addEventListener('pointermove',pm,true);document.addEventListener('pointerup',pu,true);document.addEventListener('pointercancel',pc,true);document.addEventListener('contextmenu',ctx,true);document.addEventListener('click',click,true);document.addEventListener('keydown',key,true);window.addEventListener('blur',tc)
  return()=>{const g=gesture.current;if(g){clear(g);cancelAnimationFrame(g.raf??0);g.ghost?.remove();gesture.current=null}document.documentElement.classList.remove('mobile-library-dragging');document.removeEventListener('touchstart',ts,true);document.removeEventListener('touchmove',tm,true);document.removeEventListener('touchend',te,true);document.removeEventListener('touchcancel',tc,true);document.removeEventListener('pointerdown',pd,true);document.removeEventListener('pointermove',pm,true);document.removeEventListener('pointerup',pu,true);document.removeEventListener('pointercancel',pc,true);document.removeEventListener('contextmenu',ctx,true);document.removeEventListener('click',click,true);document.removeEventListener('keydown',key,true);window.removeEventListener('blur',tc)}
 },[pending,edit])
 const folder=props.folders.find(f=>f.id===props.activeFolderId)
 const retained=dragOrigin&&dragOrigin!==props.activeFolderId?props.folders.find(f=>f.id===dragOrigin):undefined
 const panels=[retained,folder].filter((f):f is Folder=>!!f)
 const grid=(scope:string|null)=><div className={'paper-grid mobile-home-grid'+(props.view==='list'?' is-list':'')}>{entries(scope).map(e=><div key={e.id} className="mobile-library-cell" data-mobile-entry={e.id} data-mobile-scope={scope??''} data-drag-source={drag?.id===e.id&&incoming?.folderId!==scope} data-merge-landing={mergeLanding?.target.id===e.id} data-folder-landing={scope&&props.landing?.folderId===scope&&props.landing.paperIds.includes(e.id)?(props.landing.pending?'pending':'done'):scope&&incoming?.folderId===scope&&incoming.paper.id===e.id?'preview':undefined} data-hover={hover?.id===e.id?hover.kind:undefined} data-armed={hover?.id===e.id&&hover.ready} data-side={hover?.id===e.id?hover.side:undefined}>
 {e.kind==='paper'?props.renderPaper(e.paper):<article className={'mobile-folder-tile'+(props.view==='list'?' is-list':'')} role="button" tabIndex={0} aria-label={'打开文件夹 '+e.folder.name} onClick={()=>openFolder(e.id)} onKeyDown={ev=>{if(ev.target===ev.currentTarget&&['Enter',' '].includes(ev.key)){ev.preventDefault();openFolder(e.id)}}}><div className="mobile-folder-cover"><Mini papers={hover?.id===e.id&&hover.kind==='folder'&&hover.ready&&drag?.kind==='paper'?[...(members.get(e.id)??[]).slice(0,3),drag.paper]:members.get(e.id)??[]} incoming={hover?.id===e.id&&hover.kind==='folder'&&hover.ready&&drag?.kind==='paper'?drag.id:undefined}/></div><div className="mobile-folder-info"><h3>{e.folder.name}</h3><p>{hover?.id===e.id&&hover.kind==='folder'&&hover.ready?<span className="mobile-drop-label integrated">松手移入</span>:e.folder.paper_count+' 篇'}</p></div><div className="mobile-folder-actions"><button className="mobile-folder-more" aria-label={'管理文件夹 '+e.folder.name} onClick={ev=>{ev.stopPropagation();setEdit({folder:e.folder,name:e.folder.name,mode:'manage'})}}><IconMore/></button></div></article>}
 {e.kind==='paper'&&((hover?.id===e.id&&hover.kind==='merge'&&hover.ready&&drag?.kind==='paper')||mergeLanding?.target.id===e.id)&&<MergeFolderPreview papers={[e.paper,mergeLanding?.source??(drag as Extract<Entry,{kind:'paper'}>).paper]}/>}
 {scope&&e.kind==='paper'&&((props.landing?.folderId===scope&&props.landing.paperIds.includes(e.id))||(incoming?.folderId===scope&&incoming.paper.id===e.id))&&<span className="folder-card-status" role="status">{props.landing?.folderId===scope&&props.landing.paperIds.includes(e.id)?(props.landing.pending?'正在移入…':'✓ 已移入'):'松手移入'}</span>}
 {hover?.id===e.id&&hover.kind==='blocked'&&<span className="mobile-drop-label blocked">不可移入</span>}
 </div>)}</div>
 const homeEmpty=!props.allPapers.length&&!props.folders.length
 return <>{!homeEmpty&&<div className="mobile-library-grid-heading">{props.toolbar}<button className="mobile-new-folder" aria-label="新建文件夹" title="新建文件夹" onClick={()=>setEdit({name:'',mode:'create'})}><IconFolder/><IconPlus/><span>新建文件夹</span></button></div>}
 <div ref={root} inert={Boolean(folder)}>{grid(null)}{homeEmpty?<section className="mobile-library-start" aria-label="空文献库"><div className="mobile-library-start-icon"><IconFolder/></div><h2>开始你的文献库</h2><p>导入文献，随时离线阅读。</p><button className="mobile-library-start-import" onClick={props.onImport}><IconPlus/> 导入文献</button><button className="mobile-library-start-folder" aria-label="新建文件夹" onClick={()=>setEdit({name:'',mode:'create'})}>新建文件夹</button></section>:!props.rootPapers.length&&!props.folders.length&&<div className="mobile-grid-empty"><IconFolder/><b>没有匹配的文献</b></div>}</div>
 {panels.map(folder=>createPortal(<div className="mobile-folder-preview-overlay" data-held={folder.id!==props.activeFolderId} aria-hidden={folder.id!==props.activeFolderId||undefined} data-drag-out={hover?.kind==='out'}><button className="mobile-folder-preview-backdrop" aria-label="关闭文件夹预览" onClick={()=>props.onOpenFolder(null)}/><div className="mobile-folder-preview-panel workspace-glass" ref={folder.id===props.activeFolderId?panel:undefined} role="dialog" aria-modal="true" aria-label={'文件夹 '+folder.name}><div className="mobile-folder-preview-header"><div><span>{props.landing?.folderId===folder.id?(props.landing.pending?'正在移入…':'✓ 已移入 '+props.landing.paperIds.length+' 篇'):incoming?.folderId===folder.id?'预览 · 松手移入':'文件夹'} · {folder.paper_count} 篇</span><h2>{folder.name}</h2></div><button aria-label="管理当前文件夹" onClick={()=>setEdit({folder,name:folder.name,mode:'manage'})}><IconMore/></button><button aria-label="返回未归档文献" onClick={()=>props.onOpenFolder(null)}><IconClose/></button></div><div className="mobile-folder-preview-scroll">{grid(folder.id)}{!props.folderPapers.length&&incoming?.folderId!==folder.id&&<div className="mobile-grid-empty"><IconFolder/><b>文件夹还没有文献</b></div>}</div>{(isLocalFolder(folder.id)||drag)&&<div className="mobile-folder-preview-footer">{drag&&<span>拖出移除</span>}{isLocalFolder(folder.id)&&<button onClick={props.onImport}><IconPlus/> 导入</button>}</div>}</div></div>,document.body,folder.id))}
 {edit&&createPortal(<div className="mobile-library-edit-overlay"><button className="mobile-folder-preview-backdrop" aria-label="关闭文件夹操作" onClick={()=>{if(!saving)setEdit(null)}}/><section className="mobile-library-edit" role="dialog" aria-modal="true" aria-label="文件夹操作"><h2>{edit.mode==='manage'?edit.folder?.name:edit.mode==='rename'?'重命名文件夹':'新建文件夹'}</h2>{edit.mode==='manage'?<><button onClick={()=>setEdit({...edit,mode:'rename'})}>重命名</button><button className="is-danger" onClick={()=>{if(edit.folder)props.onDelete(edit.folder);setEdit(null)}}>删除文件夹（保留论文）</button><button onClick={()=>setEdit(null)}>取消</button></>:<form onSubmit={async ev=>{ev.preventDefault();if(!edit.name.trim()||saving)return;setSaving(true);try{const ok=edit.folder?await props.onRename(edit.folder.id,edit.name.trim()):await props.onCreate(edit.name.trim());if(ok)setEdit(null)}finally{setSaving(false)}}}><input autoFocus aria-label="文件夹名称" value={edit.name} onChange={ev=>setEdit({...edit,name:ev.target.value})} maxLength={60}/><div><button type="button" disabled={saving} onClick={()=>setEdit(null)}>取消</button><button disabled={!edit.name.trim()||saving} type="submit">{edit.mode==='rename'?'保存':'创建'}</button></div></form>}</section></div>,document.body)}
 </>
}
