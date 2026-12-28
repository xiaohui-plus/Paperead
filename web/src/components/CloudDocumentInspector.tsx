import {useEffect,useId,useState} from 'react'
import {CloudDownload,FileText,X} from 'lucide-react'
import './cloud-document-inspector.css'

export type CloudDocumentInspectorProps={
 title:string;subtitle?:string;sourceLabel:string;sourceIcon?:string
 fields:Array<{label:string;value:string|number|undefined|null}>
 status?:string;loading?:boolean;error?:string
 primaryLabel?:string;onPrimary?:()=>void;primaryDisabled?:boolean
 previewLabel?:string;onPreview?:()=>void;previewDisabled?:boolean
 onClose:()=>void
}

export function CloudDocumentInspector({title,subtitle,sourceLabel,sourceIcon,fields,status,loading,error,primaryLabel,onPrimary,primaryDisabled,previewLabel,onPreview,previewDisabled,onClose}:CloudDocumentInspectorProps){
 const heading=useId()
 const [sheet,setSheet]=useState(()=>window.matchMedia('(max-width:819px)').matches)
 useEffect(()=>{const mq=window.matchMedia('(max-width:819px)');const update=()=>setSheet(mq.matches);mq.addEventListener('change',update);return()=>mq.removeEventListener('change',update)},[])
 useEffect(()=>{const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!document.querySelector('.zotero-overlay'))onClose()};window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape)},[onClose])
 const visible=fields.filter(f=>f.value!=null&&String(f.value).trim()!=='')
 return <>
  <div className="cloud-inspector-backdrop" aria-hidden="true" onClick={onClose}/>
  <aside className="cloud-document-inspector" role={sheet?'dialog':'complementary'} aria-modal={sheet||undefined} aria-labelledby={heading}>
   <header className="cloud-inspector-header"><span className="cloud-inspector-source">{sourceIcon&&<img src={sourceIcon} alt=""/>}{sourceLabel}</span><button aria-label="关闭文献详情" onClick={onClose}><X size={19}/></button></header>
   <div className="cloud-inspector-scroll">
    <div className="cloud-inspector-title"><h2 id={heading}>{title}</h2>{subtitle&&<p>{subtitle}</p>}</div>
    {status&&<div className="cloud-inspector-status"><FileText size={15}/><span>{status}</span></div>}
    {visible.length>0&&<dl className="cloud-inspector-fields">{visible.map((field,i)=><div key={field.label+i}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>}
    {loading&&<div className="cloud-inspector-feedback" role="status">正在读取信息…</div>}
    {error&&<div className="cloud-inspector-feedback error" role="alert">{error}</div>}
   </div>
   {(onPreview||onPrimary)&&<footer className="cloud-inspector-actions">
    {onPreview&&<button className="btn ghost" disabled={previewDisabled||loading} onClick={onPreview}><FileText size={16}/>{previewLabel||'预览 PDF'}</button>}
    {onPrimary&&<button className="btn primary" disabled={primaryDisabled||loading} onClick={onPrimary}><CloudDownload size={16}/>{primaryLabel||'保存到文献库'}</button>}
   </footer>}
  </aside>
 </>
}
