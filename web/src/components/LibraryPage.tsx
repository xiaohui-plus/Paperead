import { ANDROID_SHARED_PDF_IMPORTED } from '../lib/androidShare'
import { SYNC_V2_CHANGED, SYNC_V2_STATUS, syncV2Status, syncV2Managed, syncV2Catalog, syncV2Enabled, isSyncV2Placeholder, syncV2Hidden, moveSyncV2Placeholder, downloadSyncV2, trashSyncV2Doc, noteSyncV2Deletion } from '../lib/syncV2'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import {
  DEMO_PAPER,
  createFolder,
  convertDocxToPdf,
  deleteFolder,
  deletePaper,
  importPaperByPath,
  listFolders,
  listPapers,
  movePaperToFolder,
  renameFolder,
  reparsePaper,
  uploadPapers,
  type Folder,
  type PaperRow,
} from '../lib/library'
import { toPayload, visionModel } from '../lib/settings'
import { PaperCard } from './PaperCard'
import { folderTitleHint, suggestFolderName, uniqueFolderName } from '../lib/folderNaming'
import { MobileLibraryGrid } from './MobileLibraryGrid'
import { Sidebar } from './Sidebar'
import type { NavKey } from './Sidebar'

/** 上传/重新解析时把当前识图模型一并交给服务端，顺便让解析阶段直接产出 LaTeX。 */
function visionPayload() {
  const model = visionModel()
  return model ? toPayload(model) : null
}
import {
  IconFolder,
  IconPlus,
  IconMore,
  IconGrid,
  IconRefresh,
  IconRows,
  IconSearch,
  IconSettings,
  IconUpload,
} from './icons'
import { LibraryFolders } from './LibraryFolders'
import { tourBus } from '../tour/tourBus'
import { hasMobileServer, isMobileShell, isNativeMobileShell, mediaUrl } from '../lib/mobile'
import { isDesktopApp } from '../lib/update'
import {
  deleteOffline,
  importLocalPdf,
  importLocalMarkdown,
  importLocalMarkdownZip,
  downloadPaper,
  listOffline,
  type OfflineSummary,
} from '../lib/offlineStore'
import { isLocalPdf, isLocalLibraryDocument, isLocalFolder, listLocalFolders, createLocalFolder, renameLocalFolder, deleteLocalFolder, moveLocalPdf, moveLocalPdfs } from '../lib/localPdfState'
import { importStoryFile } from '../lib/storyImport'
import { importSyncPackage } from '../lib/deviceSync'
import { SCHOLAREAD_SYNCED } from '../lib/scholareadSync'

// Keep the initial library bundle independent of settings and device dialogs.
const SettingsDialog = lazy(() => import('./SettingsDialog').then(m => ({ default: m.SettingsDialog })))
const FileSyncDialog = lazy(() => import('./FileSyncDialog').then(m => ({ default: m.FileSyncDialog })))
type Filter = 'all' | 'ready' | 'reading' | 'unread' | 'finished' | 'untranslated' | 'failed'
type Sort = 'recent' | 'read' | 'title' | 'pages' | 'manual'

const LIBRARY_ORDER_KEY = 'paperead.libraryOrder.v1'
const LIBRARY_SORT_KEY = 'paperead.librarySort'
const SORT_VALUES: Sort[] = ['recent', 'read', 'title', 'pages', 'manual']

/** 自定义顺序按视图作用域保存：全部文献用 all，各文件夹用自己的 id。 */
function loadManualOrder(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(LIBRARY_ORDER_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Record<string, string[]> = {}
    for (const [scope, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(ids)) {
        result[scope] = ids.filter((id): id is string => typeof id === 'string')
      }
    }
    return result
  } catch {
    return {}
  }
}

function saveManualOrder(value: Record<string, string[]>) {
  try {
    localStorage.setItem(LIBRARY_ORDER_KEY, JSON.stringify(value))
  } catch {
    // 隐私模式等不可写环境：本次会话仍生效
  }
}

function loadSortPreference(): Sort {
  try {
    const raw = localStorage.getItem(isMobileShell() ? 'paperead.mobile.librarySort' : LIBRARY_SORT_KEY)
    if (raw && SORT_VALUES.includes(raw as Sort)) return raw as Sort
  } catch {
    // 读不到就用默认排序
  }
  return 'recent'
}

/** File System Access API 的保存对话框（Chrome/Edge 支持，手机 WebView 不支持）。 */
type SaveFilePickerHandle = {
  name: string
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>
    close: () => Promise<void>
  }>
}
type SaveFilePicker = (options: {
  suggestedName?: string
  types?: { description?: string; accept: Record<string, string[]> }[]
}) => Promise<SaveFilePickerHandle>

interface Props {
  onOpenPaper: (id: string) => void
  onNav: (key: NavKey) => void
}

