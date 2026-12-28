import { isNativeMobileShell } from './mobile'
/** 版本更新检查：一天最多自动检查一次，手动检查不受限制。 */

import webPackage from '../../package.json'

export { mergeInstallProgress } from './updateProgress'

/**
 * 前端构建自带的版本号。
 * 网页端（没有 Tauri、后端也没起）时用它兜底，避免设置页显示上次检查缓存里的旧版本。
 */
export const BUNDLED_VERSION =
  typeof webPackage?.version === 'string' ? webPackage.version : ''

export interface UpdateInfo {
  current: string
  latest: string
  has_update: boolean
  notes: string
  pub_date: string
  url: string
  release_url: string
  source?: string
  error?: string
  cached?: boolean
  checked_at?: number
  /** Android 安装包信息（桌面端为空） */
  fallback_urls?: string[]
  sha256?: string
  size?: number
  availability?: 'available' | 'up-to-date' | 'unavailable'
  unavailable_reason?: string
}

/** Android 正式官网稳定清单优先，仅缺失/网络不可达时由原生层回退可信旧源。 */
export const ANDROID_UPDATE_ENDPOINTS = [
  'https://paperead.cn/updates/stable/android.json',
  'https://gitee.com/deng_xiaohui/paperead/releases/download/latest/android.json',
]

const ANDROID_RELEASE_PAGE = 'https://paperead.cn/'

interface UpdateCache {
  checkedAt: number
  data: UpdateInfo
}

const CACHE_KEY = 'paperead.update.check'
export const UPDATE_DAY_MS = 24 * 60 * 60 * 1000
/** 打开设置页时，缓存超过这个时间就静默复查一次，避免发布新版本后仍显示旧结果。 */
export const UPDATE_RECHECK_MS = 5 * 60 * 1000

/** 桌面更新器上报的阶段进度。 */
export interface UpdateProgress {
  stage:
    | 'checking'
    | 'downloading'
    /** 后台已把安装包下载完，只差点击安装 */
    | 'ready'
    | 'installing'
    | 'launching'
    | 'up-to-date'
    | 'failed'
    | 'idle' | 'cancelling' | 'cancelled' | 'permission-required' | 'installer-opened' | 'unavailable'
  version?: string
  downloaded?: number
  total?: number
  percent?: number
  message?: string
  attempt?: number
  active?: boolean
  error_code?: string
  retryable?: boolean
  permission_granted?: boolean
  /**
   * 事件来源：manual（设置页主动更新）、menu（帮助菜单）、background（后台预下载）。
   * 设置页只消费 manual，避免后台下载的进度把正在显示的进度条拉回去。
   */
  source?: 'manual' | 'menu' | 'background' | string
}

const UPDATE_PROGRESS_EVENT = 'paperead:update-progress'

/** 旧版后端返回秒级 checked_at，统一换算成毫秒，避免显示成 1970 年。 */
export function normalizeCheckedAt(value: unknown): number {
  const n = Number(value) || 0
  return n > 0 && n < 1e12 ? Math.round(n * 1000) : n
}

/** 版本号比较：仅当 latest 严格高于 current 时才算可更新。 */
export function isNewerVersion(latest: string, current: string): boolean {
  if (!latest) return false
  if (!current) return true
  const key = (value: string) =>
    value
      .replace(/^v/i, '')
      .split(/[.\-+]/)
      .map((part) => Number.parseInt(part, 10) || 0)
  const next = key(latest)
  const base = key(current)
  const length = Math.max(next.length, base.length)
  for (let i = 0; i < length; i += 1) {
    const a = next[i] ?? 0
    const b = base[i] ?? 0
    if (a !== b) return a > b
  }
  return false
}

export function loadUpdateCache(): UpdateCache | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')
    if (!raw || !raw.checkedAt || !raw.data) return null
    // Discard cached pre-safety-gate APK manifests (including the withdrawn .50).
    if (isAndroidApp() && (!raw.data.availability ||
        raw.data.has_update && (!isNewerVersion(raw.data.latest,'0.2.50') || !/^[a-f0-9]{64}$/i.test(raw.data.sha256||'')))) return null
    return { checkedAt: normalizeCheckedAt(raw.checkedAt), data: raw.data as UpdateInfo }
  } catch {
    return null
  }
}

/**
 * 当前版本号：
 * - 桌面端取 Tauri 应用版本（与安装包一致）；
 * - 网页端取后端 /api/health（与 sidecar 一致）；
 * - 后端不可达时回退到前端构建版本，绝不拿上次检查缓存里的旧版本顶替。
 */
