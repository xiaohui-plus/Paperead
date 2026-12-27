import { isNativeMobileShell, loadMobileServer } from './mobile'
import { answerModel, toPayload, BASE_URL_OPTIONS } from './settings'

const ROUTE = '/api/mobile/pdf-translate'
const OFFICIAL_ROUTE='/api/paperead/pdf-translation-v1'
const OFFICIAL_BASE='https://translate.paperead.cn'
export type PdfWorker='official'|'paired'
const DB = 'paperead-mobile-translated-pdfs'
const STORE = 'pdfs'
const LIMIT = 220 * 1024 * 1024
const key = (paperId:string,lang:string) => JSON.stringify([paperId,lang])
type CachedPdf = { key:string; paperId:string; lang:string; pdf:Blob; pages:number; savedAt:number }
function openDb():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB,1)
    request.onupgradeneeded=()=>{const store=request.result.createObjectStore(STORE,{keyPath:'key'});store.createIndex('paperId','paperId')}
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
export async function readLocalTranslatedPdf(paperId:string,lang:string):Promise<CachedPdf|null>{
  const db=await openDb()
  try{return await new Promise((resolve,reject)=>{
    const req=db.transaction(STORE,'readonly').objectStore(STORE).get(key(paperId,lang))
    req.onsuccess=()=>resolve(req.result??null);req.onerror=()=>reject(req.error)
  })}finally{db.close()}
}
export async function saveLocalTranslatedPdf(paperId:string,lang:string,pdf:Blob,pages:number):Promise<void>{
  const db=await openDb()
  try{await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite')
    tx.objectStore(STORE).put({key:key(paperId,lang),paperId,lang,pdf,pages,savedAt:Date.now()} satisfies CachedPdf)
    tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)
  })}finally{db.close()}
}
export async function deleteLocalTranslatedPdfs(paperId:string):Promise<void>{
  const db=await openDb()
  try{await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite'),cursor=tx.objectStore(STORE).index('paperId').openCursor(IDBKeyRange.only(paperId))
    cursor.onsuccess=()=>{const cur=cursor.result;if(cur){cur.delete();cur.continue()}}
    tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)
  })}finally{db.close()}
}
export type PdfJob = {id:string;status:'uploading'|'running'|'ready'|'failed'|'canceling'|'canceled';stage?:string;current?:number;total?:number;error_code?:string;expires_at?:number}
export type PdfCapability={ready:boolean;busy?:boolean;reason?:string;max_bytes?:number;max_pages?:number}
export type PdfJobHandle={id:string;token:string;base:string;expiresAt:number;worker?:PdfWorker}
export class PdfServerError extends Error{constructor(message:string,readonly status:number){super(message)}}
type Server={base:string;token:string;worker:PdfWorker}
function privateHttpHost(host:string){
  const name=host.toLowerCase().replace(/^\[|\]$/g,'')
  if(name==='localhost'||name==='::1'||name.endsWith('.local'))return true
  if(/^f[cd][0-9a-f]{2}:/i.test(name)||/^fe[89ab][0-9a-f]:/i.test(name))return true
  const ip=name.split('.').map(Number)
  return ip.length===4&&ip.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&
    (ip[0]===10||ip[0]===127||ip[0]===192&&ip[1]===168||ip[0]===172&&ip[1]>=16&&ip[1]<=31||
     ip[0]===169&&ip[1]===254)
}
function safeRecipient(base:string){
  try{const u=new URL(base);return base===u.origin&&!u.username&&!u.password&&
    (u.protocol==='https:'||u.protocol==='http:'&&privateHttpHost(u.hostname))}catch{return false}
}
export function defaultPdfWorker():PdfWorker{return isNativeMobileShell()?'official':'paired'}
export function translationServer(worker:PdfWorker=defaultPdfWorker()):Server|null{
  if(worker==='official')return {base:OFFICIAL_BASE,token:'',worker}
  if(isNativeMobileShell()){
    const {base,token}=loadMobileServer()
    if(!base||!token||!safeRecipient(base))return null
    // The paired user's configured endpoint is the only remote recipient.
    return {base,token,worker}
  }
  return safeRecipient(window.location.origin)?{base:window.location.origin,token:'',worker}:null
}
function randomHex(bytes:number){return Array.from(crypto.getRandomValues(new Uint8Array(bytes)),n=>n.toString(16).padStart(2,'0')).join('')}
export function newPdfJob(server:Server):PdfJobHandle{
  return {id:randomHex(16),token:randomHex(32),base:server.base,worker:server.worker,expiresAt:Date.now()+60*60*1000}
}
const storageKey=(paperId:string,lang:string)=>'pr-private-pdf-layout-job-v1:'+key(paperId,lang)
// This short-lived capability is local-only, never part of library sync or
// model settings. Persistent storage survives a native app process restart.
export function readPdfJob(paperId:string,lang:string):PdfJobHandle|null{
  try{
    const k=storageKey(paperId,lang)
    const job=JSON.parse(localStorage.getItem(k)??sessionStorage.getItem(k)??'null') as PdfJobHandle|null
    if(job&&/^[a-f0-9]{32}$/.test(job.id)&&/^[a-f0-9]{64}$/.test(job.token)&&safeRecipient(job.base)&&
      (job.worker===undefined||job.worker==='paired'||job.worker==='official'&&job.base===OFFICIAL_BASE)&&
      Number.isFinite(job.expiresAt)&&job.expiresAt>Date.now()&&job.expiresAt<Date.now()+3600000+1000)return job
    localStorage.removeItem(k);sessionStorage.removeItem(k)
    return null
  }catch{return null}
}
export function rememberPdfJob(paperId:string,lang:string,job:PdfJobHandle|null):boolean{
  try{
    const k=storageKey(paperId,lang)
    if(job)localStorage.setItem(k,JSON.stringify(job));else localStorage.removeItem(k)
    sessionStorage.removeItem(k)
    return true
  }catch{return false}
}
export function forgetDeletedPaperJobs(paperId:string){
  window.dispatchEvent(new CustomEvent('paperead:local-pdf-deleted',{detail:paperId}))

  try{for(const storage of [localStorage,sessionStorage])for(let i=storage.length-1;i>=0;i--){
    const k=storage.key(i);if(k?.startsWith('pr-private-pdf-layout-job-v1:')){
      try{if(JSON.parse(k.slice('pr-private-pdf-layout-job-v1:'.length))[0]===paperId){
        const handle=JSON.parse(storage.getItem(k)??'null') as PdfJobHandle|null
        storage.removeItem(k)
        if(handle&&/^[a-f0-9]{32}$/.test(handle.id)&&/^[a-f0-9]{64}$/.test(handle.token)&&handle.expiresAt>Date.now())
          void cancelPdfTranslationJob(handle).catch(()=>undefined)
      }}catch{}
    }
  }}catch{}
}
function checkedServer(handle?:PdfJobHandle,worker:PdfWorker=defaultPdfWorker()):Server{
  const server=translationServer(handle?(handle.worker??'paired'):worker)
  if(!server)throw new PdfServerError('请先在设置 → 同步与连接 → 服务器连接中配对带口令的电脑；公网连接必须使用 HTTPS。',0)
  if(handle&&server.base!==handle.base)throw new PdfServerError('任务属于之前连接的服务器。请恢复该连接后继续。',0)
  return server
}
async function request(path:string,init:RequestInit={},handle?:PdfJobHandle,worker?:PdfWorker):Promise<Response>{
  const server=checkedServer(handle,worker)
  if(server.worker==='official')path=path.replace(ROUTE,OFFICIAL_ROUTE)
  const headers=new Headers(init.headers)
  headers.set('X-Paperead-Local-Action','pdf-translate')
  if(server.token)headers.set('X-Paperead-Token',server.token)
  if(handle)headers.set('X-Paperead-Job-Token',handle.token)
  const response=await fetch(server.base+path,{...init,headers,cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
  if(!response.ok){
    const detail=await response.json().catch(()=>null)
    const code=typeof detail?.detail==='string'?detail.detail:typeof detail?.reason==='string'?detail.reason:''
    const translated:Record<string,string>={model_key_required:'请在 AI 模型设置中填写自己的 API Key。',provider_not_supported:'云端仅支持已列出的 HTTPS 模型服务商，自定义服务请使用配对电脑。',compute_quota:'云端计算额度已用完，请稍后再试。',insufficient_resources:'服务器计算资源暂时不足。',engine_missing:'云端翻译暂未就绪，可以稍后重试或选择配对电脑。'}
    const message=translated[code]|| (response.status===403?'服务器拒绝访问，请检查连接。':response.status===404?'服务器不支持此任务或任务已过期。':response.status===413?'这份 PDF 超出服务端文件限制。':response.status===409?'服务器暂时繁忙，请稍后重试。':code||'服务器请求失败（HTTP '+response.status+'）')
    throw new PdfServerError(message,response.status)
  }
  return response
}
export async function probePdfTranslation(lang:string,signal?:AbortSignal,worker:PdfWorker=defaultPdfWorker()):Promise<PdfCapability>{
  const response=await request(ROUTE+'?lang='+encodeURIComponent(lang),{signal:signal??AbortSignal.timeout(10000)},undefined,worker)
  const body=await response.json().catch(()=>null)
  if(!body||typeof body.ready!=='boolean')throw new PdfServerError('当前服务器不支持保留原版式的 PDF 翻译。',404)
  return body as PdfCapability
}
function validJob(value:unknown,handle:PdfJobHandle):PdfJob{
  const job=value as PdfJob
  if(!job||job.id!==handle.id||!['uploading','running','ready','failed','canceling','canceled'].includes(job.status))
    throw new PdfServerError('服务器任务响应无效，不能确认状态。',0)
  return job
}
export function hostedModelConfig(){
  const model=answerModel()
  if(!model)throw new PdfServerError('请先在 AI 模型设置填写自己的 API Key。',400)
  const cfg=toPayload(model),base=cfg.base_url.replace(/\/+$/,'')
  if(model.keySource==='environment'||! /^[!-~]{8,512}$/.test(cfg.api_key)||/^(env|stored):/.test(cfg.api_key))throw new PdfServerError('云端翻译需要当前设备配置的真实 API Key，不能使用电脑上的密钥引用。',400)
  if(!BASE_URL_OPTIONS.some(p=>p.url===base)&&base!=='https://api.deepseek.com')throw new PdfServerError('云端暂不支持此服务商。请使用受支持的模型或配对电脑翻译。',400)
  return {...cfg,base_url:base}
}
export async function uploadPdfTranslation(handle:PdfJobHandle,lang:string,pdf:Blob,signal:AbortSignal):Promise<PdfJob>{
  // Explicit submission only. Literal model key goes directly to the user's
  // approved independent HTTPS compute host, never to the main paperead.cn
  // relay, never in the URL/handle or automatic availability/status check.
  const model=handle.worker==='official'?hostedModelConfig():null
  const response=await request(ROUTE+'?lang='+encodeURIComponent(lang),{method:'POST',headers:{
    'Content-Type':'application/pdf','X-Paperead-Request-Id':handle.id,
    ...(model?{'X-Paperead-Model-Key':model.api_key,'X-Paperead-Model-Base':model.base_url,'X-Paperead-Model-Name':model.model}:{}),
  },body:pdf,signal},handle)
  return validJob(await response.json(),handle)
}
export async function readPdfTranslationJob(handle:PdfJobHandle,signal?:AbortSignal):Promise<PdfJob>{
  return validJob(await (await request(ROUTE+'/'+handle.id,{signal:signal??AbortSignal.timeout(15000)},handle)).json(),handle)
}
export async function cancelPdfTranslationJob(handle:PdfJobHandle):Promise<void>{
  let answer=validJob(await (await request(ROUTE+'/'+handle.id,{method:'DELETE',signal:AbortSignal.timeout(20000)},handle)).json(),handle)
  for(let n=0;n<25&&answer.status==='canceling';n++){
    await new Promise(resolve=>setTimeout(resolve,1200))
    answer=await readPdfTranslationJob(handle)
  }
  if(answer.status!=='canceled')throw new PdfServerError('服务器尚未确认取消，请稍后重试。',0)
}
export async function downloadPdfTranslation(handle:PdfJobHandle,expectedPages:number,signal:AbortSignal):Promise<Blob>{
  const response=await request(ROUTE+'/'+handle.id+'/pdf',{signal},handle)
  if(Number(response.headers.get('content-length'))>LIMIT)throw new Error('译文 PDF 超出本机保存限制')
  const reader=response.body?.getReader()
  if(!reader)throw new Error('无法读取译文 PDF')
  const parts:Uint8Array<ArrayBuffer>[]=[];let size=0
  try{while(true){
    const {value,done}=await reader.read();if(done)break
    size+=value.byteLength
    if(size>LIMIT)throw new Error('译文 PDF 超出本机保存限制')
    parts.push(new Uint8Array(value))
  }}finally{void reader.cancel().catch(()=>undefined)}
  const result=new Blob(parts,{type:'application/pdf'})
  if(!result.size||!(await result.slice(0,1024).text()).includes('%PDF-'))throw new Error('服务器返回的不是有效 PDF')
  // Validate with the same PDF.js loader used by the reader before local persistence.
  const {pdfjs}=await import('react-pdf')
  const {default:worker}=await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc=worker
  const url=URL.createObjectURL(result),task=pdfjs.getDocument({url,isEvalSupported:false})
  task.onPassword=()=>{void task.destroy()}
  try{
    const document=await task.promise
    if(document.numPages!==expectedPages)throw new Error('译文 PDF 页数与原文不一致，未覆盖原文')
  }finally{await task.destroy().catch(()=>undefined);URL.revokeObjectURL(url)}
  return result
}