export function LibraryPage({ onOpenPaper, onNav }: Props) {
  const [syncCatalog,setSyncCatalog]=useState(syncV2Catalog)
  useEffect(()=>{const update=()=>setSyncCatalog(syncV2Catalog());window.addEventListener(SYNC_V2_CHANGED,update);return()=>window.removeEventListener(SYNC_V2_CHANGED,update)},[])
  const [papers, setPapers] = useState<PaperRow[]>([])
  const [loading, setLoading] = useState(true)
  const [demoMode, setDemoMode] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>(() => loadSortPreference())
  const [view, setView] = useState<'grid' | 'list'>(() => {
    if (!isMobileShell()) return 'grid'
    try {const saved=localStorage.getItem('paperead.mobile.libraryView.v2');if(saved==='grid'||saved==='list')return saved}catch{}
    return window.matchMedia('(max-width:819px)').matches?'list':'grid'
  })
  useEffect(()=>{if(isMobileShell())try{localStorage.setItem('paperead.mobile.libraryView.v2',view)}catch{}},[view])
  const [manualOrder, setManualOrder] = useState<Record<string, string[]>>(() =>
    loadManualOrder(),
  )
  const [insertTarget, setInsertTarget] = useState<{
    id: string
    position: 'before' | 'after'
  } | null>(null)
  const [mergeTarget,setMergeTarget]=useState<{id:string;ready:boolean}|null>(null)
  const mergeTargetRef=useRef<{id:string;ready:boolean}|null>(null)
  const mergeTimer=useRef<number|undefined>(undefined)
  const mergeBusy=useRef(false)
  const clearMergeTarget=useCallback(()=>{
    window.clearTimeout(mergeTimer.current)
    mergeTimer.current=undefined
    mergeTargetRef.current=null
    setMergeTarget(null)
  },[])
  const armMergeTarget=(id:string)=>{
    if(mergeTargetRef.current?.id===id)return
    clearMergeTarget()
    mergeTargetRef.current={id,ready:false}
    setMergeTarget({id,ready:false})
    mergeTimer.current=window.setTimeout(()=>{
      if(mergeTargetRef.current?.id!==id)return
      mergeTargetRef.current={id,ready:true}
      setMergeTarget({id,ready:true})
    },420)
  }
  useEffect(()=>()=>window.clearTimeout(mergeTimer.current),[])
  const [dragOver, setDragOver] = useState(false)

  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null)
  // 设置只由用户点齿轮/侧栏打开；刷新页面不自动弹
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [zoteroSyncOpen, setZoteroSyncOpen] = useState(false)
  const [deviceSyncOpen,setDeviceSyncOpen]=useState(false)
  const [autoSyncStatus,setAutoSyncStatus]=useState(syncV2Status)
  useEffect(()=>{const update=()=>setAutoSyncStatus(syncV2Status());window.addEventListener(SYNC_V2_STATUS,update);return()=>window.removeEventListener(SYNC_V2_STATUS,update)},[])
  const [uploading, setUploading] = useState(false)
  const [folders, setFolders] = useState<Folder[]>([])
  const foldersRef = useRef(folders)
  foldersRef.current = folders
  const namingJobs = useRef(new Map<string, AbortController>())
  const namingWrites = useRef(new Map<string, Promise<unknown>>())
  const [folderLanding, setFolderLanding] = useState<{folderId:string;paperIds:string[];pending:boolean}|null>(null)
  const [desktopMergeLanding,setDesktopMergeLanding]=useState<{source:PaperRow;target:PaperRow}|null>(null)
  const stopAutoName = async (id: string) => {
    namingJobs.current.get(id)?.abort()
    namingJobs.current.delete(id)
    await namingWrites.current.get(id)?.catch(()=>undefined)
  }
  useEffect(()=>()=>{for(const job of namingJobs.current.values())job.abort();namingJobs.current.clear()},[])
  useEffect(()=>{
    if(!folderLanding || folderLanding.pending)return
    const timer=window.setTimeout(()=>setFolderLanding(null),1650)
    return()=>window.clearTimeout(timer)
  },[folderLanding])

  const [foldersLoading, setFoldersLoading] = useState(true)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [activeFolderId, setActiveFolderId] = useState<string | null>(() => isMobileShell() ? sessionStorage.getItem('paperead.mobile.activeFolder') : null)
  const [gridAnimating, setGridAnimating] = useState(false)
  const [dragPaper, setDragPaper] = useState<PaperRow | null>(null)
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null)
  const [springOpenFolderId, setSpringOpenFolderId] = useState<string | null>(null)
  const dragDepth = useRef(0)
  const suppressClick = useRef(false)
  /** 拖拽开始时所处的视图；未成功落定时用它还原 */
  const dragOriginFolder = useRef<string | null>(null)
  /** 因悬停而自动打开、尚未落定的文件夹 */
  const springOpenedFolder = useRef<string | null>(null)
  /** 本次拖拽是否已经通过 drop 完成落定（区分取消拖拽） */
  const dropHandled = useRef(false)
  const activeFolderRef = useRef<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const remoteInputRef = useRef<HTMLInputElement>(null)
  const storyInputRef = useRef<HTMLInputElement>(null)
  const mobile = isMobileShell()
  const [offlineItems, setOfflineItems] = useState<OfflineSummary[]>([])
  const [offlineMode, setOfflineMode] = useState(() => isNativeMobileShell() && !hasMobileServer())
  const [pdfBusy, setPdfBusy] = useState<Record<string, boolean>>({})
  const [importing, setImporting] = useState(false)

  const [importMenu, setImportMenu] = useState(false)
  const [syncImporting, setSyncImporting] = useState(false)
  const syncInputRef = useRef<HTMLInputElement>(null)

  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : '操作失败，请重试'

  const notify = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind })
    window.setTimeout(() => setToast(null), 4200)
  }, [])

  const refresh = useCallback(async () => {
    let serverOk = false
    let localReady = false
    {
      try {setOfflineItems(await listOffline());localReady=true;setFolders(prev=>[...listLocalFolders(),...prev.filter(f=>!isLocalFolder(f.id))]);setLoading(false)}catch{}
    }
    try {
      if ((isNativeMobileShell() && !hasMobileServer()) || (isMobileShell() && syncV2Enabled())) throw new Error("local-first")
      const rows = await listPapers(isMobileShell()?AbortSignal.timeout(5000):undefined)
      setPapers(rows)
      setDemoMode(false)
      serverOk = true
      try {
        setFolders([...listLocalFolders(), ...await listFolders(isMobileShell()?AbortSignal.timeout(5000):undefined)])
        setFolderError(null)
      } catch (error) {
        setFolderError(isMobileShell()||listLocalFolders().length?null:errorText(error))
      }
    } catch {
      // 手机离开电脑后：不塞示例，改由下面的本机离线库撑起页面
      setPapers(isMobileShell() ? [] : [DEMO_PAPER])
      setDemoMode(!isMobileShell())
      setFolders(listLocalFolders())
      setFolderError(null)
    } finally {
      setLoading(false)
      setFoldersLoading(false)
    }
    setOfflineMode(!serverOk)
    if(localReady)return
    try {
      setOfflineItems(await listOffline())
    } catch {
      setOfflineItems([])
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 学术阅读同步导入新论文后，文献库自动刷新
  useEffect(() => {
    const onSynced = () => void refresh()
    window.addEventListener(SCHOLAREAD_SYNCED, onSynced)
    window.addEventListener(SYNC_V2_CHANGED,onSynced)
    window.addEventListener(ANDROID_SHARED_PDF_IMPORTED,onSynced)
    return () => {window.removeEventListener(SCHOLAREAD_SYNCED,onSynced);window.removeEventListener(SYNC_V2_CHANGED,onSynced);window.removeEventListener(ANDROID_SHARED_PDF_IMPORTED,onSynced)}
  }, [refresh])

  // 有解析/翻译中的任务时轮询
  useEffect(() => {
    if (demoMode) return
    const active = papers.some((p) => p.status === 'parsing')
    if (!active) return
    const timer = window.setInterval(() => void refresh(), 1800)
    return () => window.clearInterval(timer)
  }, [papers, demoMode, refresh])

  const doImportSync = async (file: File | null) => {
    if (!file) return
    setSyncImporting(true)
    try {
      const report = await importSyncPackage(file)
      await refresh()
      if (report.failed.length > 0) {
        notify(
          `导入 ${report.imported + report.updated} 篇，${report.failed.length} 篇失败`,
          'err',
        )
      } else if (report.updated > 0) {
        notify(`已导入 ${report.imported} 篇，覆盖 ${report.updated} 篇`)
      } else {
        notify(`已导入 ${report.imported} 篇`)
      }
    } catch (error) {
      notify(`导入同步包失败：${errorText(error)}`, 'err')
    } finally {
      setSyncImporting(false)
    }
  }

  const doUpload = useCallback(async (files:File[],localPdf=false) => {
      if(!files.length||uploading)return
      setUploading(true)
      const added:string[]=[]
      const errors:string[]=[]
      let importedLocal=0,remoteCount=0,importedPackages=0
      try{
        const remoteDocuments:File[]=[]
        const localDocx = localPdf && files.some(file=>/\.docx$/i.test(file.name))
        const canConvertLocal = localDocx && !offlineMode && window.confirm("DOCX 需要在已连接的电脑端临时转换，转换后的 PDF 仅保存在本机。是否继续？")
        for(const file of files){
          if(localPdf&&/\.docx$/i.test(file.name)){
            if(!canConvertLocal){
              errors.push(file.name+': '+(offlineMode?'DOCX 转换需要连接电脑端，请连接后重试':'已取消 DOCX 转换'))
              continue
            }
            try{
              const item=await importLocalPdf(await convertDocxToPdf(file))
              if(activeFolderId&&(!mobile||isLocalFolder(activeFolderId)))await moveLocalPdf(item.id,activeFolderId,!mobile)
              added.push(item.id);importedLocal++
            }catch(error){errors.push(file.name+': '+errorText(error))}
          }else if(/\.(?:md|markdown|zip)$/i.test(file.name)||localPdf&&/\.pdf$/i.test(file.name)){
            try{
              const item=/\.zip$/i.test(file.name)?await importLocalMarkdownZip(file):/\.(?:md|markdown)$/i.test(file.name)?await importLocalMarkdown(file):await importLocalPdf(file)
              if(activeFolderId&&(!mobile||isLocalFolder(activeFolderId)))await moveLocalPdf(item.id,activeFolderId,!mobile)
              added.push(item.id);importedLocal++;if(/\.zip$/i.test(file.name))importedPackages++
            }catch(error){errors.push(file.name+': '+errorText(error))}
          }else if(/\.(?:pdf|docx)$/i.test(file.name))remoteDocuments.push(file)
          else errors.push(file.name+': 仅支持 PDF / DOCX / Markdown / ZIP')
        }
        if(remoteDocuments.length){
          if(offlineMode)errors.push('尚未连接桌面服务，无法上传 PDF 或转换 DOCX；本机 Markdown 不受影响。')
          else try{
            const response=await uploadPapers(remoteDocuments,isLocalFolder(activeFolderId)?null:activeFolderId,visionPayload())
            for(const item of response.added){added.push(item.id);remoteCount++}
            for(const item of response.failed)errors.push(item.filename+': '+item.error)
            if(response.added.length)tourBus.emit('library:uploaded',{paperId:response.added[0].id})
          }catch(error){errors.push(errorText(error))}
        }
        await refresh()
        const notice='已导入 '+added.length+' 篇'+(importedLocal&&!mobile?'（'+importedLocal+' 篇保存在本机）':'')+(remoteCount?'，PDF 正在解析':'')+
          (importedPackages?'，ZIP 附件保存在本机':'')+
          (mobile&&importedLocal&&activeFolderId&&!isLocalFolder(activeFolderId)?'；已放入未归档':'')
        notify(errors.length?notice+'；'+errors[0]:notice,errors.length?'err':'ok')
        if((added.length===1&&!errors.length)||(remoteCount>0&&!importedLocal))onOpenPaper(added[0])
      }finally{setUploading(false)}
    },[uploading,offlineMode,activeFolderId,mobile,notify,refresh,onOpenPaper])

  const importMobileFiles=useCallback((files:File[])=>doUpload(files,true),[doUpload])

  // 桌面壳把外部文件拖放交给 Tauri，WebView 收不到 HTML5 drop，
  // 只能订阅原生 drag-drop 事件拿本地路径，再让后端从磁盘导入。
  const doImportPaths = useCallback(
    async (paths: string[]) => {
      if (uploading) {
        notify('正在上传，请稍候再拖入', 'err')
        return
      }
      if (offlineMode) {
        notify('当前连不上电脑端，暂时不能上传新论文', 'err')
        return
      }
      const documents = paths.filter((path) => /\.(?:pdf|docx)$/i.test(path))
      const markdownCount=paths.filter(path=>/\.(?:md|markdown|zip)$/i.test(path)).length
      if (!documents.length) {
        notify(markdownCount?'请点击添加文章选择 Markdown / ZIP 资料包（保持本机存储）':'仅支持 PDF / DOCX / Markdown / ZIP 文件', 'err')
        return
      }
      setUploading(true)
      const added: PaperRow[] = []
      const failures: string[] = markdownCount?[ '请通过添加文章选择 Markdown / ZIP 资料包' ]:[]
      try {
        for (const path of documents) {
          try {
            const res = await importPaperByPath(path, activeFolderId, visionPayload())
            added.push(...res.added)
            for (const item of res.failed) {
              failures.push(`${item.filename}：${item.error}`)
            }
          } catch (error) {
            failures.push(`${path.split(/[\\/]/).pop() ?? path}：${errorText(error)}`)
          }
        }
        await refresh()
        if (added.length > 0) {
          tourBus.emit('library:uploaded', { paperId: added[0].id })
          notify(
            failures.length
              ? `已添加 ${added.length} 篇，${failures.length} 篇失败：${failures[0]}`
              : `已添加 ${added.length} 篇，正在解析…`,
            failures.length ? 'err' : 'ok',
          )
          onOpenPaper(added[0].id)
        } else {
          notify(`上传失败：${failures[0] ?? '未知错误'}`, 'err')
        }
      } finally {
        setUploading(false)
      }
    },
    [uploading, offlineMode, activeFolderId, notify, refresh, onOpenPaper],
  )

  useEffect(() => {
    if (!isDesktopApp()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview')
        const stop = await getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload
          // Settings owns its attachment picker; never import files into the library behind it.
          if (settingsOpen || document.querySelector('.feedback-panel')) { setDragOver(false); return }
          if (payload.type === 'enter') {
            setDragOver(true)
          } else if (payload.type === 'over') {
            setDragOver(true)
          } else if (payload.type === 'leave') {
            setDragOver(false)
          } else if (payload.type === 'drop') {
            setDragOver(false)
            void doImportPaths(payload.paths)
          }
        })
        if (disposed) stop()
        else unlisten = stop
      } catch {
        // 旧壳或浏览器预览：保持 HTML5 / 选择文件上传可用
      }
    })()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [doImportPaths, settingsOpen])

  // 整个窗口都接文件拖放：从资源管理器拖 PDF 进来即可上传。
  // 用 dragenter/dragleave 计数而不是逐个子元素判断，避免浮层闪烁或被子元素吞掉。
  useEffect(() => {
    if (isDesktopApp()) return
    const hasFiles = (event: DragEvent) =>
      !settingsOpen && !document.querySelector('.feedback-panel') && Array.from(event.dataTransfer?.types ?? []).includes('Files')

    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth.current += 1
      setDragOver(true)
    }

    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      setDragOver(true)
    }

    const onDragLeave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragOver(false)
    }

    const onDrop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? [])
      dragDepth.current = 0
      setDragOver(false)
      if (!files.length || settingsOpen || document.querySelector('.feedback-panel')) return
      event.preventDefault()
      if (uploading) {
        notify('正在上传，请稍候再拖入', 'err')
        return
      }
      void doUpload(files,isMobileShell())
    }

    window.addEventListener('dragenter', onDragEnter, true)
    window.addEventListener('dragover', onDragOver, true)
    window.addEventListener('dragleave', onDragLeave, true)
    window.addEventListener('drop', onDrop, true)
    return () => {
      window.removeEventListener('dragenter', onDragEnter, true)
      window.removeEventListener('dragover', onDragOver, true)
      window.removeEventListener('dragleave', onDragLeave, true)
      window.removeEventListener('drop', onDrop, true)
    }
  }, [doUpload, uploading, notify, settingsOpen])

  const onDelete = async (paper: PaperRow) => {
    if(syncV2Managed(paper.id)){
      if(!window.confirm('从已配对设备的文献库移除《'+paper.title+'》？保留原件，可在同步设置恢复。'))return
      if(await trashSyncV2Doc(paper.id)){await refresh();notify('已移入可恢复的文献记录');return}
    }
    // 本机副本：只删手机上的，服务器上的论文不受影响
    if (paper.offline && (offlineMode || isLocalLibraryDocument(paper.id))) {
      const label = paper.local_source === 'storyreader' ? '导入的书' : '本机副本'
      if (!window.confirm(`删除《${paper.title}》的${label}？电脑上的原文件不受影响。`)) return
      try {
        await deleteOffline(paper.id)
        await refresh()
        notify('已删除本机副本')
      } catch (e) {
        notify(errorText(e), 'err')
      }
      return
    }
    if (!window.confirm(`删除《${paper.title}》？`)) return
    try {
      if (!paper.offline) await deletePaper(paper.id)
      // 服务器可达时一并清掉本机副本，避免下次仍能离线打开
      await deleteOffline(paper.id).catch(() => undefined)
      await refresh()
      notify('已删除')
    } catch (e) {
      notify(e instanceof Error ? e.message : '删除失败', 'err')
    }
  }

  /** 下载这篇论文的 PDF：桌面弹系统保存对话框，用户自己选保存位置。 */
  const onDownloadPdf = async (paper: PaperRow) => {
    if (pdfBusy[paper.id]) return
    const base = (paper.filename || paper.title || 'paper').replace(/\.pdf$/i, '')
    const safe = base.replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 120) || 'paper'
    const fileName = `${safe}.pdf`
    const source = mediaUrl(`/api/papers/${paper.id}/file`)
    setPdfBusy((prev) => ({ ...prev, [paper.id]: true }))
    try {
      if(mobile){
        await downloadPaper(paper.id)
        await refresh()
        notify('已保存离线副本，可在本机阅读')
        return
      }
      if (isDesktopApp()) {
        // 桌面壳：系统「另存为」对话框 + 壳内直接下载写盘，绕开 WebView 的默认下载目录。
        const [{ save }, { invoke }] = await Promise.all([
          import('@tauri-apps/plugin-dialog'),
          import('@tauri-apps/api/core'),
        ])
        const target = await save({
          defaultPath: fileName,
          filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
        })
        if (!target) return
        // 少数系统保存框不会自动补后缀，写入前统一成 .pdf。
        const finalPath = /\.pdf$/i.test(target) ? target : `${target}.pdf`
        await invoke<string>('save_pdf_file', {
          paperId: paper.id,
          path: finalPath,
        })
        notify(`已保存到 ${finalPath}`)
        return
      }

      const picker = (
        window as unknown as { showSaveFilePicker?: SaveFilePicker }
      ).showSaveFilePicker
      if (picker) {
        const response = await fetch(source)
        if (!response.ok) {
          throw new Error(
            response.status === 404
              ? '找不到这篇论文的 PDF'
              : `下载失败（HTTP ${response.status}）`,
          )
        }
        const handle = await picker.call(window, {
          suggestedName: fileName,
          types: [{ description: 'PDF 文档', accept: { 'application/pdf': ['.pdf'] } }],
        })
        const writable = await handle.createWritable()
        await writable.write(await response.blob())
        await writable.close()
        notify(`已保存 PDF：${handle.name}`)
        return
      }

      // 手机等没有保存对话框的环境：退回系统默认下载目录。
      const response = await fetch(source)
      if (!response.ok) {
        throw new Error(
          response.status === 404
            ? '找不到这篇论文的 PDF'
            : `下载失败（HTTP ${response.status}）`,
        )
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
      notify('PDF 已开始下载')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      notify(
        typeof e === 'string'
          ? e
          : e instanceof Error
            ? e.message
            : '下载失败',
        'err',
      )
    } finally {
      setPdfBusy((prev) => {
        const next = { ...prev }
        delete next[paper.id]
        return next
      })
    }
  }

  const onStoryFiles = async (files: File[]) => {
    if (!files.length) return
    setImporting(true)
    let imported = 0
    let failure = ''
    for (const file of files) {
      try {
        if(/\.(?:md|markdown)$/i.test(file.name)){const item=await importLocalMarkdown(file);if(activeFolderId&&(!mobile||isLocalFolder(activeFolderId)))await moveLocalPdf(item.id,activeFolderId,!mobile)}else await importStoryFile(file)
        imported += 1
      } catch (e) {
        failure = e instanceof Error ? e.message : '导入失败'
      }
    }
    await refresh()
    setImporting(false)
    if (imported) notify(`已从 StoryReader 导入 ${imported} 个文件`)
    else notify(failure || '没有可导入的内容', 'err')
  }

  const onReparse = async (paper: PaperRow) => {
    try {
      await reparsePaper(paper.id, visionPayload())
      notify('已重新开始解析')
      await refresh()
    } catch (e) {
      notify(e instanceof Error ? e.message : '解析失败', 'err')
    }
  }

  // 服务器列表 + 本机离线库：下载过的论文合并成一条，导入的书单独补进来
  const allPapers = useMemo(() => {
    const localById = new Map(offlineItems.map((item) => [item.id, item]))
    const rows: PaperRow[] = papers.map((paper) => {
      const local = localById.get(paper.id)
      return local
        ? { ...paper, offline: true, local_source: local.source }
        : paper
    })
    const seen = new Set(papers.map((paper) => paper.id))
    for (const item of offlineItems) {
      if ((!mobile && isLocalPdf(item.id)) || seen.has(item.id)) continue
      rows.push({
        id: item.id,
        title: item.title || '未命名',
        authors: item.authors,
        filename: item.filename??'',
        pages: item.pages,
        size: item.bytes,
        created_at: item.updatedAt,
        status: 'ready',
        error: '',
        translated: 0,
        blocks: 0,
        thumb_url: item.thumbUrl ?? null,
        local_cover_revision: item.coverRevision,
        file_url: '',
        folder_id: item.folderId && folders.some(f=>f.id===item.folderId) ? item.folderId : null,
        read_pct: item.readPct,
        annotation_count: item.annotationCount,
        offline: true,
        local_source: item.source,
      })
    }
    return [...rows.filter(row=>!syncV2Hidden(row.id)),...syncCatalog]
  }, [papers, offlineItems, mobile, folders,syncCatalog])

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const paper of allPapers) {
      if (paper.folder_id) {
        counts.set(paper.folder_id, (counts.get(paper.folder_id) ?? 0) + 1)
      }
    }
    return counts
  }, [allPapers])

  const folderRows = useMemo(
    () =>
      folders.map((folder) => ({
        ...folder,
        paper_count: folderCounts.get(folder.id) ?? 0,
      })),
    [folders, folderCounts],
  )

  const selectedFolder =
    folders.find((folder) => folder.id === activeFolderId) ?? null

  const unfiledCount = useMemo(
    () => allPapers.filter((paper) => !paper.folder_id).length,
    [allPapers],
  )

  const folderPapers = useMemo(
    () =>
      activeFolderId
        ? allPapers.filter((paper) => paper.folder_id === activeFolderId)
        : allPapers.filter((paper) => !paper.folder_id),
    [allPapers, activeFolderId],
  )

  useEffect(() => {
    if (!foldersLoading && activeFolderId && !folders.some((folder) => folder.id === activeFolderId)) {
      setActiveFolderId(null)
    }
  }, [folders, activeFolderId, foldersLoading])

  useEffect(() => {
    activeFolderRef.current = activeFolderId
    if(isMobileShell()){if(activeFolderId)sessionStorage.setItem('paperead.mobile.activeFolder',activeFolderId);else sessionStorage.removeItem('paperead.mobile.activeFolder')}
  }, [activeFolderId])

  useEffect(() => {
    try {
      localStorage.setItem(mobile ? 'paperead.mobile.librarySort' : LIBRARY_SORT_KEY, sort)
    } catch {
      // 不可写环境忽略，不影响本次会话
    }
  }, [sort])

  useEffect(() => {
    setGridAnimating(true)
    const timer = window.setTimeout(() => setGridAnimating(false), 180)
    return () => window.clearTimeout(timer)
  }, [activeFolderId])

  const handleCreateFolder = async (name: string) => {
    try {
      const folder = mobile||offlineMode ? createLocalFolder(name) : await createFolder(name)
      setFolders((prev) => [...prev, folder])
      // 新建后停留在当前视图，方便直接把论文拖进左侧新文件夹
      notify(mobile ? `已创建「${folder.name}」，长按文献拖入` : `已创建「${folder.name}」，可拖拽论文移入`)
      return true
    } catch (error) {
      notify(errorText(error), 'err')
      return false
    }
  }

  const handleRenameFolder = async (folderId: string, name: string) => {
    try {
      await stopAutoName(folderId)
      const folder = isLocalFolder(folderId) ? renameLocalFolder(folderId,name) : await renameFolder(folderId, name)
      setFolders((prev) =>
        prev.map((item) => (item.id === folder.id ? folder : item)),
      )
      notify('文件夹已重命名')
      return true
    } catch (error) {
      notify(errorText(error), 'err')
      return false
    }
  }

  const handleDeleteFolder = async (folder: Folder) => {
    const count = folderCounts.get(folder.id) ?? 0
    if (
      !window.confirm(
        `删除文件夹「${folder.name}」？里面的 ${count} 篇论文会回到未归档，不会删除论文。`,
      )
    ) {
      return
    }
    await stopAutoName(folder.id)
    const previousFolders = folders
    const previousPapers = papers
    const previousActive = activeFolderId
    setFolders((prev) => prev.filter((item) => item.id !== folder.id))
    setPapers((prev) =>
      prev.map((paper) =>
        paper.folder_id === folder.id ? { ...paper, folder_id: null } : paper,
      ),
    )
    if (activeFolderId === folder.id) setActiveFolderId(null)
    try {
      const localIds=offlineItems.filter(item=>item.folderId===folder.id).map(item=>item.id)
      let result:{moved:number}
      if(isLocalFolder(folder.id)){
        await deleteLocalFolder(folder.id,localIds)
        result={moved:count}
      }else{
        result=await deleteFolder(folder.id)
        if(localIds.length){await moveLocalPdfs(localIds,null);result.moved+=localIds.length}
      }
      setOfflineItems(prev=>prev.map(item=>item.folderId===folder.id?{...item,folderId:null}:item))
      noteSyncV2Deletion('folder',folder.id)
      notify(
        `已删除「${folder.name}」${
          result.moved ? `，${result.moved} 篇论文回到未归档` : ''
        }`,
      )
    } catch (error) {
      setFolders(previousFolders)
      setPapers(previousPapers)
      setActiveFolderId(previousActive)
      notify(errorText(error), 'err')
    }
  }

  const movePaper = useCallback(
    async (paperId: string, folderId: string | null, quiet=false) => {
      if(isSyncV2Placeholder(paperId))return moveSyncV2Placeholder(paperId,folderId)
      if (isLocalLibraryDocument(paperId)) {
        try{if(folderId&&!folders.some(f=>f.id===folderId))throw new Error('文件夹不存在');await moveLocalPdf(paperId,folderId,true);setOfflineItems(prev=>prev.map(item=>item.id===paperId?{...item,folderId}:item));if(!quiet)notify(folderId?'已移入文件夹':'已移出到未归档');return true}catch(e){notify(errorText(e),'err');return false}
      }
      if (isLocalFolder(folderId))return false
      const paper = papers.find((item) => item.id === paperId)
      if (!paper) return false
      const previous = paper.folder_id ?? null
      if (previous === folderId) return true
      setPapers((prev) =>
        prev.map((item) =>
          item.id === paperId ? { ...item, folder_id: folderId } : item,
        ),
      )
      try {
        await movePaperToFolder(paperId, folderId)
        if(!quiet)notify(
          folderId
            ? `已移入「${folders.find((f) => f.id === folderId)?.name ?? '文件夹'}」`
            : '已移出到未归档',
        )
        return true
      } catch (error) {
        setPapers((prev) =>
          prev.map((item) =>
            item.id === paperId ? { ...item, folder_id: previous } : item,
          ),
        )
        notify(errorText(error), 'err')
        return false
      }
    },
    [papers, folders, mobile, notify, refresh],
  )

  const handlePaperDragStart = (paper: PaperRow) => {
    clearMergeTarget()
    setToast(null)
    suppressClick.current = true
    dragOriginFolder.current = activeFolderRef.current
    springOpenedFolder.current = null
    dropHandled.current = false
    setDragPaper(paper)
    setDragOverFolderId(null)
    setSpringOpenFolderId(null)
    setInsertTarget(null)
  }

  const handlePaperDragEnd = () => {
    clearMergeTarget()
    setDragPaper(null)
    setDragOverFolderId(null)
    setInsertTarget(null)
    const opened = springOpenedFolder.current
    const handled = dropHandled.current
    springOpenedFolder.current = null
    dropHandled.current = false
    setSpringOpenFolderId(null)
    // 悬停打开过文件夹、但最终没有落到任何位置（取消/拖到空白）时回到起点
    if (!handled && opened !== null) setActiveFolderId(dragOriginFolder.current)
    window.setTimeout(() => {
      suppressClick.current = false
    }, 180)
  }

  /** 拖拽悬停足够久：在右侧打开该文件夹，方便继续把文献拖进去。 */
  const handleSpringOpenFolder = useCallback((folderId: string) => {
    if (activeFolderRef.current === folderId) return
    springOpenedFolder.current = folderId
    setSpringOpenFolderId(folderId)
    setDragOverFolderId(null)
    setActiveFolderId(folderId)
  }, [])

  const handleDropOnFolder = (folderId: string) => {
    clearMergeTarget()
    const paper = dragPaper
    dropHandled.current = true
    setDragOverFolderId(null)
    setSpringOpenFolderId(null)
    if (!paper) return
    const origin = dragOriginFolder.current
    if ((paper.folder_id ?? null) === folderId) {
      setActiveFolderId(folderId)
      return
    }
    if(!canMobileMove(paper,folderId)){notify('此文件夹暂时不可移入','err');setActiveFolderId(origin);return}
    // A provisional card is visible in the destination until storage confirms.
    setActiveFolderId(folderId)
    setFolderLanding({folderId,paperIds:[paper.id],pending:true})
    void movePaper(paper.id, folderId,true).then((moved) => {
      if (moved) {
        setActiveFolderId(folderId)
        setQuery('');setFilter('all');setFolderLanding({folderId,paperIds:[paper.id],pending:false})
      } else {setFolderLanding(null);setActiveFolderId(origin)}
    })
  }

  const handleDropAll = () => {
    clearMergeTarget()
    const paper = dragPaper
    dropHandled.current = true
    setDragOverFolderId(null)
    setSpringOpenFolderId(null)
    if (!paper) return
    const origin = dragOriginFolder.current
    if (!paper.folder_id) {
      setActiveFolderId(null)
      return
    }
    setActiveFolderId(null)
    void movePaper(paper.id, null,true).then((moved) => {
      if (!moved) setActiveFolderId(origin)
    })
  }

  const mainDropFolderId =
    dragPaper && activeFolderId && (dragPaper.folder_id ?? null) !== activeFolderId
      ? activeFolderId
      : null

  /** 松开在右侧主区：若该区域当前就是悬停打开的目标文件夹，就把它移进去。 */
  const handleMainDrop = () => {
    const paper = dragPaper
    const target = activeFolderRef.current
    if (!paper || !target || (paper.folder_id ?? null) === target) return
    dropHandled.current = true
    const origin=dragOriginFolder.current
    setFolderLanding({folderId:target,paperIds:[paper.id],pending:true})
    void movePaper(paper.id, target,true).then((moved) => {
      if(moved){setQuery('');setFilter('all');setFolderLanding({folderId:target,paperIds:[paper.id],pending:false})}
      else {setFolderLanding(null);setActiveFolderId(origin)}
    })
  }

  const requestedPaper=useRef<string|null>(null)
  useEffect(()=>{const ready=(event:Event)=>{const {doc,id}=(event as CustomEvent<{doc:string;id:string}>).detail;if(requestedPaper.current==='syncv2-'+doc){requestedPaper.current=null;onOpenPaper(id)}};window.addEventListener('paperead:sync-v2-ready',ready);return()=>window.removeEventListener('paperead:sync-v2-ready',ready)},[onOpenPaper])
  const openPaper = (id: string) => {
    if (suppressClick.current) return
    if(isSyncV2Placeholder(id)){requestedPaper.current=id;void downloadSyncV2(id).then(localId=>{if(localId){requestedPaper.current=null;onOpenPaper(localId)}else notify('正在获取文献，下载完成后自动打开')}).catch(e=>notify(errorText(e),'err'));return}
    onOpenPaper(id)
  }

  /** 库内重排只在同一视图、且没有搜索/筛选时生效，避免打乱未显示的论文顺序。 */
  const canReorderHere =
    Boolean(dragPaper) &&
    dragOriginFolder.current === activeFolderId &&
    filter === 'all' &&
    !query.trim()
  const reorderScope = activeFolderId ?? 'all'

  const handleGridDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!dragPaper || dragOriginFolder.current !== activeFolderId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const target = (event.target as Element | null)?.closest?.('.paper-card')
    if (!target || target.classList.contains('add-card')) {
      clearMergeTarget()
      setInsertTarget(null)
      return
    }
    const id = target.getAttribute('data-paper-id')
    if (!id || id === dragPaper.id) {
      clearMergeTarget()
      setInsertTarget(null)
      return
    }
    const rect = target.getBoundingClientRect()
    const ratio=view==='list'?(event.clientY-rect.top)/rect.height:(event.clientX-rect.left)/rect.width
    const other=allPapers.find(row=>row.id===id)
    if(!activeFolderId && other && ratio>.23 && ratio<.77 &&
       canMobileMove(dragPaper,null) && canMobileMove(other,null)){
      setInsertTarget(null)
      armMergeTarget(id)
      return
    }
    clearMergeTarget()
    if(!canReorderHere){setInsertTarget(null);return}
    const position: 'before' | 'after' =
      view === 'list'
        ? event.clientY < rect.top + rect.height / 2
          ? 'before'
          : 'after'
        : event.clientX < rect.left + rect.width / 2
          ? 'before'
          : 'after'
    setInsertTarget((prev) =>
      prev && prev.id === id && prev.position === position
        ? prev
        : { id, position },
    )
  }

  const handleGridDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!dragPaper) return
    const rect = event.currentTarget.getBoundingClientRect()
    const inside =
      event.clientX > rect.left &&
      event.clientX < rect.right &&
      event.clientY > rect.top &&
      event.clientY < rect.bottom
    if (!inside) {clearMergeTarget();setInsertTarget(null)}
  }

  const handleGridDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!dragPaper || dragOriginFolder.current !== activeFolderId) return
    event.preventDefault()
    event.stopPropagation()
    const merged=mergeTargetRef.current
    if(merged){
      const other=allPapers.find(row=>row.id===merged.id)
      const source=dragPaper
      clearMergeTarget()
      setInsertTarget(null)
      dropHandled.current=true
      if(merged.ready&&other&&!mergeBusy.current){
        mergeBusy.current=true
        setDesktopMergeLanding({source,target:other})
        void mobileMerge(source,other).then(id=>{if(id)setActiveFolderId(id)}).finally(()=>{mergeBusy.current=false;setDesktopMergeLanding(null)})
      }
      return
    }
    if(!canReorderHere)return
    const paperId = dragPaper.id
    const target = insertTarget
    setInsertTarget(null)
    dropHandled.current = true
    const ids = visible.map((paper) => paper.id).filter((id) => id !== paperId)
    if (target && ids.includes(target.id)) {
      const at = ids.indexOf(target.id)
      ids.splice(target.position === 'after' ? at + 1 : at, 0, paperId)
    } else {
      ids.push(paperId)
    }
    const next = { ...manualOrder, [reorderScope]: ids }
    setManualOrder(next)
    saveManualOrder(next)
    setSort('manual')
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    let rows = allPapers.filter((p) => {
      const matchesFolder = activeFolderId
        ? p.folder_id === activeFolderId
        : !p.folder_id
      const projected=folderLanding?.pending&&folderLanding.folderId===activeFolderId&&folderLanding.paperIds.includes(p.id)
      if (!matchesFolder && p.id !== dragPaper?.id && !projected) {
        return false
      }
      if (q) {
        const hay = `${p.title} ${p.authors} ${p.filename ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (filter === 'ready') return p.status === 'ready'
      if (filter === 'reading') {
        const pct = p.read_pct ?? 0
        return pct > 0 && pct < 95
      }
      if (filter === 'unread') return !p.read_pct
      if (filter === 'finished') return (p.read_pct ?? 0) >= 95
      if (filter === 'untranslated') return p.translated === 0 && p.status === 'ready'
      if (filter === 'failed') return p.status === 'failed'
      return true
    })
    rows = [...rows].sort((a, b) => {
      if (sort === 'manual') {
        const order = manualOrder[mobile ? 'mobile:' + (activeFolderId ?? 'all') : (activeFolderId ?? 'all')] ?? []
        const rank = new Map(order.map((id, index) => [id, index]))
        const ra = rank.get(a.id)
        const rb = rank.get(b.id)
        if (ra === undefined && rb !== undefined) return 1
        if (ra !== undefined && rb === undefined) return -1
        if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb
        return b.created_at - a.created_at
      }
      if (sort === 'title') return a.title.localeCompare(b.title, 'zh')
      if (sort === 'pages') return b.pages - a.pages
      if (sort === 'read') return (b.read_at ?? 0) - (a.read_at ?? 0)
      return b.created_at - a.created_at
    })
    return rows
  }, [allPapers, query, filter, sort, activeFolderId, dragPaper?.id, manualOrder, mobile, folderLanding])


  const mobileRootPapers = useMemo(() => {
    if (!activeFolderId) return visible
    const q = query.trim().toLowerCase()
    const rows = allPapers.filter(p => !p.folder_id && (!q || `${p.title} ${p.authors} ${p.filename ?? ''}`.toLowerCase().includes(q)))
    const rank = new Map((manualOrder['mobile:all'] ?? []).map((id,i)=>[id,i]))
    return rows.sort((a,b)=>sort==='manual' ? (rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity) || b.created_at-a.created_at : sort==='title' ? a.title.localeCompare(b.title,'zh') : sort==='pages' ? b.pages-a.pages : sort==='read' ? (b.read_at??0)-(a.read_at??0) : b.created_at-a.created_at)
  }, [activeFolderId,visible,allPapers,query,sort,manualOrder])

  const canMobileMove = (paper: PaperRow, folderId: string | null) =>
    isSyncV2Placeholder(paper.id)?(!folderId||folders.some(f=>f.id===folderId)):
    isLocalLibraryDocument(paper.id) ? (!folderId || folders.some(f=>f.id===folderId)) :
      !offlineMode && papers.some(p=>p.id===paper.id) && !isLocalFolder(folderId)

  const mobileReorder = (order: {scope:string|null;kind:'paper'|'folder';ids:string[]}) => {
    const scope = order.kind === 'folder' ? 'mobile:folders' : 'mobile:'+(order.scope??'all')
    setManualOrder(prev=>{const next={...prev,[scope]:order.ids};saveManualOrder(next);return next})
    if (order.kind === 'paper') setSort('manual')
  }
  const mobileMerge = async (source: PaperRow, target: PaperRow): Promise<string|null> => {
    if(isSyncV2Placeholder(source.id)||isSyncV2Placeholder(target.id)){notify('请先下载文献原件后合并','err');return null}
    if(source.id===target.id||!canMobileMove(source,null)||!canMobileMove(target,null)){
      notify('当前文献暂时无法合并，请连接后重试','err');return null
    }
    const titles=[target.title,source.title]
    const name=uniqueFolderName(folderTitleHint(titles),foldersRef.current.map(f=>f.name))
    let folder:Folder|undefined
    const localRows=[target,source].filter(row=>isLocalLibraryDocument(row.id))
    const serverRows=[target,source].filter(row=>!isLocalLibraryDocument(row.id))
    const localOnly=serverRows.length===0
    const moved:PaperRow[]=[]
    try{
      folder=localOnly?createLocalFolder(name):await createFolder(name)
      // Connected documents move only folder metadata. Never transfer PDF/MD bytes.
      for(const paper of serverRows){await movePaperToFolder(paper.id,folder.id);moved.push(paper)}
      if(localRows.length)await moveLocalPdfs(localRows.map(row=>row.id),folder.id,true)
      setOfflineItems(prev=>prev.map(p=>localRows.some(row=>row.id===p.id)?{...p,folderId:folder!.id}:p))
      setPapers(prev=>prev.map(p=>serverRows.some(row=>row.id===p.id)?{...p,folder_id:folder!.id}:p))
      setFolders(prev=>[...prev.filter(f=>f.id!==folder!.id),folder!])
      setQuery('');setFilter('all');setFolderLanding({folderId:folder.id,paperIds:[target.id,source.id],pending:false})
      // A slow or unavailable model never delays the merge. A manual rename/delete
      // cancels the job, and only the configured text model receives two titles.
      const id=folder.id, controller=new AbortController()
      namingJobs.current.set(id,controller)
      const timeout=window.setTimeout(()=>controller.abort(),12000)
      void (async()=>{
        try{
          const proposed=await suggestFolderName(titles,controller.signal)
          if(!proposed||controller.signal.aborted||namingJobs.current.get(id)!==controller)return
          const current=foldersRef.current.find(f=>f.id===id)
          if(current?.name!==name)return
          const finalName=uniqueFolderName(proposed,foldersRef.current.filter(f=>f.id!==id).map(f=>f.name))
          if(finalName===name)return
          const write=Promise.resolve().then(()=>isLocalFolder(id)?renameLocalFolder(id,finalName):renameFolder(id,finalName))
          namingWrites.current.set(id,write)
          const renamed=await write
          setFolders(prev=>prev.map(f=>f.id===id&&f.name===name?{...f,name:renamed.name}:f))
        }catch{/* Keep the useful local fallback without an error toast. */}
        finally{
          window.clearTimeout(timeout)
          if(namingJobs.current.get(id)===controller)namingJobs.current.delete(id)
          namingWrites.current.delete(id)
        }
      })()
      return id
    }catch(error){
      if(folder){
        if(localOnly)await deleteLocalFolder(folder.id,[]).catch(()=>undefined)
        else{
          let restored=true
          for(const paper of moved){try{await movePaperToFolder(paper.id,paper.folder_id??null)}catch{restored=false}}
          if(restored)await deleteFolder(folder.id).catch(()=>undefined)
        }
      }
      void refresh();notify('合并失败：'+errorText(error),'err');return null
    }
  }

  const syncLabel=autoSyncStatus.issue==='authorization'?'需要重新连接':autoSyncStatus.paused?'同步暂停':autoSyncStatus.downloads.length?'同步中':autoSyncStatus.route&&autoSyncStatus.onlineDevices?'设备已连接':autoSyncStatus.enabled?'等待设备上线':'设备同步'
  const emptyMobileLibrary=mobile&&allPapers.length===0&&folderRows.length===0
  const libraryToolbar=(
        <div className="library-toolbar">
          <label className="tool">
            <span>筛选</span>
            <select aria-label="筛选" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              <option value="all">全部</option>
              <option value="reading">在读</option>
              <option value="unread">未读</option>
              <option value="finished">已读完</option>
              <option value="ready">已就绪</option>
              <option value="untranslated">未翻译</option>
              <option value="failed">解析失败</option>
            </select>
          </label>
          <label className="tool">
            <span>排序</span>
            <select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="recent">最近添加</option>
              <option value="read">最近阅读</option>
              <option value="title">标题</option>
              <option value="pages">页数</option>
              <option value="manual">自定义</option>
            </select>
          </label>
          <div className="tool view-toggle" role="group" aria-label="视图">
            <button data-active={view === 'grid'} onClick={() => setView('grid')} title="网格" aria-label="网格" aria-pressed={view === 'grid'}>
              <IconGrid />
            </button>
            <button data-active={view === 'list'} onClick={() => setView('list')} title="列表" aria-label="列表" aria-pressed={view === 'list'}>
              <IconRows />
            </button>
          </div>
          <button className="tool icon-only" onClick={() => setSettingsOpen(true)} title="设置">
            <IconSettings />
          </button>
          {mobile && (
            <button
              className="tool icon-only"
              onClick={() => setZoteroSyncOpen(true)}
              title="Zotero 双向同步"
            >
              <IconRefresh />
            </button>
          )}
        </div>
  )

  return (
    <div className="library workspace-glass workspace-library">
      <Sidebar
        active="library"
        count={allPapers.length}
        settingsOpen={settingsOpen}
        onNav={key => {
          if (settingsOpen) {
            setSettingsOpen(false)
            if (key === 'library') void refresh()
          }
          if (key !== 'library' || !settingsOpen) onNav(key)
        }}
        onSettings={() => setSettingsOpen(true)}
        folderSection={!mobile ? (
          <LibraryFolders
            folders={folderRows}
            totalCount={unfiledCount}
            activeFolderId={activeFolderId}
            loading={foldersLoading}
            error={folderError}
            dragPaperId={dragPaper?.id ?? null}
            canDropFolder={id=>!!dragPaper&&canMobileMove(dragPaper,id)&&dragPaper.folder_id!==id}
            dragPaperInFolder={Boolean(dragPaper?.folder_id)}
            dragOverFolderId={dragOverFolderId}
            springOpenFolderId={springOpenFolderId}
            onSelect={setActiveFolderId}
            onCreate={handleCreateFolder}
            onRename={handleRenameFolder}
            onDelete={(folder) => void handleDeleteFolder(folder)}
            onDragEnterFolder={setDragOverFolderId}
            onDragLeaveFolder={(folderId) =>
              setDragOverFolderId((prev) => (prev === folderId ? null : prev))
            }
            onDropFolder={handleDropOnFolder}
            onDropAll={handleDropAll}
            onSpringOpen={handleSpringOpenFolder}
          />
        ) : undefined}
      />

      <main
        className="library-main"
        data-folder-preview={Boolean(mainDropFolderId || folderLanding?.pending)}
        onDragOver={(event) => {
          if (!dragPaper) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }}
        onDrop={(event) => {
          if (!dragPaper) return
          event.preventDefault()
          handleMainDrop()
        }}
      >
        <header className="library-head">
          <div className="library-title">
            <div className="workspace-library-heading">
              <h1>{mobile ? '文献库' : selectedFolder?.name ?? '文献库'}</h1>
              {mobile ? (!emptyMobileLibrary&&<span className="mobile-library-count">{loading?'…':allPapers.length+' 篇'}</span>) : (
              <p>{!mobile && mainDropFolderId ? '预览 · 松手移入此文件夹' : !mobile && folderLanding?.folderId===activeFolderId ? (folderLanding.pending?'正在移入…':'✓ 已移入 '+folderLanding.paperIds.length+' 篇文献') : !mobile && selectedFolder ? '文件夹中的文献' : '把每一次阅读，沉淀为知识'} · {loading ? '加载中' : (mobile ? allPapers.length : folderPapers.length) + ' 篇'}</p>
              )}
              {(!mobile || autoSyncStatus.enabled || autoSyncStatus.issue === 'authorization') && <button type="button" className="sync-v2-library-indicator" data-warning={autoSyncStatus.issue==='authorization'} title={syncLabel} aria-label={syncLabel} onClick={()=>setDeviceSyncOpen(true)}>{mobile&&<IconRefresh/>}<i data-active={Boolean(autoSyncStatus.route&&autoSyncStatus.onlineDevices&&!autoSyncStatus.paused)}/>{!mobile&&<span>{syncLabel}</span>}</button>}

            </div>
          </div>
          <div className="library-head-actions">
            {mobile && <button className="mobile-import-more" aria-label="更多导入方式" aria-expanded={importMenu} onClick={() => setImportMenu(v => !v)}><IconMore /></button>}
            {mobile && importMenu && <div className="mobile-import-menu" role="menu">
              <button role="menuitem" onClick={() => { setImportMenu(false); syncInputRef.current?.click() }}>导入电脑同步包</button>
              <button role="menuitem" onClick={() => { setImportMenu(false); storyInputRef.current?.click() }}>从 StoryReader 导入</button>
              <button role="menuitem" disabled={offlineMode} onClick={() => { setImportMenu(false); remoteInputRef.current?.click() }}>上传 PDF / DOCX 到电脑端</button>
              <button role="menuitem" onClick={() => { setImportMenu(false); setZoteroSyncOpen(true) }}>Zotero / 文件同步</button>
            </div>}
            {!mobile && (
              <button
                className="btn ghost"
                data-tour="zotero-sync"
                onClick={() => setZoteroSyncOpen(true)}
                title="与 Zotero 云端双向同步文献、分类和 PDF"
              >
                Zotero 同步
              </button>
            )}

            {mobile && (
              <button
                className="btn ghost mobile-old-import"
                onClick={() => syncInputRef.current?.click()}
                disabled={syncImporting}
                title="导入电脑导出的 .paperead 同步包"
              >
                {syncImporting ? '导入中…' : '导入同步包'}
              </button>
            )}
            {mobile && (
              <input
                ref={syncInputRef}
                type="file"
                accept=".paperead,.zip,application/zip"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null
                  event.target.value = ''
                  void doImportSync(file)
                }}
              />
            )}
            {mobile && (
              <button
                className="btn ghost mobile-old-import"
                onClick={() => storyInputRef.current?.click()}
                disabled={importing}
                title="导入 StoryReader 导出的 JSON / TXT / Markdown"
              >
                {importing ? '导入中…' : '从 StoryReader 导入'}
              </button>
            )}
            <input
              ref={storyInputRef}
              type="file"
              accept=".json,.txt,.md,.markdown,application/json,text/plain"
              multiple
              hidden
              onChange={(e) => {
                void onStoryFiles(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />

            <button
              className="btn primary"
              data-tour="library-upload"
              aria-label={mobile?'导入文献':undefined}
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              title={mobile ? 'PDF / Markdown 本机导入；DOCX 经电脑转换后本机保存' : offlineMode ? '连上电脑端后才能上传新论文' : undefined}
            >
              {mobile ? <IconPlus /> : <IconUpload />} {uploading ? '导入中…' : mobile ? '导入' : '添加文章'}
            </button>
            <input
              ref={inputRef}
              data-library-file-import
              type="file"
              accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.md,.markdown,text/markdown,.zip,application/zip"
              multiple
              hidden
              onChange={(e) => {
                if(mobile)void importMobileFiles(Array.from(e.target.files ?? []));else void doUpload(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
            {mobile && <input ref={remoteInputRef} type="file" accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden onChange={e=>{void doUpload(Array.from(e.target.files??[]));e.target.value=''}}/>}
          </div>
        </header>


        {demoMode && (
          <div className="library-notice">{mobile?'当前为演示文献':<>
            本地服务未启动，当前展示内置示例。
            启动方式：<code>python -m server.main</code>（另开终端）
          </>}</div>
        )}

        {offlineMode && !mobile && (
          <div className="library-notice">
            {mobile ? '本机模式 · PDF、标注和文件夹保存在此设备。连接电脑后可使用完整翻译与同步。' : '已进入本机模式：连不上电脑端，这里显示已下载和导入的内容。'}
          </div>
        )}

        {!emptyMobileLibrary&&<div className="workspace-library-controls">
        <div className="library-search">
          <IconSearch />
          <input
            aria-label="搜索文献"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mobile?"搜索文献":"搜索标题、作者或文件名…"}
          />
          {!mobile&&<span className="search-count">{visible.length} 篇</span>}
        </div>

        {!mobile && libraryToolbar}

        </div>}

        {loading ? (
          <div className="library-empty" role="status">正在加载…</div>
         ) : mobile ? (
          <MobileLibraryGrid toolbar={libraryToolbar} folders={folderRows} allPapers={allPapers} rootPapers={mobileRootPapers} folderPapers={visible}
            activeFolderId={activeFolderId} view={view} canArrange={!uploading} canReorder={filter==='all'&&!query.trim()} folderOrder={manualOrder['mobile:folders']??[]}
            onOpenFolder={setActiveFolderId} onDragBegin={()=>setToast(null)} onImport={()=>inputRef.current?.click()} onCreate={handleCreateFolder}
            onRename={handleRenameFolder} onDelete={folder=>void handleDeleteFolder(folder)} onReorder={mobileReorder}
            onMove={async(paper,id)=>{
              if(id)setFolderLanding({folderId:id,paperIds:[paper.id],pending:true})
              const ok=await movePaper(paper.id,id,Boolean(id))
              if(ok&&id){setQuery('');setFilter('all')}
              setFolderLanding(ok&&id?{folderId:id,paperIds:[paper.id],pending:false}:null)
              return ok
            }} onMerge={mobileMerge} landing={folderLanding} canMove={canMobileMove}
            onBlocked={()=>notify('本机与电脑文献需分别整理；电脑文献需保持连接','err')}
            renderPaper={p=><PaperCard paper={p} view={view} onOpen={openPaper} onDelete={onDelete} onReparse={onReparse}
              folders={folderRows.filter(f=>canMobileMove(p,f.id))}
              onMoveToFolder={canMobileMove(p,null)?(paper,id)=>void movePaper(paper.id,id):undefined}
              downloading={Boolean(pdfBusy[p.id])} onDownloadPdf={offlineMode?undefined:onDownloadPdf}/>}
          />
        ) : visible.length === 0 ? (
          <div className="library-empty">
            {allPapers.length === 0 ? (
              offlineMode ? (
                <div className="folder-empty">
                  <IconFolder />
                  <b>本机还没有内容</b>
                  <span>{mobile ? '点击右上角导入文献，随时离线阅读和标注。' : '连上电脑后把论文「下载」到本机；也可以从 StoryReader 导入。'}</span>
                </div>
              ) : (
                <div className="dropzone" onClick={() => inputRef.current?.click()}>
                  <IconUpload />
                  <b>把 PDF / DOCX / Markdown / ZIP 拖到这里，或点击上传</b>
                  <span>支持多选。上传后会自动解析版面、图表和公式，随后可一键翻译。</span>
                </div>
              )
            ) : selectedFolder && folderPapers.length === 0 ? (
              <div className="folder-empty">
                <IconFolder />
                <b>这个文件夹还是空的</b>
                <span>{mobile ? '导入文献 或通过文献更多菜单移动到此文件夹' : '把论文拖到左侧文件夹里'}</span>
                <button className="btn primary" onClick={() => inputRef.current?.click()}>
                  添加文章
                </button>
              </div>
            ) : (
              <span>{mobile && !activeFolderId && !query ? '未归档中暂无文献，打开上方文件夹或导入文献' : '没有符合条件的文章'}</span>
            )}
          </div>
        ) : (
          <div
            className={`paper-grid ${view === 'list' ? 'is-list' : ''} ${
              gridAnimating ? 'is-switching' : ''
            }`}
            onDragOver={handleGridDragOver}
            onDragLeave={handleGridDragLeave}
            onDrop={handleGridDrop}
          >
            {visible.map((p) => (
              <PaperCard
                key={p.id}
                paper={p}
                view={view}
                onOpen={openPaper}
                onDelete={onDelete}
                onReparse={onReparse}
                draggable={!mobile && canMobileMove(p,null)}
                dragging={dragPaper?.id === p.id}
                insertPosition={insertTarget?.id === p.id ? insertTarget.position : null}
                mergeWith={desktopMergeLanding?.target.id===p.id?desktopMergeLanding.source:mergeTarget?.id===p.id&&mergeTarget.ready?dragPaper:null}
                landing={folderLanding?.folderId===activeFolderId&&folderLanding.paperIds.includes(p.id)?(folderLanding.pending?'pending':'done'):mainDropFolderId&&dragPaper?.id===p.id?'preview':undefined}
                onDragStart={handlePaperDragStart}
                onDragEnd={handlePaperDragEnd}
                folders={folderRows.filter(folder=>isLocalLibraryDocument(p.id)||!isLocalFolder(folder.id))}
                onMoveToFolder={
                  canMobileMove(p,null) ? (paper, folderId) => void movePaper(paper.id, folderId) : undefined
                }
                downloading={Boolean(pdfBusy[p.id])}
                onDownloadPdf={offlineMode ? undefined : onDownloadPdf}
              />
            ))}
            {!mobile && !offlineMode && (
              <button
                className="paper-card add-card"
                onClick={() => inputRef.current?.click()}
                title="添加文章"
              >
                <IconUpload />
                <span>添加文章</span>
              </button>
            )}
          </div>
        )}

        {!mobile && visible.length > 0 && <p className="library-end">- 没有更多文章了 -</p>}
      </main>

      {deviceSyncOpen && <Suspense fallback={null}><FileSyncDialog open={deviceSyncOpen} initialTarget="phone" onClose={()=>setDeviceSyncOpen(false)} onSynced={()=>void refresh()}/></Suspense>}
      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay-card">
            <IconUpload />
            <b>松开即可导入文献</b>

          </div>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}


      {settingsOpen && <Suspense fallback={null}>
      <SettingsDialog
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false)
          // 设置里可能刚联机并拉取了文献，关闭时刷新本机离线库
          void refresh()
        }}
        onSaved={() => notify('模型配置已更新')}
        onLibraryChanged={() => void refresh()}
      />
      </Suspense>}

      {zoteroSyncOpen && <Suspense fallback={null}>
      <FileSyncDialog
        open={zoteroSyncOpen}
        initialTarget="zotero"
        onClose={() => setZoteroSyncOpen(false)}
        onSynced={() => {
          void refresh()
        }}
      />
      </Suspense>}

    </div>
  )
}
