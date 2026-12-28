import { useCallback, useEffect, useRef, useState } from 'react'
import './settings-mobile.css'
import { BookOpenText, Cpu, Database, FileSearch, FolderSync, LayoutTemplate, LifeBuoy, ChevronDown, type LucideIcon } from 'lucide-react'
import {
  BUNDLED_VERSION,
  UpdateActionError,
  watchAndroidUpdateProgress,
  getAndroidUpdateStatus,
  cancelApkUpdate,
  openApkInstallSettings,
  canInstallInApp,
  checkUpdate,
  formatCheckTime,
  getCurrentVersion,
  installUpdateInApp,
  isAndroidApp,
  isNewerVersion,
  loadUpdateCache,
  mergeInstallProgress,
  parseUpdateNotes,
  UPDATE_RECHECK_MS,
  type UpdateInfo,
  type UpdateProgress,
} from '../lib/update'
import {
  activeModel,
  BASE_URL_OPTIONS,
  isModelReady,
  KIND_HINT,
  KIND_LABEL,
  linkVisionToAnswer,
  loadModelSettings,
  editedKey,
  keyStatus,
  modelSupportsVision,
  newModelId,
  normalizeBaseUrl,
  presetModel,
  presetsFor,
  PRESETS,
  providerName,
  readyModel,
  saveModelSettings,
  syncVisionConfig,
  toPayload,
  type ModelKind,
  type ModelProfile,
  type ModelSettings,
  type ProviderModel,
  type ProviderPreset,
} from '../lib/settings'
import { Katex } from './Katex'
import { ReviewTemplatePanel } from './ReviewTemplatePanel'
import { ToolchainPanel } from './ToolchainPanel'
import { StoragePathPanel } from './StoragePathPanel'
import { MobileServerPanel } from './MobileSetup'
import { FileSyncDialog, type FileSyncTarget } from './FileSyncDialog'
import { FileSyncSettingsPanel } from './FileSyncSettingsPanel'
import { FeedbackPanel } from './FeedbackPanel'
import { RewardPanel } from './RewardPanel'
import { PluginSettingsPanel } from './PluginSettingsPanel'
import { isMobileShell } from '../lib/mobile'
import { syncResearchModel } from '../lib/researchModel'
import {
  deleteOffline,
  formatBytes,
  listOffline,
  offlineUsage,
  type OfflineSummary,
} from '../lib/offlineStore'
import { loadScholarSettings, saveScholarSettings } from '../lib/scholarConfig'
import { tourBus } from '../tour/tourBus'
import type { ViewMode } from '../types'
import {
  IconBack,
  IconCheck,
  IconChevron,
  IconPlus,

} from './icons'
import {
  TRANSLATION_LANGS,
  langLabel,
  loadTargetLang,
  saveTargetLang,
} from '../lib/translation'
import {
  loadAutoHighlights,
  saveAutoHighlights,
  loadAutoTranslate,
  saveAutoTranslate,
  loadReadingFonts,
  saveReadingFonts,
  loadReaderFonts,
  saveReaderFonts,
  readerFontStack,
  READER_FONTS,
  loadDefaultReadingMode,
  saveDefaultReadingMode,
  type ReadingFonts,
  type ReaderFontPair,
} from '../lib/readingPrefs'

interface Props {
  open: boolean
  onClose: () => void
  /** 阅读页当前论文里的一张公式裁图，用来测试识图模型 */
  sampleImage?: string
  onSaved?: (settings: ModelSettings) => void
  onLibraryChanged?: () => void
  initialKind?: ModelKind
  initialConnection?: boolean
  initialFileSync?: boolean
}

type SettingsTab = 'models' | 'reading' | 'scholar' | 'sync' | 'storage' | 'review' | 'about'
type ConnectionSection = 'files' | 'connection'
type AboutSection = 'version' | 'feedback' | 'support'

interface SettingsEntry {
  id: SettingsTab
  label: string
  subtitle: string
  mobileSubtitle?: string
  icon: LucideIcon
  tone: string
  desktopOnly?: boolean
  hint: string
}
const SETTINGS_SECTIONS: Array<{ title: string; entries: SettingsEntry[] }> = [
  { title: '阅读体验', entries: [
    { id: 'models', label: 'AI 模型', subtitle: '回答模型、识图模型、API Key', icon: Cpu, tone: 'blue', hint: '选择用于问答、翻译和图片识别的 AI 模型。密钥保存在本机，可分别配置和测试。' },
    { id: 'reading', label: '阅读与翻译', subtitle: '默认视图、翻译、字体字号、阅读重点', icon: BookOpenText, tone: 'teal', hint: '设置打开论文时的阅读方式、翻译语言与排版，并管理自动标记阅读重点。' },
  ] },
  { title: '文献管理', entries: [
    { id: 'scholar', label: '检索数据源', subtitle: 'Semantic Scholar、CORE 与检索密钥', icon: FileSearch, tone: 'purple', hint: '管理文献检索服务。免密钥来源仍可直接使用；所填的密钥只用于相关检索服务。' },
    { id: 'sync', label: '同步与连接', subtitle: 'Zotero、学术阅读、设备同步、坚果云', mobileSubtitle: 'Zotero、学术阅读、设备同步、坚果云', icon: FolderSync, tone: 'blue', hint: '在其他软件和设备之间导入或同步文献。每个入口会说明支持的方向与内容。' },
    { id: 'storage', label: '存储与数据', subtitle: '文献库位置、运行依赖', mobileSubtitle: '本机离线文献与存储空间', icon: Database, tone: 'slate', hint: '管理文献数据的保存位置与本机空间。运行依赖收进高级设置。' },
  ] },
  { title: '应用', entries: [
    { id: 'review', label: '写作与导出', subtitle: '论文、综述与 PPT 模板', icon: LayoutTemplate, tone: 'purple', desktopOnly: true, hint: '设置论文、综述章节骨架及 PPT 汇报版式，供后续写作与导出使用。' },
    { id: 'about', label: '关于与支持', subtitle: '版本更新、问题反馈、支持开发者', icon: LifeBuoy, tone: 'orange', hint: '查看 Paperead 版本与更新，提交问题反馈，或自愿支持开源项目。' },
  ] },
]
const SETTINGS_ENTRIES = SETTINGS_SECTIONS.flatMap(section => section.entries)

function SettingsSubnav<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<{ id: T; label: string }>; onChange: (value: T) => void
}) {
  return <div className="settings-subnav" role="group" aria-label={label}>
    {options.map(option => <button key={option.id} type="button" data-settings-section={option.id}
      aria-pressed={value === option.id} data-active={value === option.id} onClick={() => onChange(option.id)}>
      {option.label}
    </button>)}
  </div>
}

const SETTINGS_COMPACT_QUERY = '(max-width: 760px), (max-width: 1000px) and (orientation: landscape) and (pointer: coarse) and (max-height: 540px)'
const SETTINGS_TABLET_QUERY = '(max-width: 1100px)'

function useSettingsLayout() {
  const read = () => window.matchMedia(SETTINGS_COMPACT_QUERY).matches ? 'compact' as const :
    window.matchMedia(SETTINGS_TABLET_QUERY).matches ? 'tablet' as const : 'desktop' as const
  const [layout, setLayout] = useState(read)
  useEffect(() => {
    const compact = window.matchMedia(SETTINGS_COMPACT_QUERY)
    const tablet = window.matchMedia(SETTINGS_TABLET_QUERY)
    const update = () => setLayout(read())
    compact.addEventListener('change', update)
    tablet.addEventListener('change', update)
    return () => {
      compact.removeEventListener('change', update)
      tablet.removeEventListener('change', update)
    }
  }, [])
  return layout
}

type TestState =
  | { kind: 'idle' }
  | { kind: 'testing' }
  | { kind: 'ok'; ms: number; latex?: string; vision: boolean; fallback: boolean }
  | { kind: 'error'; message: string }

interface EditorState {
  contextWindowTokens?: number
  mode: 'preset' | 'custom' | 'edit'
  kind: ModelKind
  id?: string
  preset?: ProviderPreset
  presetModel?: ProviderModel
  label?: string
  baseUrl: string
  model: string
  apiKey: string
  provider: string
  keyUrl?: string
}

const FALLBACK_FORMULA = '/demo/assets/equations/eq_0033.png'

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

async function fetchImageBase64(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`示例图加载失败（HTTP ${res.status}）`)
  return blobToBase64(await res.blob())
}

async function postJson(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data
}

function draftProfile(editor: EditorState, saved?: ModelProfile): ModelProfile {
  return {
    id: editor.id ?? 'draft',
    kind: editor.kind,
    label: editor.label || editor.model || 'draft',
    baseUrl: normalizeBaseUrl(editor.baseUrl),
    model: editor.model.trim(),
    contextWindowTokens: editor.contextWindowTokens,
    apiKey: editedKey(saved, editor.baseUrl, editor.apiKey),
    keyConfigured: editor.apiKey.trim() ? undefined : saved?.keyConfigured,
    keySource: editor.apiKey.trim() ? undefined : saved?.keySource,
    provider: editor.provider,
    keyUrl: editor.keyUrl,
    createdAt: 0,
    updatedAt: 0,
  }
}

function installButtonText(progress: UpdateProgress | null, android: boolean): string {
  if (android) {
    if(progress?.stage==='downloading')return `正在下载 ${progress.percent??0}%`
    if(progress?.stage==='installing')return '校验安装包…'
    if(progress?.stage==='cancelling')return '正在取消…'
    return '正在确认安全版本…'
  }
  switch (progress?.stage) {
    case 'downloading':
      return `正在下载 ${progress.percent ?? 0}%`
    case 'installing':
      return '正在校验安装包…'
    case 'launching':
      return '安装程序已启动'
    default:
      return '正在检查更新…'
  }
}

