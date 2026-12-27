import {useCallback,useEffect,useRef,useState} from 'react'
import {hasOffline} from '../lib/offlineStore'
import {cancelPdfTranslationJob,defaultPdfWorker,hostedModelConfig,downloadPdfTranslation,deleteLocalTranslatedPdfs,newPdfJob,PdfServerError,probePdfTranslation,readLocalTranslatedPdf,readPdfJob,readPdfTranslationJob,rememberPdfJob,saveLocalTranslatedPdf,translationServer,uploadPdfTranslation,type PdfCapability,type PdfJob,type PdfJobHandle,type PdfWorker} from '../lib/mobilePdfTranslation'

type Phase='checking'|'prompt'|'unavailable'|'uploading'|'running'|'downloading'|'ready'|'error'|'canceled'|'canceling'
type State={phase:Phase;message:string;capability?:PdfCapability;job?:PdfJob;canResume?:boolean}
const initial:State={phase:'checking',message:'正在检查本机译文…'}
const wait=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  const timer=window.setTimeout(()=>{signal.removeEventListener('abort',abort);resolve()},ms)
  const abort=()=>{window.clearTimeout(timer);reject(signal.reason)}
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true})
})
const message=(e:unknown)=>e instanceof PdfServerError?e.message:'服务器连接中断或译文保存失败。请检查连接后继续任务。'
function reason(value?:string,worker:PdfWorker='paired'){
  if(worker==='official')return value==='insufficient_resources'?'云端当前资源不足，请稍后再试。':value==='unsupported_language'?'云端暂不支持此译文语言。':'云端翻译暂不可用，可稍后重试或选择配对电脑。'
  const map:Record<string,string>={
    engine_missing:'电脑未准备好 PDF 翻译引擎，请在电脑端检查依赖。',
    model_missing:'电脑没有配置翻译模型，请在电脑端设置模型与密钥。',
    not_configured:'电脑未配置翻译模型或翻译服务。',
    unavailable:'电脑端暂不可用。',
    insufficient_resources:'电脑当前可用资源不足，暂时不能安全启动 PDF 版面翻译。',
    unsupported_language:'电脑端暂不支持当前译文语言。',
  }
  return value?map[value]||'电脑端暂未准备好保留版式的翻译服务。':'电脑端暂未准备好保留版式的翻译服务。'
}
export function useMobilePdfTranslation({enabled,paperId,lang,pdfUrl,pages,entered}:{
  enabled:boolean;paperId:string;lang:string;pdfUrl:string|null;pages:number;entered:boolean
}){
  const [state,setState]=useState<State>(initial)
  const [worker,setWorker]=useState<PdfWorker>(defaultPdfWorker)
  const workerName=worker==='official'?'云端':'配对电脑'
  const [artifact,setArtifact]=useState<{key:string;url:string}|null>(null)
  const scope=JSON.stringify([paperId,lang])
  const scopeRef=useRef(scope);scopeRef.current=scope
  const abortRef=useRef<AbortController|null>(null)
  const handleRef=useRef<PdfJobHandle|null>(null)
  const busy=useRef(false)
  const alive=useRef(true)
  const artifactRef=useRef('')
  const generation=useRef(0)
  const setUrl=(blob:Blob)=>{
    if(artifactRef.current)URL.revokeObjectURL(artifactRef.current)
    const url=URL.createObjectURL(blob);artifactRef.current=url;setArtifact({key:scope,url})
  }
  useEffect(()=>{
    alive.current=true
    return()=>{alive.current=false;abortRef.current?.abort();if(artifactRef.current)URL.revokeObjectURL(artifactRef.current);artifactRef.current=''}
  },[])
  useEffect(()=>{
    const epoch=++generation.current;abortRef.current?.abort();busy.current=false
    handleRef.current=enabled?readPdfJob(paperId,lang):null
    setWorker(handleRef.current?(handleRef.current.worker??'paired'):defaultPdfWorker())
    if(artifactRef.current){URL.revokeObjectURL(artifactRef.current);artifactRef.current=''}
    setArtifact(null);setState(initial)
    if(!enabled)return
    void readLocalTranslatedPdf(paperId,lang).then(cached=>{
      if(!alive.current||generation.current!==epoch)return
      if(cached&&(!pages||cached.pages===pages)){
        setUrl(cached.pdf);setState({phase:'ready',message:'译文 PDF 已保存在本机，可离线阅读。'})
      }else setState({phase:'prompt',message:'选择云端或配对电脑，生成保留原版式的译文。',canResume:!!handleRef.current})
    }).catch(()=>{
      if(alive.current&&generation.current===epoch)setState({phase:'prompt',message:'本机译文缓存暂不可用，可以重新开始翻译。',canResume:!!handleRef.current})
    })
    return()=>{generation.current++;abortRef.current?.abort();busy.current=false}
    // Page count is known once entering the ready reader; ID and target language identify a stored source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,scope])

  useEffect(()=>{
    const deleted=(event:Event)=>{
      if((event as CustomEvent<string>).detail!==paperId)return
      generation.current++;abortRef.current?.abort();busy.current=false
      handleRef.current=null
      if(artifactRef.current)URL.revokeObjectURL(artifactRef.current)
      artifactRef.current='';setArtifact(null)
      setState({phase:'canceled',message:'本机原文已移除。'})
    }
    window.addEventListener('paperead:local-pdf-deleted',deleted)
    return()=>window.removeEventListener('paperead:local-pdf-deleted',deleted)
  },[paperId])
  const start=useCallback(async(resume=false)=>{
    if(!enabled||!pdfUrl||!pages||busy.current||artifactRef.current)return
    busy.current=true
    const epoch=generation.current,controller=new AbortController();abortRef.current=controller
    const signal=controller.signal
    const current=()=>alive.current&&generation.current===epoch&&scopeRef.current===scope&&!signal.aborted
    let handle=handleRef.current
    const update=(s:State)=>{if(current())setState(s)}
    const clear=()=>{rememberPdfJob(paperId,lang,null);if(current())handleRef.current=null}
    try{
      const server=translationServer(handle?(handle.worker??'paired'):worker)
      if(!server)throw new PdfServerError('请先在设置 → 同步与连接 → 服务器连接中配对带口令的电脑；公网连接必须使用 HTTPS。',0)
      let job:PdfJob|undefined
      if(handle){
        if(handle.base!==server.base)throw new PdfServerError('原任务属于此前连接的服务器，请恢复该服务器连接后继续或取消。',0)
        update({phase:'checking',message:'正在恢复已提交的任务…'})
        try{job=await readPdfTranslationJob(handle,AbortSignal.any([signal,AbortSignal.timeout(15000)]))}
        catch(e){
          if(!(e instanceof PdfServerError)||e.status!==404)throw e
          // A definitive 404 can mean the first upload never arrived or it expired.
          // Never start a second upload from an automatic resume.
          if(resume){clear();update({phase:'prompt',message:'上次任务已不存在。可手动开始新任务。'});return}
          clear();handle=null
        }
      }
      if(!job){
        if(resume){update({phase:'prompt',message:'点击开始后才会提交当前 PDF。'});return}
        update({phase:'checking',message:'正在检查'+workerName+'翻译服务…'})
        const cap=await probePdfTranslation(lang,AbortSignal.any([signal,AbortSignal.timeout(10000)]),worker)
        if(!current())return
        if(!cap.ready||cap.busy){update({phase:'unavailable',message:cap.busy?workerName+'正在处理其他 PDF 翻译任务，未上传本篇，请稍后重试。':reason(cap.reason,worker),capability:cap});return}
        if(cap.max_pages&&pages>cap.max_pages){update({phase:'unavailable',message:'此 PDF 页数超出'+workerName+'服务限制。',capability:cap});return}
        if(worker==='official')hostedModelConfig()
        // Only this explicit user action reaches the source blob. Never submit
        // an original from another paper, remote URL, or reflow/auto effects.
        const localUrl=new URL(pdfUrl,window.location.href)
        if(localUrl.protocol!=='blob:')throw new PdfServerError('未找到本机 PDF 副本，请重新导入原文。',0)
        const response=await fetch(pdfUrl,{signal})
        if(!response.ok)throw new PdfServerError('无法读取本机 PDF 原文。',0)
        const pdf=await response.blob()
        if(!pdf.size||cap.max_bytes&&pdf.size>cap.max_bytes)throw new PdfServerError('本机 PDF 超出翻译服务的文件限制。',413)
        if(!current())return
        handle=newPdfJob(server)
        if(!rememberPdfJob(paperId,lang,handle))throw new PdfServerError('无法安全保存任务信息，因此没有上传 PDF。请检查本机存储权限。',0)
        handleRef.current=handle
        update({phase:'uploading',message:'正在上传当前 PDF 到'+workerName+'…'})
        job=await uploadPdfTranslation(handle,lang,pdf,AbortSignal.any([signal,AbortSignal.timeout(180000)]))
      }
      while(current()&&handle&&job){
        if(Number.isFinite(job.expires_at)&&Number(job.expires_at)*1000>Date.now()&&Number(job.expires_at)*1000<=Date.now()+3600000+1000){
          handle.expiresAt=Number(job.expires_at)*1000;rememberPdfJob(paperId,lang,handle)
        }
        if(job.status==='failed'||job.status==='canceled'){
          clear()
          update({phase:job.status==='failed'?'error':'canceled',message:job.status==='failed'?(job.error_code==='auth'?'模型认证失败，请检查自己的 API Key。':job.error_code==='quota'?'模型账户额度不足，请检查余额。':workerName+' PDF 翻译未完成，请检查模型或稍后重试。'):'任务已取消。',job})
          return
        }
        if(job.status==='ready'){
          update({phase:'downloading',message:'译文已生成，正在下载并核对页数…',job})
          const pdf=await downloadPdfTranslation(handle,pages,AbortSignal.any([signal,AbortSignal.timeout(180000)]))
          if(!current())return
          if(!await hasOffline(paperId)){
            void cancelPdfTranslationJob(handle).catch(()=>undefined);clear();return
          }
          await saveLocalTranslatedPdf(paperId,lang,pdf,pages)
          if(!current()){
            if(!await hasOffline(paperId))await deleteLocalTranslatedPdfs(paperId)
            return
          }
          setUrl(pdf);update({phase:'ready',message:'译文 PDF 已保存在本机，可离线阅读。',job})
          // Only purge server temporary output after verified durable local save.
          try{await cancelPdfTranslationJob(handle);clear()}catch{/* server TTL will expire; local artifact is safe */}
          return
        }
        update({phase:job.status==='canceling'?'canceling':job.status==='uploading'?'uploading':'running',message:job.status==='canceling'?workerName+'正在取消任务…':job.status==='uploading'?workerName+'正在接收当前 PDF…':workerName+'正在生成保留原版式的译文…',job})
        await wait(1500,signal)
        job=await readPdfTranslationJob(handle,AbortSignal.any([signal,AbortSignal.timeout(15000)]))
      }
    }catch(e){
      if(current())update({phase:'error',message:message(e),canResume:!!handleRef.current})
    }finally{
      if(generation.current===epoch)busy.current=false
    }
  // setUrl is bound to the same scope; it is safe to recreate on page changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,scope,pdfUrl,pages,worker,workerName])
  const cancel=useCallback(async()=>{
    const handle=handleRef.current
    const epoch=++generation.current;abortRef.current?.abort();busy.current=true
    setState({phase:'canceling',message:'正在请求服务器取消任务…'})
    try{
      if(handle)await cancelPdfTranslationJob(handle)
      if(generation.current!==epoch||!alive.current)return
      rememberPdfJob(paperId,lang,null);handleRef.current=null
      setState({phase:'canceled',message:'任务已取消，原版 PDF 保留在本机。'})
    }catch(e){
      if(generation.current===epoch&&alive.current)setState({phase:'error',message:'尚未确认服务器取消。恢复连接后可继续或重试取消。',canResume:true})
    }finally{if(generation.current===epoch)busy.current=false}
  },[paperId,lang])
  const check=useCallback(async()=>{
    if(!enabled||busy.current||artifactRef.current||handleRef.current)return
    busy.current=true
    const epoch=generation.current,controller=new AbortController();abortRef.current=controller
    setState({phase:'checking',message:'正在检查'+workerName+'翻译服务…'})
    try{
      const cap=await probePdfTranslation(lang,AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),worker)
      if(alive.current&&generation.current===epoch)setState({phase:cap.ready&&!cap.busy?'prompt':'unavailable',message:cap.busy?workerName+'正在处理其他 PDF 翻译任务，请稍后重试。':cap.ready?'保留原版式，翻译完成后自动保存到本机。':reason(cap.reason,worker),capability:cap})
    }catch(e){
      if(alive.current&&generation.current===epoch)setState({phase:'unavailable',message:message(e)})
    }finally{if(generation.current===epoch)busy.current=false}
  },[enabled,lang,worker,workerName])
  // Passive mode navigation checks readiness, never uploads. Resuming an
  // already explicitly submitted task uses only its capability, not a new PDF.
  useEffect(()=>{
    if(enabled&&entered&&state.phase==='prompt'&&!state.capability){
      if(handleRef.current)void start(true)
      else void check()
    }
  },[enabled,entered,state.phase,state.capability,start,check])
  const chooseWorker=(next:PdfWorker)=>{if(handleRef.current||busy.current||artifactRef.current)return;setWorker(next);setState({phase:'prompt',message:'保留原版式，翻译完成后保存到本机。'})}
  return {state,worker,chooseWorker,url:artifact?.key===scope?artifact.url:'',start:()=>void start(false),resume:()=>void start(true),cancel:()=>void cancel(),check:()=>void check()}
}