export async function getCurrentVersion(): Promise<string> {
  const invoke = tauriInvoke()
  if (invoke && (isDesktopApp() || isAndroidApp())) {
    try {
      const version = await invoke('plugin:app|version')
      if (version) return String(version)
    } catch {
      /* 回退到后端版本 */
    }
  }
  if (isAndroidApp()) return BUNDLED_VERSION // never use the paired PC version
  try {
    const res = await fetch('/api/health', {
      signal: AbortSignal.timeout(1500),
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok && data?.version) return String(data.version)
  } catch {
    /* 后端没起/离线：用前端构建版本兜底 */
  }
  return BUNDLED_VERSION
}

export class UpdateActionError extends Error {
  constructor(public code:string,message:string,public retryable=true) {super(message);this.name='UpdateActionError'}
}
interface NativeUpdateResult {status?:string;error_code?:string;error?:string;retryable?:boolean;version?:string}
function assertNativeSuccess(raw:NativeUpdateResult|undefined) {
 if(raw?.status==='error')throw new UpdateActionError(raw.error_code||'update_failed',raw.error||'更新未完成，请重试。',raw.retryable!==false)
}
interface AndroidUpdatePayload extends NativeUpdateResult {
  availability?: UpdateInfo['availability']
  unavailable_reason?: string
  current?: string
  latest?: string
  has_update?: boolean
  notes?: string
  pub_date?: string
  url?: string
  fallback_urls?: string[]
  sha256?: string
  size?: number
  source?: string
}

function tauriInvoke(): TauriInternals['invoke'] | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as any).__TAURI_INTERNALS__?.invoke
}

async function checkAndroidUpdate(): Promise<UpdateInfo> {
  const invoke = tauriInvoke()
  if (!invoke) throw new Error('当前环境不支持检查更新')
  const raw = ((await invoke('check_apk_update', {
    endpoints: ANDROID_UPDATE_ENDPOINTS,
  })) || {}) as AndroidUpdatePayload
  assertNativeSuccess(raw)
  if(raw.has_update && !isNewerVersion(String(raw.latest||''),'0.2.50'))return {
   current:String(raw.current||BUNDLED_VERSION),latest:'',has_update:false,notes:'',pub_date:'',url:'',
   release_url:ANDROID_RELEASE_PAGE,availability:'unavailable',unavailable_reason:'暂无可用安全更新，请等待正式版本。'
  }
  return {
    current: String(raw.current || ''),
    latest: String(raw.latest || ''),
    has_update: Boolean(raw.has_update),
    notes: String(raw.notes || ''),
    pub_date: String(raw.pub_date || ''),
    url: String(raw.url || ''),
    release_url: ANDROID_RELEASE_PAGE,
    source: raw.source ? String(raw.source) : undefined,
    fallback_urls: Array.isArray(raw.fallback_urls) ? raw.fallback_urls : [],
    sha256: String(raw.sha256 || ''),
    size: Number(raw.size) || 0,
    availability: raw.availability,
    unavailable_reason: raw.unavailable_reason,
  }
}