function installHintText(progress: UpdateProgress | null, android: boolean): string {
  if (android) {
    if(progress?.stage==='downloading'&&progress.total) {
      return `${(Number(progress.downloaded||0)/1048576).toFixed(1)} / ${(progress.total/1048576).toFixed(1)} MB · ${progress.message||'正在下载'}`
    }
    return progress?.message||'正在确认版本，下载完成后在系统安装页面确认。'
  }
  switch (progress?.stage) {
    case 'downloading':
      return `正在下载安装包（${progress.percent ?? 0}%），下载完成后会自动退出并启动安装程序。`
    case 'installing':
      return '安装包已下载完成，正在校验签名并启动安装程序。'
    case 'launching':
      return '安装程序已启动，应用即将退出；如果安装窗口稍后出现，请在窗口里完成安装。'
    default:
      return '正在检查更新…'
  }
}

function TestBox({ test }: { test: TestState }) {
  if (test.kind === 'idle') {
    return (
      <div className="test-box" data-state="idle">
        填好后可以点「测试连接」验证地址、密钥和模型名是否匹配。
      </div>
    )
  }
  if (test.kind === 'testing') {
    return (
      <div className="test-box" data-state="idle">
        正在连接…
      </div>
    )
  }
  if (test.kind === 'error') {
    return (
      <div className="test-box" data-state="error">
        <div className="test-err">
          失败：{test.message}
          <br />
          常见原因：本地服务没启动 / 地址末尾多了或少了 <code>/v1</code> / 模型名不对 / Key 无效 /
          思考模型把 max_tokens 用完了（重试或换一个模型）。
        </div>
      </div>
    )
  }
  return (
    <div className="test-box" data-state="ok">
      <div className="test-ok">
        <IconCheck /> {test.vision && !test.fallback ? '识图正常' : '连接正常'} · {test.ms}ms
      </div>
      {test.vision && test.fallback && (
        <div className="test-warn">没有取到示例公式图，只验证了连通性。</div>
      )}
      {test.latex ? (
        <div className="test-latex">
          <Katex tex={test.latex} />
          <code>{test.latex}</code>
        </div>
      ) : test.vision && !test.fallback ? (
        <div className="test-warn">
          连通性正常，但示例公式没识别出结果（可能是模型不支持图像输入）。
        </div>
      ) : null}
    </div>
  )
}

/** Tauri 的 invoke 拒绝值是字符串，直接判断 instanceof Error 会把真实原因吞掉。 */
function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
    try {
      const text = JSON.stringify(error)
      if (text && text !== '{}') return text
    } catch {
      /* 不可序列化时用兜底文案 */
    }
  }
  return fallback
}

