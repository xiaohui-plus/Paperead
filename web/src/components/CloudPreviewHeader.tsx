import { Check, CloudDownload, X } from 'lucide-react'
import './cloud-dense-library.css'

type Props={
 tab:'preview'|'info'; onTab:(tab:'preview'|'info')=>void; onClose:()=>void
 onSave:()=>void; saveDisabled?:boolean; saving?:boolean; saved?:boolean
 previewDisabled?:boolean; tabsClass?:string; title:string;closeLabel?:string
}
/** Shared low-height toolbar for the two cloud-library side previews. */
export function CloudPreviewHeader({tab,onTab,onClose,onSave,saveDisabled,saving,saved,previewDisabled,tabsClass,title,closeLabel="关闭文献预览"}:Props){
 return <header className="cloud-compact-preview-header" title={title}>
  <div className={'cloud-compact-preview-tabs '+(tabsClass||'')} role="tablist" aria-label="文献预览与信息">
   <button type="button" role="tab" aria-selected={tab==='preview'} disabled={previewDisabled} onClick={()=>onTab('preview')}>预览</button>
   <button type="button" role="tab" aria-selected={tab==='info'} onClick={()=>onTab('info')}>信息</button>
  </div>
  <div className="cloud-compact-preview-actions">
   <button type="button" className="cloud-compact-save" disabled={saveDisabled||saving} aria-label={saved?'打开本机':'保存到文献库'} title={saved?'打开本机':'保存到文献库'} onClick={onSave}>{saved?<Check size={15}/>:<CloudDownload size={15}/>}<span>{saved?'打开本机':saving?'保存中…':'保存'}</span></button>
   <button type="button" className="cloud-compact-close" aria-label={closeLabel} title={closeLabel} onClick={onClose}><X size={16}/></button>
  </div>
 </header>
}