/** force=false 时后端可能直接返回当天缓存；force=true 会重新拉取更新清单。 */
async function performUpdateCheck(force = false): Promise<UpdateInfo> {
  let info: UpdateInfo
  if (isAndroidApp()) {
    // 安卓壳连的是电脑后端，桌面版的版本号不代表 APK 版本，必须走原生检查
    info = await checkAndroidUpdate()
  } else if (isDesktopApp()) {
    // 桌面端用 Tauri 更新器检查：它拿安装包自身的版本与官网稳定清单/可信备用源比较，
    // 和「帮助 → 检查更新」同源，不会因 sidecar 版本不一致而漏报。
    const invoke = tauriInvoke()
    if (!invoke) throw new Error('当前环境不支持检查更新')
    const raw = ((await invoke('check_desktop_update')) || {}) as UpdateInfo
    info = {
      current: String(raw.current || ''),
      latest: String(raw.latest || ''),
      has_update: Boolean(raw.has_update),
      notes: String(raw.notes || ''),
      pub_date: String(raw.pub_date || ''),
      url: String(raw.url || ''),
      release_url: String(raw.release_url || ANDROID_RELEASE_PAGE),
      source: raw.source ? String(raw.source) : undefined,
    }
  } else {
    const res = await fetch(`/api/update${force ? '?force=1' : ''}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
    if (data.error) throw new Error(String(data.error))
    info = data as UpdateInfo
  }
  // 只向上更新：清单里的版本不比当前版本高时，不能显示为「可更新」。
  info = { ...info, has_update: info.has_update && isNewerVersion(info.latest, info.current) }
  const checkedAt = Number(info.checked_at) || Date.now()
  const cached: UpdateCache = { checkedAt, data: info }
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(cached)) } catch { /* optional cache */ }
  return { ...info, checked_at: checkedAt }
}

let checkTask: Promise<UpdateInfo> | null = null
let latestCheckAttempt=0,latestCheckResult:UpdateInfo|null=null,latestCheckError:unknown=null
/** Startup, Settings and manual refresh share one request. */
export function checkUpdate(force=false):Promise<UpdateInfo> {
 if(checkTask) return checkTask
 if(!force&&Date.now()-latestCheckAttempt<60_000){
  if(latestCheckResult)return Promise.resolve(latestCheckResult)
  if(latestCheckError)return Promise.reject(latestCheckError)
 }
 latestCheckAttempt=Date.now();latestCheckResult=null;latestCheckError=null
 const task=performUpdateCheck(force)
 checkTask=task
 void task.then(value=>{latestCheckResult=value;if(checkTask===task)checkTask=null},error=>{latestCheckError=error;if(checkTask===task)checkTask=null})
 return task
}

export function updateIsStale(cache: UpdateCache | null = loadUpdateCache()): boolean {
  return !cache || Date.now() - cache.checkedAt >= UPDATE_DAY_MS
}

/** 应用启动时调用：一天内只自动请求一次，失败静默。 */
const AUTO_ATTEMPT_KEY='paperead.update.lastAutomaticAttempt'
export async function autoCheckUpdate(): Promise<UpdateInfo | null> {
  if (!updateIsStale()) return null
  try { const last=Number(localStorage.getItem(AUTO_ATTEMPT_KEY))||0;if(Date.now()-last<15*60*1000)return null;localStorage.setItem(AUTO_ATTEMPT_KEY,String(Date.now())) } catch { /* optional throttle */ }
  try {
    return await checkUpdate(false)
  } catch {
    return null
  }
}

export function formatCheckTime(ts: number): string {
  const value = normalizeCheckedAt(ts)
  if (!value) return '尚未检查'
  try {
    return new Date(value).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return '刚刚'
  }
}

/**
 * 把更新说明拆成条目：去掉行首的 markdown 记号（- • * #、序号、勾选框），
 * 空行丢弃；没有结构化行时整段作为一条展示。
 */
export function parseUpdateNotes(notes: string): string[] {
  const text = String(notes || '').trim()
  if (!text) return []
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:#{1,4}\s+|[-•*·]\s+|\d+[.、)]\s*|\[[x ]\]\s*)/, '').trim())
    .filter(Boolean)
  return lines.length ? lines : [text]
}

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
}

/** 是否运行在 Android 壳里（Tauri 注入 + Android UA）。 */
export function isAndroidApp(): boolean {
  if (typeof window === 'undefined') return false
  if (!/Android/i.test(navigator.userAgent)) return false
  return Boolean((window as any).__TAURI_INTERNALS__?.invoke)
}

/** 是否运行在桌面客户端里（网页端不含 Tauri 注入对象）。 */
export function isDesktopApp(): boolean {
  if (typeof window === 'undefined') return false
  if (
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).get('desktop') === '1'
  ) {
    // 仅开发环境用于预览桌面端功能；生产构建会被静态替换掉。
    return true
  }
  // 安卓壳也是 Tauri，但更新走原生 APK 安装器，不能弹桌面更新器
  if (isNativeMobileShell()) return false
  return Boolean((window as any).__TAURI_INTERNALS__?.invoke)
}

/** 是否支持应用内更新（桌面版安装包 / Android APK 都支持）。 */
export function canInstallInApp(): boolean {
  return isDesktopApp() || isAndroidApp()
}

/** 订阅桌面安装器上报的进度；非桌面环境返回空解除函数。 */
export async function watchUpdateProgress(
  handler: (progress: UpdateProgress) => void,
): Promise<() => void> {
  if (!isDesktopApp()) return () => {}
  try {
    const { listen } = await import('@tauri-apps/api/event')
    return await listen<UpdateProgress>(UPDATE_PROGRESS_EVENT, (event) => {
      handler(event.payload)
    })
  } catch {
    return () => {}
  }
}

let androidInstallTask:Promise<string>|null=null
let androidProgress:UpdateProgress|null=null
const androidListeners=new Set<(p:UpdateProgress)=>void>()
function publishAndroidProgress(p:UpdateProgress) {
 androidProgress=p
 for(const listener of androidListeners) {try{listener(p)}catch{/* a closed dialog cannot break the download */}}
}
export function watchAndroidUpdateProgress(listener:(p:UpdateProgress)=>void):()=>void {
 androidListeners.add(listener)
 if(androidProgress)listener(androidProgress)
 return ()=>androidListeners.delete(listener)
}
export async function getAndroidUpdateStatus():Promise<UpdateProgress|null>{
 if(!isAndroidApp())return null
 try{
  const result=await tauriInvoke()?.('get_apk_update_status') as UpdateProgress|undefined
  if(result?.stage){publishAndroidProgress(result);return result}
 }catch{/* compatible with an older shell; UI still supports explicit retries */}
 return null
}
export async function cancelApkUpdate(){
 if(!isAndroidApp())return
 const result=await tauriInvoke()?.('cancel_apk_update') as UpdateProgress|undefined
 if(result?.stage)publishAndroidProgress(result)
}
export async function openApkInstallSettings(){
 if(!isAndroidApp())return
 const result=await tauriInvoke()?.('open_apk_install_settings') as NativeUpdateResult|undefined
 assertNativeSuccess(result)
}
function installAndroid(info:UpdateInfo|undefined,onProgress?:(p:UpdateProgress)=>void):Promise<string>{
 const unsubscribe=onProgress?watchAndroidUpdateProgress(onProgress):()=>{}
 if(androidInstallTask){return androidInstallTask.finally(unsubscribe)}
 const invoke=tauriInvoke()!
 let running=true
 const task=(async()=>{
  if(!info?.url||!info.has_update||!isNewerVersion(info.latest,info.current)
     ||!/^[a-f0-9]{64}$/i.test(info.sha256??'')||!Number.isSafeInteger(info.size)||Number(info.size)<=0)
    throw new UpdateActionError('manifest_changed','更新清单无效，请重新检查更新。')
  publishAndroidProgress({stage:'checking',version:info.latest,active:true,source:'manual',message:'正在确认最新安全版本…'})
  // Poll actual native status; progress is bytes written, not estimated timers.
  let pollPending=false
  const poll=setInterval(async()=>{
   if(pollPending||!running)return;pollPending=true
   try {const result=await invoke('get_apk_update_status') as UpdateProgress|undefined;if(running&&result?.stage)publishAndroidProgress(result)}
   catch {/* older shell/unavailable progress is not a download failure */}finally{pollPending=false}
  },350)
  try{
   const result=await invoke('install_apk_update',{url:info.url,fallbackUrls:info.fallback_urls??[],sha256:info.sha256??'',version:info.latest,size:info.size??0}) as NativeUpdateResult|undefined
   assertNativeSuccess(result)
   running=false
   const ready=result?.status==='ready'
   publishAndroidProgress({stage:ready?'ready':'installer-opened',version:info.latest,active:false,source:'manual',
    message:ready?'安装包已验证，返回应用后点击安装。':'请在系统安装页面确认安装。若取消，可返回重试。'})
   return String(info.latest||'')
  }catch(error){
   running=false
   const e=error instanceof UpdateActionError?error:new UpdateActionError('update_failed','更新未完成，请重试。')
   const stage=e.code==='permission_required'?'permission-required':e.code==='cancelled'?'cancelled':e.code==='unavailable'?'unavailable':'failed'
   publishAndroidProgress({stage,version:info.latest,active:false,source:'manual',message:e.message,error_code:e.code,retryable:e.retryable})
   throw e
  }finally{running=false;clearInterval(poll)}
 })()
 androidInstallTask=task
 void task.then(()=>{if(androidInstallTask===task)androidInstallTask=null;unsubscribe()},()=>{if(androidInstallTask===task)androidInstallTask=null;unsubscribe()})
 return task
}

/**
 * 桌面版交给 Tauri 更新器：重新检查、下载并启动安装程序；
 * Android 走原生插件：下载 APK 后调起系统安装器。
 *
 * onProgress 会依次收到 checking / downloading（带百分比）/ installing / launching。
 * 安装器启动后应用会自动退出，invoke 的 Promise 可能随 WebView 销毁被拒绝，
 * 此时只要已经收到 launching 事件，就按成功处理，不再显示「更新失败」。
 */
export async function installUpdateInApp(
  info?: UpdateInfo,
  onProgress?: (progress: UpdateProgress) => void,
): Promise<string> {
  const invoke = tauriInvoke()
  if (!invoke) {
    throw new Error('当前环境不支持自动安装，请下载安装包')
  }
  if (isAndroidApp()) return installAndroid(info,onProgress)

  let launched = false
  let launchedVersion = ''
  const unlisten = await watchUpdateProgress((progress) => {
    // 帮助菜单或后台预下载的 launching 不代表本次设置页发起的安装已完成。
    if (
      progress.stage === 'launching' &&
      (!progress.source || progress.source === 'manual')
    ) {
      launched = true
      launchedVersion = String(progress.version || '')
    }
    onProgress?.(progress)
  })
  try {
    // 后台已经把安装包下好了：直接启动安装器，省掉点击后的下载等待。
    try {
      const version = await invoke('install_prepared_update')
      return String(version ?? '') || launchedVersion
    } catch (error) {
      // 只有「还没准备好」才回退到完整更新流程；真正的安装失败要如实抛出。
      const message = typeof error === 'string' ? error : String((error as any)?.message || '')
      if (message !== 'not-ready') throw error
    }
    const version = await invoke('install_update')
    return String(version ?? '') || launchedVersion
  } catch (error) {
    if (launched) return launchedVersion
    throw error
  } finally {
    unlisten()
  }
}

