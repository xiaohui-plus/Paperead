import { useEffect, useRef, useState } from 'react'
import type { PaperRow } from '../lib/library'
import { isLocalLibraryDocument, isLocalMarkdown } from '../lib/localPdfState'
import { mediaUrl } from '../lib/mobile'
import { ensureLocalDocumentCover } from '../lib/offlineStore'

/** Shared by document cards and folder miniatures. Old local documents are
 * upgraded when their visible cover is requested, not on every library load. */
export function DocumentCover({paper,large=false,mini=false}:{paper:PaperRow;large?:boolean;mini?:boolean}){
  const node=useRef<HTMLElement|null>(null)
  const [generated,setGenerated]=useState<{id:string;url:string}|null>(null)
  const [failed,setFailed]=useState<string|null>(null)
  const [lowOnly,setLowOnly]=useState(false)
  const url=generated?.id===paper.id?generated.url:paper.thumb_url
  useEffect(()=>{
    if(!isLocalLibraryDocument(paper.id)||(paper.local_cover_revision===1&&paper.thumb_url))return
    const element=node.current
    if(!element)return
    let dead=false
    const load=()=>{void ensureLocalDocumentCover(paper.id).then(value=>{
      if(!dead&&value)setGenerated({id:paper.id,url:value})
    })}
    if(typeof IntersectionObserver==='undefined'){load();return ()=>{dead=true}}
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();load()}
    },{rootMargin:'100px'})
    observer.observe(element)
    return ()=>{dead=true;observer.disconnect()}
  },[paper.id,paper.local_cover_revision,paper.thumb_url])
  if(url&&failed!==url){
    const sharp=large&&!lowOnly&&!isLocalLibraryDocument(paper.id)&&paper.thumb_url?.includes('/api/papers/')
      ? mediaUrl('/api/papers/'+encodeURIComponent(paper.id)+'/page/1.png?width=720') : undefined
    return <img ref={el=>{node.current=el}} className="document-cover-image" src={url} srcSet={sharp?url+' 1x, '+sharp+' 2x':undefined}
      alt="" loading="lazy" decoding="async" draggable={false}
      onError={()=>{if(sharp)setLowOnly(true);else setFailed(url)}}/>
  }
  const label=isLocalMarkdown(paper.id)?'MD':'PDF'
  return mini?<small ref={el=>{node.current=el}}>{label}</small>:<div ref={el=>{node.current=el}} className="cover-fallback">{label}</div>
}
