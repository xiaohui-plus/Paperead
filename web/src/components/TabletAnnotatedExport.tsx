import { useEffect,useRef,useState } from 'react'
import { createPortal } from 'react-dom'
import { isAndroidApp } from '../lib/update'
import { readOfflineOriginalPdf } from '../lib/offlineStore'
import { readLocalPdfState } from '../lib/localPdfState'
import { exportToAndroid, type ExportMode } from '../lib/androidAnnotatedExport'
import type { ExportSupplement } from '../lib/annotatedPdfExport'
import './tablet-annotated-export.css'

const EVENT='paperead:tablet:export-annotated-pdf'
const QUERY='paperead:tablet:query-tools'
const AVAILABILITY='paperead:tablet:tool-availability'
const supplements=import.meta.glob<{listSupplementPages:(paperId:string)=>Promise<ExportSupplement[]>}>('../lib/tabletSupplementPages.ts')
async function readSupplements(paperId:string):Promise<ExportSupplement[]>{
  const loader=supplements['../lib/tabletSupplementPages.ts']
  return loader?(await loader()).listSupplementPages(paperId):[]
}

export function TabletAnnotatedExport({paperId,active}:{paperId:string;active:boolean}){
  const [open,setOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const [status,setStatus]=useState('')
  const [complete,setComplete]=useState(false)
  const [warning,setWarning]=useState('')
  const [available,setAvailable]=useState(false)
  const claim=useRef(false)
  useEffect(()=>{
    let alive=true
    if(!active||!isAndroidApp()) {setAvailable(false);return}
    void readOfflineOriginalPdf(paperId).then(row=>{if(alive)setAvailable(Boolean(row?.pdf&&row.pdf.size<=200*1024*1024))}).catch(()=>{if(alive)setAvailable(false)})
    return()=>{alive=false;setAvailable(false)}
  },[active,paperId])
  useEffect(()=>{
    if(!active||!available)return
    const publish=(ok:boolean)=>window.dispatchEvent(new CustomEvent(AVAILABILITY,{detail:{paperId,tool:'export-annotated-pdf',available:ok}}))
    const query=(event:Event)=>{const id=(event as CustomEvent<{paperId?:string}>).detail?.paperId;if(!id||id===paperId)publish(true)}
    const request=(event:Event)=>{
      if((event as CustomEvent<{paperId?:string}>).detail?.paperId!==paperId||claim.current)return
      setStatus('');setComplete(false);setWarning('');setOpen(true)
    }
    publish(true);window.addEventListener(QUERY,query);window.addEventListener(EVENT,request)
    return()=>{publish(false);window.removeEventListener(QUERY,query);window.removeEventListener(EVENT,request)}
  },[active,available,paperId])
  async function run(mode:ExportMode){
    if(claim.current)return
    claim.current=true;setBusy(true);setStatus('正在生成 PDF 副本…');setComplete(false);setWarning('')
    try {
      const source=await readOfflineOriginalPdf(paperId)
      if(!source)throw new Error('请先下载原文 PDF')
      const [state,pages,module]=await Promise.all([readLocalPdfState(paperId),readSupplements(paperId),import('../lib/annotatedPdfExport')])
      const result=await module.exportAnnotatedPdf(source.pdf,state.annotations,pages,(done,total)=>setStatus('正在加入附页 '+done+'/'+total))
      if(result.skippedMarks)setWarning('另有 '+result.skippedMarks+' 项译文或无法定位到原页的标注未导出，仍保留在应用内。')
      setStatus('正在准备系统文件操作…')
      let last=0
      const finalStatus=await exportToAndroid(result.bytes,source.title,mode,loaded=>{
        if(loaded===result.bytes.length)setStatus(mode==='save'?'请选择保存位置…':'正在打开系统分享…')
        else if(loaded-last>=1024*1024){last=loaded;setStatus('正在准备副本 '+Math.floor(loaded*100/result.bytes.length)+'%')}
      })
      if(finalStatus==='cancelled'){setStatus('已取消保存，原文未修改。');return}
      setStatus(finalStatus==='saved'?'已保存 '+result.pageCount+' 页 PDF 副本（含 '+result.supplementCount+' 张附页）':'已打开系统分享菜单，请选择接收应用。')
      setComplete(true)
    }catch(error){setStatus(error instanceof Error?error.message:'无法生成或保存 PDF 副本，请重试')}
    finally{claim.current=false;setBusy(false)}
  }
  if(!active||!open)return null
  return createPortal(
    <div className="tablet-annotated-export-mask">
      <section className="tablet-annotated-export" role="dialog" aria-modal="true" aria-labelledby={'tablet-export-title-'+paperId}>
        <header><h2 id={'tablet-export-title-'+paperId}>导出带标记 PDF</h2>{!busy&&<button type="button" aria-label="关闭" onClick={()=>setOpen(false)}>×</button>}</header>
        <p>原文笔迹、原页批注及手写附页。生成新副本，保留原文可搜索文字，不修改原件。</p>
        <p className="tablet-export-tip">译文与重排标注不混入原文；文字批注以 PDF 阅读器的批注形式保存。</p>
        {status&&<p role="status">{status}</p>}
        {warning&&<p className="tablet-export-tip" role="status">{warning}</p>}
        <footer>
          {complete?<button type="button" className="primary" onClick={()=>setOpen(false)}>完成</button>:<>
            <button type="button" disabled={busy} onClick={()=>setOpen(false)}>取消</button>
            <button type="button" disabled={busy} onClick={()=>void run('share')}>分享副本</button>
            <button type="button" className="primary" disabled={busy} onClick={()=>void run('save')}>保存到文件</button>
          </>}
        </footer>
      </section>
    </div>,document.body)
}