export function SettingsDialog({
  open,
  onClose,
  sampleImage,
  onSaved,
  onLibraryChanged,
  initialKind: requestedKind,
  initialConnection = false,
  initialFileSync = false,
}: Props) {
  const initialKind = requestedKind ?? 'answer'
  const [settings, setSettings] = useState<ModelSettings>(loadModelSettings)
  const [kind, setKind] = useState<ModelKind>(initialKind)
  const [tab, setTab] = useState<SettingsTab>('models')
  const [connectionSection, setConnectionSection] = useState<ConnectionSection>('files')
  const [aboutSection, setAboutSection] = useState<AboutSection>('version')
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [saving, setSaving] = useState(false)
  const [test, setTest] = useState<TestState>({ kind: 'idle' })
  const [selections, setSelections] = useState<Record<string, string>>({})
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(
    () => loadUpdateCache()?.data ?? null,
  )
  const [currentVersion, setCurrentVersion] = useState(BUNDLED_VERSION)
  const [updateCheckedAt, setUpdateCheckedAt] = useState(
    () => loadUpdateCache()?.checkedAt ?? 0,
  )
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [quietUpdateFailure,setQuietUpdateFailure]=useState(false)
  const checkedInDialog=useRef(0)
  const checkInDialog=useRef(false)
  const installInDialog=useRef(false)
  const [installing, setInstalling] = useState(false)
  const [installError, setInstallError] = useState('')
  const [installProgress, setInstallProgress] = useState<UpdateProgress | null>(null)

  const [closing, setClosing] = useState(false)
  const [syncTarget, setSyncTarget] = useState<FileSyncTarget | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const indexScrollRef = useRef<HTMLDivElement>(null)
  const indexScrollTop = useRef(0)
  const listScrollTop = useRef(0)
  const previousEditor = useRef(false)
  const layout = useSettingsLayout()
  const compact = layout === 'compact'
  const [compactDetail, setCompactDetail] = useState(Boolean(requestedKind))
  const closeTimer = useRef<number | null>(null)
  const mobile = isMobileShell()

  // 安卓端不显示论文模板入口，误入时回到配置模型
  useEffect(() => {
    if (mobile && tab === 'review') {
      setTab('models')
    }
  }, [mobile, tab])

  // 整页滑出需要先播完退场动画，再真正卸载；重复调用只保留一个定时器。
  const requestClose = useCallback(() => {
    if (closeTimer.current != null) return
    setClosing(true)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setClosing(false)
      onClose()
    }, 210)
  }, [onClose])

  useEffect(() => {

    if (!open) return
    setClosing(false)
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [open])

  useEffect(
    () => () => {
      if (closeTimer.current != null) window.clearTimeout(closeTimer.current)
    },
    [],
  )

  // Soft keyboards can shrink only the visual viewport on mobile WebViews.
  // Keep the actual settings shell (including save actions) inside that area.
  useEffect(() => {
    if (!open || layout === 'desktop') return
    const page = pageRef.current
    if (!page) return
    const viewport = window.visualViewport
    let frame = 0
    const measure = () => {
      frame = 0
      const scale = Number.parseFloat(getComputedStyle(document.documentElement).zoom || '1') || 1
      const height = viewport?.height ?? window.innerHeight
      const top = viewport?.offsetTop ?? 0
      page.style.setProperty('--settings-viewport-height', Math.round(height / scale) + 'px')
      page.style.setProperty('--settings-viewport-top', Math.round(top / scale) + 'px')
    }
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure) }
    measure()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    return () => {
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (frame) window.cancelAnimationFrame(frame)
      page.style.removeProperty('--settings-viewport-height')
      page.style.removeProperty('--settings-viewport-top')
    }
  }, [open, layout])

  useEffect(() => {
    const el = bodyRef.current ?? mainRef.current?.querySelector<HTMLElement>(':scope > .modal-body')
    if (el) {
      const restore = compact && tab === 'models' && !editor && previousEditor.current
      el.scrollTo({ top: restore ? listScrollTop.current : 0 })
    }
    previousEditor.current = Boolean(editor)
  }, [open, tab, kind, editor?.mode, editor?.id, compact, compactDetail, connectionSection, aboutSection])

  useEffect(() => {
    if (!open || !compact) return
    const frame = window.requestAnimationFrame(() => {
      if (!compactDetail) {
        if (indexScrollRef.current) indexScrollRef.current.scrollTop = indexScrollTop.current
        pageRef.current?.querySelector<HTMLElement>('.settings-compact-index .settings-compact-back')?.focus({ preventScroll: true })
      } else if (!syncTarget) {
        pageRef.current?.querySelector<HTMLElement>('.settings-main .settings-compact-back')?.focus({ preventScroll: true })
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open, compact, compactDetail, tab, editor?.mode, editor?.id, syncTarget])

  useEffect(() => {
    if (!open) return
    setSettings(loadModelSettings())
    setKind(initialKind)
    setTab(initialConnection || initialFileSync ? 'sync' : 'models')
    setConnectionSection(initialConnection && !initialFileSync ? 'connection' : 'files')
    setAboutSection('version')
    setCompactDetail(initialConnection || initialFileSync || Boolean(requestedKind))
    setSyncTarget(null)
    indexScrollTop.current = 0
    listScrollTop.current = 0
    setEditor(null)
    setTest({ kind: 'idle' })
    setSelections({})
    setUpdateError('')
    setQuietUpdateFailure(false)
    if(!isAndroidApp()){setInstalling(false);setInstallError('');setInstallProgress(null)}

  }, [open, initialKind, requestedKind, initialConnection, initialFileSync])

  const runUpdateCheck = useCallback(async (force = false, quiet=false) => {
    if(checkInDialog.current)return null
    checkInDialog.current=true
    checkedInDialog.current=Date.now()
    setQuietUpdateFailure(false)
    setUpdateChecking(true)
    setUpdateError('')
    try {
      const data = await checkUpdate(force)
      setUpdateInfo(data)
      if (data.current) setCurrentVersion(data.current)
      setUpdateCheckedAt(Number(data.checked_at) || Date.now())
      return data
    } catch (e) {
      if(quiet){setQuietUpdateFailure(true);setUpdateInfo(null)}
      else { if(isAndroidApp())setUpdateInfo(null);setUpdateError(errorText(e, '检查更新失败，请稍后重试。')) }
      return null
    } finally {
      checkInDialog.current=false
      setUpdateChecking(false)
    }
  }, [])

  // 打开设置时：先取真实安装版本，旧版本留下的检查缓存在版本对不上时直接丢弃，
  // 避免把「v0.2.8 / 可更新至 0.2.10」这类过期状态继续显示出来。
  useEffect(() => {
    if (!open) return
    let cancelled = false
    const cached = loadUpdateCache()
    void (async () => {
      const version = await getCurrentVersion()
      if (cancelled) return
      if (version) setCurrentVersion(version)
      const sameVersion =
        Boolean(cached) && (!version || !cached?.data.current || cached.data.current === version)
      if (cached && sameVersion) {
        // 旧缓存可能写着「可更新至旧版本」，按真实版本重新判定一次。
        setUpdateInfo({
          ...cached.data,
          has_update:
            cached.data.has_update &&
            isNewerVersion(cached.data.latest, version || cached.data.current),
        })
        setUpdateCheckedAt(cached.checkedAt)
      } else {
        setUpdateInfo(null)
        setUpdateCheckedAt(0)
      }
      if (!isAndroidApp()&&(!cached || !sameVersion || Date.now() - cached.checkedAt >= UPDATE_RECHECK_MS)) {
        void runUpdateCheck(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, runUpdateCheck])

  // Android opening unrelated settings never spams update requests or red banners.
  useEffect(()=>{
    if(!open||!isAndroidApp()||tab!=='about'||aboutSection!=='version'||installing)return
    const cache=loadUpdateCache()
    if((!cache||Date.now()-cache.checkedAt>=UPDATE_RECHECK_MS)&&Date.now()-checkedInDialog.current>=UPDATE_RECHECK_MS) {
      void runUpdateCheck(false,true)
    }
  },[open,tab,aboutSection,installing,runUpdateCheck])

  // The native operation belongs to the app, not this dialog. Closing/reopening
  // Settings preserves a true download state; a system installer cancel is retryable.
  useEffect(()=>{
    if(!open||!isAndroidApp())return
    const unsubscribe=watchAndroidUpdateProgress(p=>{
      setInstallProgress(p)
      setInstalling(Boolean(p.active))
      if(p.stage==='failed')setInstallError(p.message||'更新失败，请重试。')
      else if(p.stage!=='idle')setInstallError('')
      if(p.stage==='unavailable'){
        setUpdateInfo(old=>old?{...old,has_update:false,availability:'unavailable',unavailable_reason:p.message}:old)
      }
    })
    const refreshStatus=()=>void getAndroidUpdateStatus()
    refreshStatus()
    window.addEventListener('focus',refreshStatus)
    return ()=>{unsubscribe();window.removeEventListener('focus',refreshStatus)}
  },[open])

  // 存量配置补同步：已经配好回答模型的用户，打开设置时也把「支持识图」的
  // 回答模型补进识图列表。只补缺失项，不覆盖用户已选的识图模型。
  useEffect(() => {
    if (!open) return
    const answer = readyModel(settings, 'answer')
    if (!answer) return
    const next = linkVisionToAnswer(settings, answer)
    if (next !== settings) persist(next)
    // persist 后 settings 会更新一次，linkVisionToAnswer 幂等返回同一引用后停止
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings])

  const installUpdate = async () => {
    if(installInDialog.current||installing||updateChecking)return
    installInDialog.current=true
    setInstalling(true)
    setInstallError('')
    setInstallProgress({ stage: 'checking', message: '正在检查更新…' })
    const report = (progress: UpdateProgress) => {
      // 只消费本次主动更新产生的事件：后台预下载与帮助菜单也会广播同一事件，
      // 混进来会让百分比在两个下载链路之间来回跳。
      if (progress.source && progress.source !== 'manual') return
      setInstallProgress((prev) => isAndroidApp()?progress:mergeInstallProgress(prev, progress))
      if(isAndroidApp()&&typeof progress.active==='boolean')setInstalling(progress.active)
      if (progress.stage === 'failed' && progress.message) {
        setInstallError(progress.message)
      }
    }
    try {
      await installUpdateInApp(updateInfo ?? undefined, report)
      if(isAndroidApp()){
        setInstalling(false)
        // The native watcher already supplied either ready (backgrounded) or installer-opened.
        return
      }
      // Rust 成功返回意味着安装器已经调度，保持「即将退出」状态直到程序关闭。
      setInstallProgress((prev) =>
        prev?.stage === 'launching'
          ? prev
          : { stage: 'launching', message: '安装程序已启动，应用即将退出…' },
      )

    } catch (e) {
      if(isAndroidApp()&&e instanceof UpdateActionError){
        setInstalling(false)
        if(e.code==='permission_required'||e.code==='cancelled'||e.code==='unavailable'){
          const stage=e.code==='permission_required'?'permission-required':e.code==='cancelled'?'cancelled':'unavailable'
          setInstallProgress({stage,message:e.message,error_code:e.code,active:false})
          setInstallError('')
          if(e.code==='unavailable')setUpdateInfo(old=>old?{...old,has_update:false,availability:'unavailable',unavailable_reason:e.message}:old)
          return
        }
        if(e.code==='manifest_changed'){
          setInstallProgress(null);setInstallError('')
          void runUpdateCheck(true)
          return
        }
      }
      const message = errorText(e, '自动更新失败，请稍后重试。')
      if (message.includes('已是最新')) {
        // 缓存里的「有新版本」可能已经过期，立即按真实清单刷新。
        setInstallProgress(null)
        setInstalling(false)
        void runUpdateCheck(true)
        return
      }
      setInstallError(message)
      setInstalling(false)
    } finally { installInDialog.current=false }
  }

  const openCategory = useCallback((next: SettingsTab) => {
    indexScrollTop.current = indexScrollRef.current?.scrollTop ?? indexScrollTop.current
    listScrollTop.current = 0
    setTab(next)
    setConnectionSection('files')
    setAboutSection('version')
    setCompactDetail(true)
    setEditor(null)
    setTest({ kind: 'idle' })
  }, [])

  const navigateBack = useCallback(() => {
    if (syncTarget) { setSyncTarget(null); return }
    if (editor) { setEditor(null); setTest({ kind: 'idle' }); return }
    if (compact && compactDetail && !requestedKind) { setCompactDetail(false); return }
    requestClose()
  }, [syncTarget, editor, compact, compactDetail, requestedKind, requestClose])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Nested detail views close before navigating the settings screen.
      if (pageRef.current?.querySelector('.reward-sheet-scrim')) return // RewardPanel handles Escape.
      const previewClose = pageRef.current?.querySelector<HTMLButtonElement>('.zotero-preview-actions button[title="关闭预览"]')
      if (previewClose) { e.preventDefault(); previewClose.click(); return }
      e.preventDefault()
      navigateBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, navigateBack])

  if (!open) return null

  const formulaSample = sampleImage || FALLBACK_FORMULA
  const current = activeModel(settings, kind)
  const list = settings.models.filter((m) => m.kind === kind)
  const presets = presetsFor(kind)

  const savedForProvider = (preset: ProviderPreset): ModelProfile | undefined => {
    const saved = list.filter(
      (m) =>
        m.baseUrl === normalizeBaseUrl(preset.baseUrl) &&
        preset.models.some((pm) => pm.id === m.model),
    )
    return saved.find((m) => m.id === settings.active[kind]) ?? saved[0]
  }

  const selectedForProvider = (preset: ProviderPreset): ProviderModel => {
    const selectedId =
      selections[preset.id] ??
      savedForProvider(preset)?.model ??
      preset.defaultModel
    return presetModel(preset, selectedId)
  }

  const persist = async (draft: ModelSettings) => {
    if (saving) return false
    setSaving(true)
    let next: ModelSettings
    try {
      next = await saveModelSettings(draft)
    } catch (error) {
      setTest({ kind: 'error', message: errorText(error, '模型配置未能保存') })
      return false
    } finally {
      setSaving(false)
    }
    setSettings(next)
    onSaved?.(next)
    if (!mobile) void syncResearchModel()
    // 识图配置可能随回答模型一起变了：立即推给本地服务，解析新论文时马上生效
    void syncVisionConfig()
    if (next.models.some((model) => model.kind === 'answer' && isModelReady(model))) {
      tourBus.emit('settings:saved')
    }
    return true
  }

  const switchKind = (nextKind: ModelKind) => {
    setKind(nextKind)
    setEditor(null)
    setTest({ kind: 'idle' })
    setSelections({})
  }

  const openPreset = (preset: ProviderPreset, model: ProviderModel) => {
    const existing = settings.models.find(
      (m) =>
        m.kind === kind &&
        m.baseUrl === normalizeBaseUrl(preset.baseUrl) &&
        m.model === model.id,
    )
    setEditor({
      mode: 'preset',
      kind,
      id: existing?.id,
      preset,
      presetModel: model,
      label: existing?.label ?? model.label,
      baseUrl: preset.baseUrl,
      model: model.id,
      apiKey: '',
      provider: preset.id,
      keyUrl: preset.keyUrl,
    })
    setTest({ kind: 'idle' })
  }

  const openCustom = () => {
    setEditor({
      mode: 'custom',
      kind,
      baseUrl: '',
      model: '',
      apiKey: '',
      provider: 'custom',
    })
    setTest({ kind: 'idle' })
  }

  const openEdit = (model: ModelProfile) => {
    setEditor({
      mode: 'edit',
      kind,
      id: model.id,
      label: model.label,
      baseUrl: model.baseUrl,
      model: model.model,
      contextWindowTokens: model.contextWindowTokens,
      apiKey: '',
      provider: model.provider,
      keyUrl: model.keyUrl,
    })
    setTest({ kind: 'idle' })
  }

  const closeEditor = () => {
    setEditor(null)
    setTest({ kind: 'idle' })
  }

  const patchEditor = (patch: Partial<EditorState>) => {
    setEditor((prev) => prev ? {
      ...prev, ...patch,
      ...(patch.baseUrl !== undefined && normalizeBaseUrl(patch.baseUrl) !== normalizeBaseUrl(prev.baseUrl)
        ? { apiKey: '' } : {}),
    } : prev)
    setTest({ kind: 'idle' })
  }

  const original = editor?.id ? settings.models.find((m) => m.id === editor.id) : undefined
  const sameAddress = original && editor && normalizeBaseUrl(editor.baseUrl) === original.baseUrl
  const keepKey = Boolean(sameAddress && original?.apiKey)
  const draft = editor ? draftProfile(editor, original) : null
  const draftReady = !saving && isModelReady(draft) && (editor?.contextWindowTokens === undefined || (Number.isInteger(editor.contextWindowTokens) && editor.contextWindowTokens>=8192 && editor.contextWindowTokens<=262144))
  const draftVision = draft && modelSupportsVision(draft)

  const saveEditor = async () => {
    if (!editor || !draft || !draftReady) return

    const now = Date.now()
    const models = [...settings.models]
    let id = editor.id ?? ''
    // 自定义模型如果恰好是推荐服务商里的同一个模型，自动套用官方名称和取 Key 链接
    const matchedProvider = PRESETS.find(
      (p) =>
        p.kind === editor.kind &&
        p.baseUrl === draft.baseUrl &&
        p.models.some((m) => m.id === draft.model),
    )
    const matchedModel = matchedProvider?.models.find(
      (m) => m.id === draft.model,
    )

    if (editor.mode === 'preset' && editor.preset) {
      const existing = models.find(
        (m) =>
          m.kind === editor.kind &&
          m.baseUrl === draft.baseUrl &&
          m.model === draft.model,
      )
      if (existing) {
        id = existing.id
        models[models.indexOf(existing)] = {
          ...existing,
          apiKey: draft.apiKey,
          contextWindowTokens: draft.contextWindowTokens ?? existing.contextWindowTokens,
          label: editor.presetModel?.label ?? draft.model,
          provider: editor.preset.id,
          keyUrl: editor.preset.keyUrl,
          updatedAt: now,
        }
      } else {
        id = newModelId()
        models.push({
          ...draft,
          id,
          label: editor.presetModel?.label ?? draft.model,
          provider: editor.preset.id,
          keyUrl: editor.preset.keyUrl,
          createdAt: now,
          updatedAt: now,
        })
      }
    } else if (editor.id) {
      const existing = models.find((m) => m.id === editor.id)
      if (existing) {
        // 名称跟模型名一致时，改模型名就顺带更新展示名
        const label = matchedModel
          ? matchedModel.label
          : existing.label === existing.model
            ? draft.model
            : existing.label
        models[models.indexOf(existing)] = {
          ...existing,
          ...draft,
          id: existing.id,
          label,
          provider: matchedProvider?.id ?? existing.provider,
          keyUrl: matchedProvider?.keyUrl ?? existing.keyUrl,
          updatedAt: now,
        }
        id = existing.id
      } else {
        // 编辑过程中那条配置被别处删掉了：按新增处理，避免 active 指向空 id
        id = newModelId()
        models.push({
          ...draft,
          id,
          label: matchedModel?.label ?? draft.model,
          provider: matchedProvider?.id ?? 'custom',
          keyUrl: matchedProvider?.keyUrl,
          createdAt: now,
          updatedAt: now,
        })
      }
    } else {
      const existing = models.find(
        (m) =>
          m.kind === editor.kind &&
          m.baseUrl === draft.baseUrl &&
          m.model === draft.model,
      )
      const label = matchedModel?.label ?? draft.model
      const provider = matchedProvider?.id ?? 'custom'
      const keyUrl = matchedProvider?.keyUrl
      if (existing) {
        id = existing.id
        models[models.indexOf(existing)] = {
          ...existing,
          ...draft,
          id: existing.id,
          label,
          provider,
          keyUrl,
          updatedAt: now,
        }
      } else {
        id = newModelId()
        models.push({
          ...draft,
          id,
          label,
          provider,
          keyUrl,
          createdAt: now,
          updatedAt: now,
        })
      }
    }

    const next: ModelSettings = {
      version: 2,
      models,
      active: { ...settings.active, [editor.kind]: id },
    }
    // 回答模型如果自带识图能力，保存时同步一份到识图角色；
    // 用户已配过识图模型时只把它列进列表，不改当前选择。
    const saved = models.find((m) => m.id === id)
    if (saved?.kind === 'vision' && editor.apiKey.trim()) delete saved.linkedFrom
    const ok = await persist(
      editor.kind === 'answer' && saved
        ? linkVisionToAnswer(next, saved)
        : next,
    )
    if (!ok) return
    // 「保存并使用」是完成动作：保存成功就退出设置，不把用户留在弹窗里。
    // 需要再配另一类模型时，从顶栏齿轮重新打开即可。
    closeEditor()
    requestClose()
  }

  const selectModel = (model: ModelProfile) => {
    if (!isModelReady(model)) {
      openEdit(model)
      return
    }
    setTest({ kind: 'idle' })
    persist({
      version: 2,
      models: settings.models,
      active: { ...settings.active, [kind]: model.id },
    })
  }

  const removeModel = (model: ModelProfile) => {
    if (!window.confirm(`删除「${model.label}」的本机配置？此操作不会修改环境变量。`)) {
      return
    }
    const models = settings.models.filter((m) => m.id !== model.id)
    const active = { ...settings.active }
    if (active[model.kind] === model.id) {
      active[model.kind] = models.find((m) => m.kind === model.kind)?.id ?? ''
    }
    setTest({ kind: 'idle' })
    persist({ version: 2, models, active })
    if (editor?.id === model.id) closeEditor()
  }

  const testModel = async (model: ModelProfile) => {
    if (!isModelReady(model)) return
    setTest({ kind: 'testing' })
    try {
      const config = toPayload(model)
      if (model.kind === 'vision') {
        let image = ''
        try {
          image = await fetchImageBase64(formulaSample)
        } catch {
          image = ''
        }
        if (image) {
          const data = await postJson('/api/formula', {
            config,
            image_base64: image,
          })
          setTest({
            kind: 'ok',
            ms: Number(data.ms) || 0,
            latex: String(data.latex || ''),
            vision: true,
            fallback: false,
          })
          return
        }
      }
      const data = await postJson('/api/ping', { config })
      setTest({
        kind: 'ok',
        ms: Number(data.ms) || 0,
        vision: model.kind === 'vision',
        fallback: model.kind === 'vision',
      })
    } catch (e) {
      setTest({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const pageEntry = SETTINGS_ENTRIES.find(entry => entry.id === tab) ?? SETTINGS_ENTRIES[0]
  const pageTitle = pageEntry.label
  const pageHint = tab === 'storage' && mobile ? '查看本机保存的离线文献与空间占用，管理已下载的副本。' : pageEntry.hint

  return (
    <div
      ref={pageRef}
      className={`settings-page${closing ? ' is-closing' : ''}`}
      data-layout={layout}
      data-compact-detail={compactDetail}
      data-mobile-shell={mobile}
      role="dialog"
      aria-modal
      aria-label="设置"
    >
      <div className="settings-page-shell" inert={Boolean(syncTarget)}>
        {compact && !compactDetail ? (
          <section className="settings-compact-index" aria-label="设置首页">
            <header className="settings-compact-bar">
              <button type="button" className="settings-compact-back" onClick={requestClose}
                aria-label="返回主界面"><IconBack /><span>返回</span></button>
              <h1>设置</h1>
              <span className="settings-compact-bar-spacer" aria-hidden="true" />
            </header>
            <div className="settings-index-scroll" ref={indexScrollRef}>
              <div className="settings-index-content">
                {SETTINGS_SECTIONS.map(section => {
                  const rows = section.entries.filter(entry => !mobile || !entry.desktopOnly)
                  if (!rows.length) return null
                  return <section className="settings-index-section" key={section.title}>
                    <h2>{section.title}</h2>
                    <div className="settings-index-group">
                      {rows.map(entry => <button type="button" className="settings-index-row"
                        key={entry.id} data-category={entry.id} onClick={() => openCategory(entry.id)}>
                        <span className="settings-index-icon" data-tone={entry.tone}><entry.icon size={20} strokeWidth={1.8} aria-hidden="true" /></span>
                        <span className="settings-index-copy">
                          <b>{entry.label}</b>
                          <small>{mobile && entry.mobileSubtitle ? entry.mobileSubtitle : entry.subtitle}</small>
                        </span>
                        <span className="settings-index-chevron" aria-hidden="true"><IconChevron /></span>
                      </button>)}
                    </div>
                  </section>
                })}
                <p className="settings-index-version">Paperead · v{currentVersion || updateInfo?.current || '—'}</p>
              </div>
            </div>
          </section>
        ) : <>
        {!compact && <aside className="settings-sidebar">
          <div className="library-brand">
            <button
              className="icon-btn settings-mobile-back"
              onClick={requestClose}
              title="返回主界面"
              aria-label="返回主界面"
            >
              <IconBack />
            </button>
            <span className="brand-name">设置</span>
          </div>
          <nav className="library-nav settings-grouped-nav" aria-label="设置分类">
            {SETTINGS_SECTIONS.map(section => {
              const rows = section.entries.filter(entry => !mobile || !entry.desktopOnly)
              if (!rows.length) return null
              return <div className="settings-nav-group" key={section.title}>
                <h2>{section.title}</h2>
                {rows.map(entry => <button key={entry.id} className="library-nav-item" data-category={entry.id}
                  data-active={tab === entry.id} aria-current={tab === entry.id ? 'page' : undefined}
                  title={mobile && entry.mobileSubtitle ? entry.mobileSubtitle : entry.subtitle}
                  onClick={() => openCategory(entry.id)}>
                  <entry.icon size={18} strokeWidth={1.8} aria-hidden="true" />
                  <span>{entry.label}</span>
                </button>)}
              </div>
            })}
          </nav>
          <div className="settings-sidebar-foot">
            <span className="settings-nav-version">
              v{currentVersion || updateInfo?.current || '—'}
            </span>
          </div>
        </aside>}

        <main className="settings-main" ref={mainRef} data-settings-tab={tab} data-model-editor={Boolean(editor)}>
          {compact ? <header className="settings-compact-bar">
            <button type="button" className="settings-compact-back" onClick={navigateBack}
              aria-label={editor ? '返回模型列表' : requestedKind ? '返回阅读' : '返回设置首页'}>
              <IconBack /><span>{editor ? '模型' : requestedKind ? '阅读' : '设置'}</span>
            </button>
            <h1>{editor ? editor.mode === 'custom' ? `自定义${KIND_LABEL[editor.kind]}` :
              editor.mode === 'preset' ? '添加模型' : '编辑模型' : pageTitle}</h1>
            <span className="settings-compact-bar-spacer" aria-hidden="true" />
          </header> : <header className="settings-main-head">
            <div>
              <h1>{pageTitle}</h1>
              <p>{pageHint}</p>
            </div>
            <button
              className="icon-btn settings-desktop-back"
              onClick={requestClose}
              title="返回主界面"
              aria-label="返回主界面"
            >
              <IconBack />
            </button>
          </header>}
            {tab === 'models' ? (
              <>
                {(!compact || !editor) && <div className="model-tabs" role="tablist" aria-label="模型类型">
          {(['answer', 'vision'] as const).map((k) => (
            <button
              key={k}
              className="model-tab"
              role="tab"
              aria-selected={kind === k}
              data-active={kind === k}
              onClick={() => switchKind(k)}
            >
              <b>{KIND_LABEL[k]}</b>
              <span>{k === 'answer' ? '问答 · 翻译 · 导读' : '图片 · 公式识别'}</span>
            </button>
          ))}
        </div>}

        <div className="modal-body" ref={bodyRef} onScroll={event => { if (!editor) listScrollTop.current = event.currentTarget.scrollTop }}>
          {editor ? (
            <div className="model-editor">
              {!compact && <button className="back-link" onClick={closeEditor}>
                <IconBack /> 返回模型列表
              </button>}

              <div className="editor-head">
                <div>
                  <h3>
                    {editor.mode === 'custom'
                      ? `自定义${KIND_LABEL[editor.kind]}`
                      : editor.mode === 'preset'
                        ? `添加 ${editor.preset?.label ?? ''} 模型`
                        : `编辑${KIND_LABEL[editor.kind]}`}
                  </h3>
                  <p>{KIND_HINT[editor.kind]}</p>
                </div>
                {editor.keyUrl && (
                  <a
                    className="btn small key-link"
                    href={editor.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    去官网获取 API Key ↗
                  </a>
                )}
              </div>

              {editor.mode === 'preset' && editor.preset ? (
                <div className="preset-summary">
                  <div>
                    <span>服务商</span>
                    <b>{editor.preset.provider}</b>
                  </div>
                  <div>
                    <span>模型</span>
                    <b>{editor.presetModel?.label ?? editor.model}</b>
                  </div>
                  <div>
                    <span>接口地址</span>
                    <code>{editor.baseUrl}</code>
                  </div>
                  <div>
                    <span>模型名</span>
                    <code>{editor.model}</code>
                  </div>
                  <p>{keepKey ? '已保存这个模型的配置。' : '填入 API Key 即可使用。'}</p>
                </div>
              ) : (
                <>
                  <label className="field-label" htmlFor="base">
                    接口地址
                  </label>
                  <input
                    id="base"
                    className="input"
                    value={editor.baseUrl}
                    onChange={(e) => patchEditor({ baseUrl: e.target.value })}
                    placeholder="https://api.deepseek.com/v1"
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <div className="base-chips">
                    {BASE_URL_OPTIONS.map((option) => (
                      <button
                        key={option.url}
                        type="button"
                        className="base-chip"
                        data-active={normalizeBaseUrl(editor.baseUrl) === option.url}
                        onClick={() => patchEditor({ baseUrl: option.url })}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>

                  <label className="field-label" htmlFor="model">
                    模型名
                  </label>
                  <input
                    id="model"
                    className="input"
                    value={editor.model}
                    onChange={(e) => patchEditor({ model: e.target.value })}
                    placeholder={editor.kind === 'vision' ? 'qwen3-vl-plus' : 'deepseek-flash'}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <p className="hint">
                    自定义模型只需要填接口地址、模型名和 API Key 三项，其他参数用默认值。
                  </p>
                </>
              )}

              {editor.kind === 'answer' && <div className="reader-context-window-field">
                <label className="field-label" htmlFor="context-window">上下文窗口（Token · 可选）</label>
                <input id="context-window" className="input" type="number" min={8192} max={262144} step={1024}
                  value={editor.contextWindowTokens ?? ''} placeholder="32768（未知时保守估算）"
                  onChange={event => patchEditor({contextWindowTokens:event.target.value ? Number(event.target.value) : undefined})}/>
                <p className="hint">请填写服务商公布的模型上下文上限；留空按 32k 估算。实际可用长度仍以服务商为准。</p>
              </div>}
              <label className="field-label" htmlFor="key">
                API Key
              </label>
              {original?.apiKey && (
                <p className="hint" id="key-status">
                  {keepKey ? keyStatus(original, mobile) : '接口地址已更改，请为新地址输入密钥。'}
                </p>
              )}
              <input
                id="key"
                className="input"
                type="password"
                value={editor.apiKey}
                onChange={(e) => patchEditor({ apiKey: e.target.value })}
                placeholder={keepKey ? '留空保留原密钥，输入新密钥可替换' : '粘贴你的 API Key'}
                aria-describedby={original?.apiKey ? 'key-status' : undefined}
                spellCheck={false}
                autoComplete="new-password"
              />
              <p className="hint">
                {keepKey && '留空时测试和保存都会使用原密钥。'}
                {mobile ? '新密钥保存在本机。' : '输入的新密钥会保存在本机配置文件中。'}
              </p>

              {editor.kind === 'vision' && (
                <div className="vision-sample">
                  <img src={formulaSample} alt="示例公式" />
                  <span>
                    测试会用这张公式图验证识图能力。论文里的公式默认保留为截图；
                    配好识图模型后，解析新论文或重新打开旧论文时会自动转成 LaTeX。
                  </span>
                </div>
              )}

              {editor.kind === 'answer' && draftVision && (
                <p className="hint">
                  这个回答模型也支持识图：保存后会同步到「识图模型」。如果你已经配置过识图模型，
                  当前选择不会被改变，这条配置仍会出现在识图列表里供你切换。
                </p>
              )}

              <TestBox test={test} />
            </div>
          ) : (
            <>
              <div className="model-active">
                <div className="model-active-head">
                  <span>当前使用</span>
                  {current && (
                    <span
                      className="model-state"
                      data-ready={isModelReady(current)}
                    >
                      {isModelReady(current) ? '已配置' : '待补全'}
                    </span>
                  )}
                </div>
                {current ? (
                  <div className="model-active-body">
                    <div className="model-active-main">
                      <b>{current.label}</b>
                      <span>
                        {providerName(current)} · <code>{current.model}</code>
                      </span>
                      <span className="model-key">
                        {keyStatus(current, mobile)}
                      </span>
                    </div>
                    <div className="model-active-actions">
                      <button
                        className="btn small"
                        onClick={() => testModel(current)}
                        disabled={!isModelReady(current) || test.kind === 'testing'}
                      >
                        测试
                      </button>
                      <button className="btn small" onClick={() => openEdit(current)}>
                        编辑
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="model-empty">
                    还没有选择{KIND_LABEL[kind]}。从下面挑一个推荐服务商，或者添加自定义模型。
                  </p>
                )}
                {test.kind !== 'idle' && <TestBox test={test} />}
              </div>

              <section className="model-section" data-model-section="saved">
                <div className="section-head">
                  <h3>我的模型</h3>
                  <button className="btn small" onClick={openCustom}>
                    <IconPlus /> 自定义模型
                  </button>
                </div>
                {list.length === 0 ? (
                  <p className="model-empty">
                    还没有添加{KIND_LABEL[kind]}。添加后可以在对话框里随时切换。
                  </p>
                ) : (
                  <div className="model-list">
                    {list.map((model) => {
                      const active = settings.active[kind]
                        ? settings.active[kind] === model.id
                        : current?.id === model.id
                      return (
                        <div
                          className="model-row"
                          key={model.id}
                          data-active={active}
                        >
                          <button
                            className="model-pick"
                            onClick={() => selectModel(model)}
                            title={isModelReady(model) ? '设为当前模型' : '补全 API Key'}
                          >
                            <span className="model-dot" />
                            <span className="model-info">
                              <b>
                                {model.label}
                                {model.linkedFrom === 'answer' && (
                                  <em className="model-synced">随回答模型同步</em>
                                )}
                                {!isModelReady(model) && (
                                  <em className="model-bad">缺 Key</em>
                                )}
                              </b>
                              <span>
                                {providerName(model)} · <code>{model.model}</code>
                                {' · '}{keyStatus(model, mobile)}
                              </span>
                            </span>
                          </button>
                          <div className="model-row-actions">
                            {model.keyUrl && (
                              <a
                                className="icon-link"
                                href={model.keyUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="获取 API Key"
                              >
                                ↗
                              </a>
                            )}
                            <button className="link-btn" onClick={() => openEdit(model)}>
                              编辑
                            </button>
                            <button
                              className="link-btn danger"
                              onClick={() => removeModel(model)}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              <details className="model-section settings-disclosure settings-provider-list" data-model-section="presets" open={list.length === 0}>
                <summary><span><b>推荐服务商</b><small>选择服务商和模型，添加 API Key</small></span><ChevronDown size={18} strokeWidth={1.7} /></summary>
                <div className="preset-grid">
                  {presets.map((preset) => {
                    const saved = savedForProvider(preset)
                    const selected = selectedForProvider(preset)
                    const savedCount = list.filter(
                      (m) =>
                        m.baseUrl === normalizeBaseUrl(preset.baseUrl) &&
                        preset.models.some((pm) => pm.id === m.model),
                    ).length
                    return (
                      <article
                        className="preset-card"
                        key={preset.id}
                        data-recommended={preset.recommended ? 'true' : undefined}
                      >
                        <div className="preset-top">
                          <div>
                            <b>{preset.label}</b>
                            <span className="preset-provider">{preset.provider}</span>
                          </div>
                          <div className="preset-tags">
                            {preset.recommended && <span className="preset-tag">推荐</span>}
                            {savedCount > 0 && (
                              <span className="preset-tag is-ready">
                                已配置{savedCount > 1 ? ` ${savedCount}` : ''}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="preset-select-row">
                          <select
                            className="preset-select"
                            value={selected.id}
                            aria-label={`选择${preset.label}模型`}
                            onChange={(e) =>
                              setSelections((prev) => ({
                                ...prev,
                                [preset.id]: e.target.value,
                              }))
                            }
                          >
                            {preset.models.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                          <code className="preset-model">{selected.id}</code>
                        </div>

                        <p>{selected.note || preset.note}</p>
                        {preset.modelIdHint && (
                          <p className="preset-id-hint">{preset.modelIdHint}</p>
                        )}
                        <div className="preset-actions">
                          <button
                            className="btn small"
                            onClick={() => openPreset(preset, selected)}
                          >
                            {saved?.model === selected.id ? '编辑 Key' : '使用'}
                          </button>
                          <a
                            className="btn small ghost key-link"
                            href={preset.keyUrl}
                            target="_blank"
                            rel="noreferrer"
                            title={`打开${preset.provider} API Key 页面`}
                          >
                            获取 API Key ↗
                          </a>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </details>
            </>
          )}
        </div>
        {editor && (
          <div className="settings-editor-actions">
            <button className="btn" onClick={closeEditor}>
              取消
            </button>
            <button
              className="btn"
              onClick={() => draft && void testModel(draft)}
              disabled={!draftReady || test.kind === 'testing'}
            >
              测试连接
            </button>
            <button className="btn primary" onClick={saveEditor} disabled={!draftReady}>
              {saving ? '正在保存…' : '保存并使用'}
            </button>
          </div>
        )}
      </>
    ) : tab === 'reading' ? (
      <ReadingPanel />
    ) : tab === 'scholar' ? (
      <ScholarConfigPanel />
    ) : tab === 'review' ? (
      <ReviewTemplatePanel />
    ) : tab === 'sync' ? (
      <>
        <SettingsSubnav<ConnectionSection> label="同步与连接方式" value={connectionSection} onChange={setConnectionSection}
          options={[{ id: 'files', label: '文献同步' }, { id: 'connection', label: mobile ? '服务器连接' : '浏览器插件' }]} />
        {connectionSection === 'files' ? <FileSyncSettingsPanel onOpen={setSyncTarget} mobile={mobile} /> :
          mobile ? <MobileServerPanel /> : <PluginSettingsPanel />}
      </>
    ) : tab === 'storage' ? (
      <div className="modal-body settings-general settings-storage" ref={bodyRef}>
        {mobile ? <div className="general-section"><OfflineLibraryPanel /></div> :
          <>
            <div className="general-section"><StoragePathPanel /></div>
            <AdvancedRuntime />
          </>}
      </div>
    ) : (
      <>
        <SettingsSubnav<AboutSection> label="关于与支持" value={aboutSection} onChange={setAboutSection}
          options={[{ id: 'version', label: '版本更新' }, { id: 'feedback', label: '问题反馈' }, { id: 'support', label: '支持开发者' }]} />
        {aboutSection === 'feedback' ? <FeedbackPanel /> : aboutSection === 'support' ? <RewardPanel /> :
        <div className="modal-body settings-general settings-about" ref={bodyRef}>
          <div className="general-section">
          <div className="modal-body update-panel">
            <section className="update-current">
              <div className="update-current-info">
                <span className="update-label">当前版本</span>
                <div className="update-current-line">
                  <b className="update-version">
                    v{currentVersion || updateInfo?.current || '—'}
                  </b>
                  {updateChecking ? (
                    <span className="update-status is-muted">检查中…</span>
                  ) : updateError ? (
                    <span className={isAndroidApp()?"update-status is-muted":"update-status is-warn"}>{isAndroidApp()?"检查未完成":"检查失败"}</span>
                  ) : updateInfo?.has_update ? (
                    <span className="update-status is-new">
                      可更新至 v{updateInfo.latest}
                    </span>
                  ) : updateInfo?.availability==='unavailable' ? (
                    <span className="update-status is-muted">暂无可用安全更新</span>
                  ) : quietUpdateFailure ? (
                    <span className="update-status is-muted">暂未获取更新</span>
                  ) : updateInfo ? (
                    <span className="update-status is-latest">
                      <IconCheck /> 已是最新版本
                    </span>
                  ) : (
                    <span className="update-status is-muted">尚未检查</span>
                  )}
                </div>
                <span className="update-time">
                  上次检查：{formatCheckTime(updateCheckedAt)}
                  {updateInfo?.cached ? ' · 当天缓存' : ''}
                </span>
              </div>
              <button
                className="btn update-check-btn"
                onClick={() => void runUpdateCheck(true)}
                disabled={updateChecking||installing}
              >
                {updateChecking ? '检查中…' : updateError&&isAndroidApp()?'重试检查':'检查更新'}
              </button>
            </section>

            {updateError && (
              <div className="update-error">
                {updateError}
                {!isAndroidApp()&&<><br />请检查网络后重试，或打开官网查看。</>}
              </div>
            )}

            {updateInfo?.availability==='unavailable'&&<div className="update-notice">{updateInfo.unavailable_reason||'暂无可用安全更新。'}</div>}
            {quietUpdateFailure&&!updateError&&<div className="update-notice">未能连接更新服务，可稍后自动重试，或点击「检查更新」。</div>}
            {installing&&!updateInfo?.has_update&&<div className="update-notice">
              {installHintText(installProgress,true)}
              <button className="btn" onClick={()=>void cancelApkUpdate().catch(e=>setInstallError(errorText(e,'无法取消，请稍候。')))} disabled={installProgress?.stage==='cancelling'}>取消下载</button>
            </div>}
            {updateInfo?.has_update && !updateError && (
              <section className="update-release">
                <div className="update-release-head">
                  <b>v{updateInfo.latest}</b>
                  {updateInfo.pub_date && (
                    <span>{updateInfo.pub_date.slice(0, 10)}</span>
                  )}
                </div>
                {updateInfo.notes && (
                  <div className="update-notes-card">
                    <div className="update-notes-head">更新内容</div>
                    <ul className="update-notes-list">
                      {parseUpdateNotes(updateInfo.notes).map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="update-release-actions">
                  {canInstallInApp() ? (
                    <button
                      className="btn primary"
                      onClick={() => void installUpdate()}
                      disabled={installing||updateChecking}
                    >
                      {installing ? installButtonText(installProgress, isAndroidApp()) :
                        isAndroidApp()&&installProgress?.stage==='permission-required'?'重试更新':
                        isAndroidApp()&&installProgress?.stage==='installer-opened'?'重新打开安装器':
                        isAndroidApp()&&installProgress?.stage==='ready'?'安装更新':
                        installError?'重试更新':`立即更新到 v${updateInfo.latest}`}
                    </button>
                  ) : (
                    <a
                      className="btn primary"
                      href={updateInfo.url || updateInfo.release_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      下载安装包 ↗
                    </a>
                  )}
                  {canInstallInApp() && !installing && (
                    <a
                      className="update-alt-link"
                      href={isAndroidApp()?updateInfo.release_url:(updateInfo.url || updateInfo.release_url)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {isAndroidApp()?'官网下载':'手动下载'}
                    </a>
                  )}
                </div>
                {installing && (
                  <div className="update-install">
                    {installProgress?.stage === 'downloading' ? (
                      <div
                        className="update-progress"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={installProgress.percent ?? 0}
                      >
                        <span
                          style={{
                            // total 未知时给一个最小可见宽度，避免进度条整条消失又出现。
                            width: `${Math.max(
                              installProgress.percent ?? 0,
                              installProgress.total ? 0 : 4,
                            )}%`,
                          }}
                        />
                      </div>
                    ) : null}
                    <p className="update-install-hint">{installHintText(installProgress,isAndroidApp())}</p>
                    {isAndroidApp()&&<button className="btn" disabled={installProgress?.stage==='cancelling'}
                        onClick={()=>void cancelApkUpdate().catch(e=>setInstallError(errorText(e,'无法取消，请稍候。')))}>取消下载</button>}
                  </div>
                )}
                {isAndroidApp()&&!installing&&installProgress?.stage==='permission-required'&&(
                  <div className="update-notice"><span>{installProgress.permission_granted?'权限已开启，可以重试。':'需要允许 Paperead 安装未知应用，返回后点击重试。'}</span>
                    {!installProgress.permission_granted&&<button className="btn" onClick={()=>void openApkInstallSettings().catch(e=>setInstallError(errorText(e,'请前往系统设置授权。')))}>去授权</button>}
                  </div>)}
                {isAndroidApp()&&!installing&&['cancelled','installer-opened','ready'].includes(installProgress?.stage||'')&&
                  <div className="update-notice">{installProgress?.message}</div>}
                {installError && (<div className="update-error">{installError}</div>)}
              </section>
            )}

            <p className="update-meta">
              <span>应用每天自动检查一次</span>
              <span aria-hidden="true">·</span>
              <span>
                {canInstallInApp()
                  ? isAndroidApp()
                    ? '安卓版支持应用内更新'
                    : '桌面版支持应用内更新'
                  : '浏览器版需手动下载安装包'}
              </span>
              <a
                href={
                  updateInfo?.release_url ||
                  'https://paperead.cn/'
                }
                target="_blank"
                rel="noreferrer"
              >
                打开发布页 ↗
              </a>
            </p>
          </div>
        </div>


        </div>}
      </>
    )}
        </main>
        </>}
      </div>
      <FileSyncDialog
        open={Boolean(syncTarget)}
        initialTarget={syncTarget ?? 'zotero'}
        onClose={() => setSyncTarget(null)}
        onCloudBrowse={requestClose}
        onSynced={() => onLibraryChanged?.()}
      />
    </div>
  )
}

/** 设置 → 文献检索：Semantic Scholar / CORE 检索需要的 API Key。 */
function ScholarKeyCard({
  title,
  description,
  inputId,
  value,
  placeholder,
  hasSaved,
  hasEnv,
  clear,
  onChange,
  onClear,
  link,
  linkLabel,
  envVar,
}: {
  title: string
  description: string
  inputId: string
  value: string
  placeholder: string
  hasSaved: boolean
  hasEnv: boolean
  clear: boolean
  onChange: (value: string) => void
  onClear: () => void
  link: string
  linkLabel: string
  envVar: string
}) {
  const configured = hasSaved || hasEnv
  return (
    <section className="scholar-card">
      <header className="scholar-card-head">
        <div className="scholar-card-title">
          <h3>{title}</h3>
          <span className="scholar-badge" data-ready={configured}>
            {hasSaved ? '已配置 · 本机配置' : hasEnv ? '已配置 · 环境变量' : '未配置'}
          </span>
        </div>
        <a
          className="btn small key-link"
          href={link}
          target="_blank"
          rel="noreferrer"
        >
          {linkLabel} ↗
        </a>
      </header>
      <p className="scholar-card-desc">{description}</p>
      <label className="field-label" htmlFor={inputId}>
        API Key
      </label>
      <div className="input-row">
        <input
          id={inputId}
          className="input"
          type="password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={clear ? '保存后清除本机密钥' : configured ? '留空保留，输入新密钥可替换' : placeholder}
          spellCheck={false}
          autoComplete="new-password"
        />
        {hasSaved && !value && (
          <button className="ghost-btn" onClick={onClear}>
            {clear ? '撤销清除' : '清除本机密钥'}
          </button>
        )}
      </div>
      <p className="hint">
        本机配置优先。没有本机密钥时使用环境变量 <code>{envVar}</code>。
      </p>
    </section>
  )
}

function ScholarConfigPanel() {
  const [current, setCurrent] = useState(loadScholarSettings)
  const [key, setKey] = useState('')
  const [s2Key, setS2Key] = useState('')
  const [clear, setClear] = useState(false)
  const [clearS2, setClearS2] = useState(false)
  const [envKeys, setEnvKeys] = useState({ core: false, s2: false })
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    void fetch('/api/config/scholar').then((r) => r.json()).then((data) =>
      setEnvKeys({ core: !!data.core?.environment, s2: !!data.s2?.environment }),
    ).catch(() => undefined)
  }, [])

  const save = () => {
    const next = {
      coreApiKey: key.trim() || (clear ? '' : current.coreApiKey),
      s2ApiKey: s2Key.trim() || (clearS2 ? '' : current.s2ApiKey),
    }
    saveScholarSettings(next)
    setCurrent(next)
    setKey('')
    setS2Key('')
    setClear(false)
    setClearS2(false)
    setSaved(true)
    window.setTimeout(() => setSaved(false), 2400)
  }

  return (
    <div className="modal-body scholar-config">
      <p className="scholar-intro">
        这里配置的是文献检索的数据源密钥；不填也能使用免 Key 的来源，填写后额度更高、结果更稳定。
      </p>
      <ScholarKeyCard
        title="Semantic Scholar"
        description="提供全学科检索与开放获取 PDF，不填也能用；配置 Key 后额度更高、检索更稳定。"
        inputId="s2-api-key"
        value={s2Key}
        placeholder="粘贴 Semantic Scholar API Key（可选）"
        hasSaved={!!current.s2ApiKey}
        hasEnv={envKeys.s2}
        clear={clearS2}
        onChange={(value) => { setS2Key(value); setClearS2(false); setSaved(false) }}
        onClear={() => { setClearS2(!clearS2); setSaved(false) }}
        link="https://www.semanticscholar.org/product/api"
        linkLabel="去申请 API Key"
        envVar="PAPEREAD_S2_API_KEY"
      />
      <ScholarKeyCard
        title="CORE"
        description="聚合开放获取论文的全文与元数据。配置密钥后，文献检索会启用 CORE 数据源。"
        inputId="core-api-key"
        value={key}
        placeholder="粘贴 CORE API Key"
        hasSaved={!!current.coreApiKey}
        hasEnv={envKeys.core}
        clear={clear}
        onChange={(value) => { setKey(value); setClear(false); setSaved(false) }}
        onClear={() => { setClear(!clear); setSaved(false) }}
        link="https://core.ac.uk/services/api"
        linkLabel="去 CORE 申请 API Key"
        envVar="PAPEREAD_CORE_API_KEY"
      />
      <div className="scholar-config-actions">
        <button className="btn primary" onClick={save}>
          保存设置
        </button>
        {saved && <span className="scholar-saved">已保存，回到检索页即可生效</span>}
      </div>
    </div>
  )
}

const FONT_STEPS = [
  { value: 0.9, label: '小' },
  { value: 1, label: '标准' },
  { value: 1.08, label: '稍大' },
  { value: 1.16, label: '大' },
  { value: 1.25, label: '特大' },
]

function FontSizeStepper({
  title,
  hint,
  value,
  onChange,
}: {
  title: string
  hint: string
  value: number
  onChange: (value: number) => void
}) {
  const active = FONT_STEPS.reduce(
    (best, step, index) =>
      Math.abs(step.value - value) < Math.abs(FONT_STEPS[best].value - value)
        ? index
        : best,
    0,
  )
  const step = FONT_STEPS[active]
  return (
    <div className="reading-row">
      <div className="reading-row-label">
        <b>{title}</b>
        <span>{hint}</span>
      </div>
      <div className="reading-stepper">
        <button
          type="button"
          aria-label={`调小${title}`}
          disabled={active === 0}
          onClick={() => onChange(FONT_STEPS[Math.max(0, active - 1)].value)}
        >
          −
        </button>
        <span>
          {step.label}
          <em>{Math.round(value * 100)}%</em>
        </span>
        <button
          type="button"
          aria-label={`调大${title}`}
          disabled={active === FONT_STEPS.length - 1}
          onClick={() =>
            onChange(FONT_STEPS[Math.min(FONT_STEPS.length - 1, active + 1)].value)
          }
        >
          ＋
        </button>
      </div>
    </div>
  )
}

const READING_MODES: { value: ViewMode; label: string }[] = [
  { value: 'bilingual', label: '双语对照' },
  { value: 'zh', label: '仅译文' },
  { value: 'en', label: '仅原文' },
]

interface ReadingPreviewSample {
  sourceLabel: string
  source: string
  targetLabel: string
  target: string
}

/**
 * 字体与字号预览按目标译文语种切换：默认演示「英语 → 目标语言」；
 * 目标语种为 English 时反向演示「中文 → English」，避免两行都是英语。
 */
function readingPreviewSample(langKey: string): ReadingPreviewSample {
  const targetLabel = langLabel(langKey)
  if (langKey === 'en') {
    return {
      sourceLabel: '中文',
      source: '原文段落会与译文逐段对照显示。',
      targetLabel,
      target: 'The translation is shown beside the source paragraph.',
    }
  }
  const targets: Record<string, string> = {
    'zh-Hans': '中文译文会与原文按同一段落对照显示。',
    'zh-Hant': '中文譯文會與原文按同一段落對照顯示。',
    ja: '翻訳は原文と同じ段落に並べて表示されます。',
    ko: '번역문은 원문과 같은 단락에 나란히 표시됩니다.',
    fr: "La traduction s'affiche en regard du paragraphe original.",
    de: 'Die Übersetzung wird neben dem Originalabsatz angezeigt.',
    es: 'La traducción se muestra junto al párrafo original.',
    ru: 'Перевод отображается рядом с исходным абзацем.',
  }
  return {
    sourceLabel: 'English',
    source: 'The quick brown fox jumps over the lazy dog.',
    targetLabel,
    target: targets[langKey] ?? targets['zh-Hans'],
  }
}

/** 设置 → 阅读界面：译文语言、正文字体、原文/译文字号、默认阅读模式与自动阅读重点。 */
function ReadingPanel() {
  const [targetLang, setTargetLang] = useState(loadTargetLang)
  const [autoTranslate, setAutoTranslate] = useState(loadAutoTranslate)
  const [readerFonts, setReaderFonts] = useState<ReaderFontPair>(loadReaderFonts)
  const [fonts, setFonts] = useState<ReadingFonts>(loadReadingFonts)
  const [mode, setMode] = useState<ViewMode>(loadDefaultReadingMode)
  const [enabled, setEnabled] = useState(loadAutoHighlights)

  useEffect(() => {
    const sync = () => setTargetLang(loadTargetLang())
    window.addEventListener('paperead:translation-changed', sync)
    return () => window.removeEventListener('paperead:translation-changed', sync)
  }, [])

  const sample = readingPreviewSample(targetLang)

  const changeFonts = (patch: Partial<ReadingFonts>) => {
    const next = { ...fonts, ...patch }
    setFonts(next)
    saveReadingFonts(next)
  }

  const changeReaderFont = (side: keyof ReaderFontPair, key: string) => {
    const next = { ...readerFonts, [side]: key }
    setReaderFonts(next)
    saveReaderFonts(next)
  }

  return (
    <div className="modal-body settings-reading">
      <section className="reading-card">
        <header className="reading-card-head">
          <div>
            <h3>默认阅读方式</h3>
            <p>新打开一篇论文时默认显示的阅读模式。</p>
          </div>
        </header>
        <div className="reading-row">
          <div className="reading-row-label">
            <b>打开论文时</b>
            <span>没有译文的论文会自动按原文显示。</span>
          </div>
          <div className="reading-segment" role="radiogroup" aria-label="默认阅读模式">
            {READING_MODES.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={mode === option.value}
                data-active={mode === option.value}
                onClick={() => {
                  setMode(option.value)
                  saveDefaultReadingMode(option.value)
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <p className="reading-note">
          阅读页顶栏仍可随时切换，这里只决定初始状态。
        </p>
      </section>

      <section className="reading-card">
        <header className="reading-card-head">
          <div>
            <h3>翻译设置</h3>
            <p>外文论文翻译成这里选择的语言；原文与目标译文语种一致时不会自动翻译。</p>
          </div>
          <span className="reading-badge">即时生效</span>
        </header>

        <div className="reading-row">
          <div className="reading-row-label">
            <b>目标译文语种</b>
            <span>外文论文翻译成这里选择的语言；问答、导读和脉络仍用中文。正文字体与字号的预览会跟随切换。</span>
          </div>
          <select
            id="target-lang"
            className="input reading-select"
            value={targetLang}
            onChange={(event) => {
              setTargetLang(event.target.value)
              saveTargetLang(event.target.value)
            }}
          >
            {TRANSLATION_LANGS.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="reading-row">
          <div className="reading-row-label">
            <b>打开论文自动翻译</b>
            <span>
              原文与目标语种一致时不翻译；不一致时打开论文自动翻译当前页和下一页。关闭后所有论文都不再自动翻译。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoTranslate}
            className="switch"
            data-on={autoTranslate}
            onClick={() => {
              const next = !autoTranslate
              setAutoTranslate(next)
              saveAutoTranslate(next)
            }}
            title={autoTranslate ? '关闭自动翻译' : '开启自动翻译'}
          >
            <i />
          </button>
        </div>

        <p className="reading-note">
          切换目标语种后，已翻译论文会在下次打开时按新语言重新翻译；原文、高亮和笔记不受影响。只对当前这台机器生效。
        </p>
      </section>

      <section className="reading-card">
        <header className="reading-card-head">
          <div>
            <h3>字体与字号</h3>
            <p>调整重排阅读中的原文与译文排版；原版 PDF 不改变。</p>
          </div>
          <span className="reading-badge">即时生效</span>
        </header>
        <div className="reading-row">
          <div className="reading-row-label">
            <b>原文字体</b>
            <span>作用于原文段落：英文与数字使用所选西文字体，中文自动回退宋体。</span>
          </div>
          <select
            id="reader-font-source"
            className="input reading-select"
            value={readerFonts.source}
            title={READER_FONTS.find((font) => font.key === readerFonts.source)?.label}
            onChange={(event) => changeReaderFont('source', event.target.value)}
          >
            {READER_FONTS.map((font) => (
              <option key={font.key} value={font.key}>
                {font.label}
              </option>
            ))}
          </select>
        </div>
        <div className="reading-row">
          <div className="reading-row-label">
            <b>译文字体</b>
            <span>作用于译文段落，可与原文选择不同字体；中文同样默认宋体。</span>
          </div>
          <select
            id="reader-font-target"
            className="input reading-select"
            value={readerFonts.target}
            title={READER_FONTS.find((font) => font.key === readerFonts.target)?.label}
            onChange={(event) => changeReaderFont('target', event.target.value)}
          >
            {READER_FONTS.map((font) => (
              <option key={font.key} value={font.key}>
                {font.label}
              </option>
            ))}
          </select>
        </div>
        <FontSizeStepper
          title="原文字号"
          hint="影响双栏对照里的原文段落。"
          value={fonts.en}
          onChange={(value) => changeFonts({ en: value })}
        />
        <FontSizeStepper
          title="译文字号"
          hint="影响译文段落，以及纯译文模式下的正文。"
          value={fonts.zh}
          onChange={(value) => changeFonts({ zh: value })}
        />
        <div className="reading-preview">
          <span className="reading-preview-label">
            排版预览 · {sample.sourceLabel} / {sample.targetLabel}
          </span>
          <span
            className="reading-preview-en"
            style={{ fontFamily: readerFontStack(readerFonts.source), fontSize: `${15 * fonts.en}px` }}
          >
            {sample.source}
          </span>
          <span
            className="reading-preview-zh"
            style={{ fontFamily: readerFontStack(readerFonts.target), fontSize: `${15 * fonts.zh}px` }}
          >
            {sample.target}
          </span>
        </div>
        <p className="reading-note">默认 Georgia + 宋体；可分别调整原文和译文字体、字号。原版 PDF 字体由文件本身决定。</p>
      </section>

      <section className="reading-card">
        <header className="reading-card-head">
          <div>
            <h3>智能阅读</h3>
            <p>自动识别每一页里的研究目标、研究方法和主要结论。</p>
          </div>
        </header>
        <div className="reading-row">
          <div className="reading-row-label">
            <b>自动标记阅读重点</b>
            <span>用蓝、绿、橙三种颜色标在原文和译文上，并摘录到左侧「阅读重点」。</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            className="switch"
            data-on={enabled}
            onClick={() => {
              const next = !enabled
              setEnabled(next)
              saveAutoHighlights(next)
            }}
            title={enabled ? '关闭自动标记' : '开启自动标记'}
          >
            <i />
          </button>
        </div>
        <p className="reading-note">
          关闭后不再生成新的标记，也不会发起额外的模型调用；已经生成的重点仍会保留，自己划词的高亮和笔记不受影响。
        </p>
      </section>
    </div>
  )
}

function AdvancedRuntime() {
  const [mounted, setMounted] = useState(false)
  return <details className="settings-disclosure settings-advanced" data-settings-advanced
    onToggle={event => { if (event.currentTarget.open) setMounted(true) }}>
    <summary><span><b>高级设置：运行依赖</b><small>翻译、公式与写作导出工具的检测和管理</small></span><ChevronDown size={18} strokeWidth={1.7} /></summary>
    {mounted && <div className="settings-disclosure-content"><ToolchainPanel /></div>}
  </details>
}

/** 设置 → 离线库：查看占用、删除本机副本。 */
function OfflineLibraryPanel() {
  const [items, setItems] = useState<OfflineSummary[]>([])
  const [usage, setUsage] = useState({ count: 0, bytes: 0 })
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setItems(await listOffline())
      setUsage(await offlineUsage())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="modal-body">
      <section className="model-section">
        <div className="section-head">
          <h3>本机离线库</h3>
        </div>
        <p className="model-empty">
          共 {usage.count} 项，占用 {formatBytes(usage.bytes)}。下载的论文包含解析文本和各页图片；
          从 StoryReader 导入的书只有文本。
        </p>
        {loading ? (
          <p className="hint">读取中…</p>
        ) : items.length === 0 ? (
          <p className="hint">还没有本机内容。在文献库里点「下载」，或从 StoryReader 导入。</p>
        ) : (
          <ul className="offline-list">
            {items.map((item) => (
              <li key={item.id}>
                <div className="offline-item-meta">
                  <b>{item.title || '未命名'}</b>
                  <span>
                    {item.source === 'storyreader' ? '导入' : '已下载'} ·{' '}
                    {formatBytes(item.bytes)} · {item.pages} 页
                  </span>
                </div>
                <button
                  className="mini-btn danger"
                  onClick={async () => {
                    if (!window.confirm(`删除本机上的《${item.title || '未命名'}》？`)) return
                    await deleteOffline(item.id)
                    await load()
                  }}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
