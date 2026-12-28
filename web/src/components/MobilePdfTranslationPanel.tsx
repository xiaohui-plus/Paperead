import {type useMobilePdfTranslation} from './useMobilePdfTranslation'
import {translationServer,type PdfWorker} from '../lib/mobilePdfTranslation'
import './mobile-pdf-translation.css'
const stages:Record<string,string>={upload:'接收 PDF',uploading:'接收 PDF',prepare:'准备翻译引擎',cancel:'停止当前任务',done:'译文生成完成',queued:'等待翻译',pages:'全文页数',initializing:'准备翻译引擎',parsing:'解析版面',analyze:'分析 PDF',translate:'翻译段落',translation:'翻译段落',typesetting:'排版译文',render:'生成 PDF',saving:'保存译文'}
export function MobilePdfTranslationPanel({translation,onSettings}:{
  translation:ReturnType<typeof useMobilePdfTranslation>;onSettings:(worker:PdfWorker)=>void
}){
  const {state,worker,chooseWorker}=translation
  const hosted=worker==='official'
  const recipient=translationServer(worker)?.base
  const busy=['checking','uploading','running','downloading','canceling'].includes(state.phase)
  const cancelable=['checking','uploading','running','downloading'].includes(state.phase)
  const total=Number(state.job?.total)||0,current=Math.max(0,Number(state.job?.current)||0)
  const fraction=total>0?Math.min(current,total):0
  const hostedPages=hosted&&state.phase==='running'&&['prepare','pages','parsing','translate','typesetting','saving'].includes(state.job?.stage||'')
  return <div className="mobile-pdf-translation-panel" role="status" aria-live="polite" data-phase={state.phase}>
    <section>
      <span className="mobile-pdf-translation-label">{hosted?'云端 · 原版式 PDF':'电脑协同 · 原版式 PDF'}</span>
      <h3>{busy?'PDF 翻译进行中':state.phase==='unavailable'?'翻译服务暂不可用':state.phase==='canceled'?'任务已取消':state.phase==='error'?'PDF 翻译暂未完成':'保留原版式翻译'}</h3>
      <p>{state.message}</p>
      {state.phase==='running'&&state.job?.stage&&<small>{stages[state.job.stage]||'处理中'}</small>}
      {busy&&(total>0?<progress value={fraction} max={total} aria-label={hostedPages?'已完成页数':'当前翻译阶段进度'}/>:<progress aria-label="服务器正在处理"/>)}
      {total>0&&busy&&<small>{hostedPages?'已完成 '+fraction+' / '+total+' 页':fraction+' / '+total+' · 当前阶段'}</small>}
      {!busy&&!state.canResume&&['prompt','unavailable','error','canceled'].includes(state.phase)&&<div className="mobile-pdf-worker-select" role="group" aria-label="翻译方式">
        <button aria-pressed={hosted} onClick={()=>chooseWorker('official')}>云端翻译</button>
        <button aria-pressed={!hosted} onClick={()=>chooseWorker('paired')}>配对电脑</button>
      </div>}
      {!busy&&!state.canResume&&['prompt','canceled','error'].includes(state.phase)&&<p className="mobile-pdf-translation-privacy">{hosted?'开始后仅将当前 PDF 和你的 API Key 临时发送到 translate.paperead.cn；由你的模型账户承担翻译费用，原文与译文不会长期保存在服务器。':'仅发送此篇 PDF 到当前已配对电脑'+(recipient?'（'+recipient+'）':'')+'，不发送手机模型密钥。'}</p>}
      <div className="mobile-pdf-translation-actions">
        {cancelable&&<button className="btn ghost" onClick={translation.cancel}>取消任务</button>}
        {!busy&&state.canResume&&<><button className="btn primary" onClick={translation.resume}>继续任务</button><button className="btn ghost" onClick={translation.cancel}>取消任务</button></>}
        {!busy&&!state.canResume&&['prompt','canceled','error'].includes(state.phase)&&<button className="btn primary" onClick={translation.start}>{hosted?'开始云端翻译':'开始电脑翻译'}</button>}
        {!busy&&state.phase==='unavailable'&&<button className="btn primary" onClick={translation.check}>重新检查连接</button>}
        {!busy&&['unavailable','error'].includes(state.phase)&&<button className="btn ghost" onClick={()=>onSettings(worker)}>{hosted?'去 AI 模型设置':'去服务器连接设置'}</button>}
      </div>
    </section>
  </div>
}
