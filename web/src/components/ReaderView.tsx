import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { Block, Paper, ReaderContextItem, ReaderQuote, ReaderQuoteDraft, ViewMode } from '../types'
import { loadPaper, loadPaperPreview } from '../lib/api'
import { mergeExtractedMetadata } from '../lib/readerMetadata'
import { prefetchGuide } from './GuidePanel'
import { reparsePaper } from '../lib/library'
import { outlineOf } from '../lib/blocks'
import { keyPoints } from '../lib/assistant'
import {
  addAnnotation,
  ApiError,
  deleteAnnotation,
  extractHighlights,
  fetchTranslationManifest,
  getActiveTranslationJob,
  getEngineStatus,
  getTranslationJob,
  listAnnotations,
  listHighlights,
  resumeTranslationJob,
  saveProgress,
  startTranslationJob,
  translateStream,
  updateAnnotation,
  type Annotation,
  type ReadingHighlight,
  type TranslationJob,
  type TranslationManifest,
} from '../lib/library'
import { mediaUrl, isMobileShell } from '../lib/mobile'
import { useTabletWorkspace } from '../lib/tabletWorkspace'
import { serverReachable } from '../lib/connectivity'
import { canUseBackendPaper, canUseNativeLlm, isLocalReadingDocument } from '../lib/localLlm'
import { extractLocalHighlights, loadLocalHighlights } from '../lib/localReadingAi'
import { ensureLocalPdfText, hasOffline, readOffline, saveOfflineBlocks } from '../lib/offlineStore'
import { translatePagesLocal } from '../lib/localTranslate'
import { priorityBlocks } from '../lib/translationPriority'
import { mapRangeToOther, pairFits } from '../lib/align'
import { isDrawStrokeAnnotation, type AnnotationActions, type PdfTool } from './Annotations'
import { loadTargetLang } from '../lib/translation'
import {
  detectPaperLanguage,
  defaultAutoTranslateForPaper,
  sameLanguage,
  PAPER_LANG_LABELS,
  type PaperLang,
} from '../lib/paperLang'
import { loadAutoHighlights, loadAutoTranslate, loadDefaultReadingMode, loadPaperAutoTranslate, saveAutoHighlights, savePaperAutoTranslate } from '../lib/readingPrefs'
import {
  loadModelSettings,
  readyModel,
  syncVisionConfig,
  toPayload,
  visionModel,
  type ModelKind,
} from '../lib/settings'
import { TopBar } from './TopBar'
import { IconBack, IconCollapse } from './icons'
import { LeftPanel, PANEL_TABS, type TabKey } from './LeftPanel'
import { MobileDock } from './MobileDock'
import { TabletAnnotatedExport } from './TabletAnnotatedExport'
import { NotesDock } from './NotesDock'
import { Reader } from './Reader'
import { DualReader } from './DualReader'
import { PdfPaneChrome } from './PdfPaneChrome'

import { EngineDownloadDialog } from './EngineDownloadDialog'
import { TranslationSkeleton } from './TranslationSkeleton'
import { useMobilePdfTranslation } from './useMobilePdfTranslation'
import { MobilePdfTranslationPanel } from './MobilePdfTranslationPanel'
import { flowViewport, lastFlowIndex, stableJobProgress, translationEstimate, translationPollDelay, type ReaderJobProgress } from '../lib/readerFlow'
import { SettingsDialog } from './SettingsDialog'

// 原版 PDF 需要 pdf.js（体积不小）：只在切到 PDF 视图时才加载
const PdfPages = lazy(async () => {
  const mod = await import('./PdfPages')
  return { default: mod.PdfPages }
})

interface Props {
  paperId: string
  active?: boolean
  onTitle?: (id: string, title: string) => void
  onBack: () => void
}

const noticeActionText = { retry: '重试翻译', resume: '继续翻译', settings: '去设置', engine: '安装翻译引擎', reconnect: '重新连接' } as const

const PANEL_WIDTH_KEY = 'paperead.panelWidth'
const MIN_PANEL_WIDTH = 260
const MAX_PANEL_WIDTH = 640
const DEFAULT_PANEL_WIDTH = 344
// 窗口压到这么窄时自动收起左侧阅读栏，把宽度还给正文；拉宽后自动恢复。
// 阅读页整体带 120% 缩放，这里比较的是折算后的布局宽度。
const AUTO_COLLAPSE_WIDTH = 980

function readInitialTab(): TabKey {
  const q = new URLSearchParams(window.location.search).get('tab')
  return (PANEL_TABS.some((t) => t.key === q) ? q : 'chat') as TabKey
}

function readPanelWidth(): number {
  try {
    const width = Number(localStorage.getItem(PANEL_WIDTH_KEY))
    if (
      Number.isFinite(width) &&
      width >= MIN_PANEL_WIDTH &&
      width <= MAX_PANEL_WIDTH
    ) {
      return width
    }
  } catch {
    // 隐私模式读不到 localStorage：用默认宽度
  }
  return DEFAULT_PANEL_WIDTH
}

const PANEL_COLLAPSED_KEY = 'paperead.panelCollapsed'
const PDF_REVIEW_KEY = 'paperead.pdfReview'
/** PDF 模式不再绘制自动阅读重点高亮（仅重排视图保留），传空数组且复用同一引用避免多余重渲染 */
const EMPTY_READING_HIGHLIGHTS: ReadingHighlight[] = []

function readPanelCollapsed(): boolean {
  try {
    return localStorage.getItem(PANEL_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

/** PDF 审阅模式开关；关掉后原版视图恢复原来的单页居中布局。 */
function readPdfReview(): boolean {
  try {
    return localStorage.getItem(PDF_REVIEW_KEY) === '1'
  } catch {
    return false
  }
}

/** 阅读页的布局宽度：window.innerWidth 是视口宽，需按 ui-zoom 折算。 */
function readingLayoutWidth(): number {
  const zoom =
    Number.parseFloat(
      getComputedStyle(document.documentElement).zoom || '1',
    ) || 1
  return (document.documentElement.clientWidth || window.innerWidth) / zoom
}

/** 页面放大倍率：1 = 适配宽度，上限 3，按 1% 取整，滚轮和按钮共用。 */
function clampZoom(value: number): number {
  return Math.min(3, Math.max(1, Math.round(value * 100) / 100))
}

/**
 * 外部翻译引擎的阶段文案。
 *
 * PDF 全文翻译由 BabelDOC 完成，它按自己的阶段和段落推进；应用侧回填的
 * block 「已翻译段数」只是映射估算，不能当作真实计数，因此有阶段信息时
 * 一律展示引擎自己的进度，只有拿不到阶段（离线分块翻译）才回退到块数。
 */
function engineStageText(
  stage: string | undefined,
  stageDone: number | undefined,
  stageTotal: number | undefined,
  fallback: string,
): string {
  switch (stage) {
    case 'parse':
      return '正在解析版面'
    case 'translate':
      return stageTotal
        ? `正在翻译段落 ${stageDone ?? 0}/${stageTotal}`
        : '正在翻译段落'
    case 'typeset':
      return '正在排版译文'
    case 'save':
      return '正在保存译文 PDF'
    case 'done':
      return '正在回填译文'
    default:
      return fallback
  }
}

/** 改动发生时的完整界面快照：撤销后据此原样回到当时的视图与位置。 */
interface UndoViewSnapshot {
  pdfMode: boolean
  dualMode: boolean
  /** 双栏里是否显示左原文栏：false = 只看译文（译文单栏），true = 对照 */
  dualShowSource: boolean
  /** 重排视图当时的阅读模式：对照 / 译文 / 原文 */
  mode: ViewMode
}

/** 改动发生时所处的界面位置：撤销后据此回到当时的视图并定位。 */
interface UndoLocation {
  mode: 'pdf' | 'dual' | 'reflow'
  page?: number
  pdf_side?: 'source' | 'zh'
  block_id?: string
  /** 双栏下保持「对照 / 译文单栏」原形态，撤销不得把译文单栏切回对照 */
  dualShowSource?: boolean
  /** 重排视图恢复当时的阅读模式 */
  viewMode?: ViewMode
  /** 重排标注所在文本侧，作为旧条目的兜底恢复依据 */
  textSide?: 'en' | 'zh'
}

/** 撤销栈条目：撤销「新建 / 删除 / 修改颜色·批注等」这类标注操作。 */
type UndoEntry =
  | { type: 'create'; id: string; location: UndoLocation }
  | { type: 'remove'; data: Annotation; location: UndoLocation }
  | { type: 'update'; id: string; prev: Record<string, unknown>; location: UndoLocation }
  | {type:'ink-group';entries:{id:string;prev:Record<string,unknown>}[];location:UndoLocation}

/** 记录一次修改前的旧值，只取本次 patch 涉及的字段。 */
function undoPatchOf(item: Annotation | undefined, patch: Record<string, unknown>) {
  const prev: Record<string, unknown> = {}
  if (!item) return prev
  if ('color' in patch) prev.color = item.color
  if ('note' in patch) prev.note = item.note
  if ('strokes' in patch) prev.strokes = item.strokes ?? []
  if ('rects' in patch) prev.rects = item.rects ?? []
  if ('line_style' in patch) prev.line_style = item.line_style ?? null
  if ('url' in patch) prev.url = item.url ?? null
  if ('link_page' in patch) prev.link_page = item.link_page ?? null
  return prev
}

/** 把一条已有标注还原成可重新入库的输入（撤销删除时用）。 */
function annotationInputOf(item: Annotation): Parameters<typeof addAnnotation>[1] {
  return {
    block_id: item.block_id,
    source: item.source,
    start: item.start,
    end: item.end,
    quote: item.quote,
    color: item.color,
    kind: item.kind,
    line_style: item.line_style ?? null,
    note: item.note,
    pair: item.pair ?? null,
    page: item.page ?? undefined,
    rects: item.rects ?? undefined,
    strokes: item.strokes ?? undefined,
    pdf_side: item.pdf_side ?? undefined,
    url: item.url ?? null,
    link_page: item.link_page ?? null,
  } as Parameters<typeof addAnnotation>[1]
}

export function ReaderView({ paperId, onBack, active = true, onTitle }: Props) {
  const [paper, setPaper] = useState<Paper | null>(null)
  const [pdfDirectoryDoc, setPdfDirectoryDoc] = useState<{ paperId: string; doc: PDFDocumentProxy } | null>(null)
  const captureDirectoryDoc = useCallback((doc: PDFDocumentProxy) => setPdfDirectoryDoc({paperId, doc}), [paperId])
  const [error, setError] = useState('')
  const [parsing, setParsing] = useState(false)
  const [blocksReady, setBlocksReady] = useState(false)
  const [parseError, setParseError] = useState('')
  const [localReflowNotice, setLocalReflowNotice] = useState('')
  const [loadEpoch, setLoadEpoch] = useState(0)
  const retryParse = async () => {
    setParseError('')
    setParsing(true)
    if (paperId.startsWith('localpdf-')) { setLoadEpoch(n=>n+1); return }
    try {
      const cfg = visionModel()
      await reparsePaper(paperId, cfg ? toPayload(cfg) : null)
      setLoadEpoch(n => n + 1)
    } catch (e) {
      setParseError(e instanceof Error ? e.message : String(e))
      setParsing(false)
    }
  }
  useEffect(() => {
    if (paper?.title) onTitle?.(paperId, paper.title)
  }, [paper?.title, onTitle, paperId])
  const [mode, setMode] = useState<ViewMode>(loadDefaultReadingMode)
  const [scale, setScale] = useState(1)
  const [activeId, setActiveId] = useState('')
  const [visiblePage, setVisiblePage] = useState(1)
  const [visibleBlocks, setVisibleBlocks] = useState<string[]>([])
  const [translationRetry, setTranslationRetry] = useState(0)
  const [translationFailures, setTranslationFailures] = useState<Record<string, number>>({})
  const translationFailuresRef = useRef(translationFailures)
  translationFailuresRef.current = translationFailures
  // 可译清单与验收报告：全文翻译的 pending / 失败 / 覆盖率都以服务端为准
  const [translationManifest, setTranslationManifest] = useState<TranslationManifest | null>(null)
  // 服务端任务进度：段数与进度条只认它。本地 blocks 里的译文还混着阅读流
  // 按页翻译写回的块（不可译块也可能带译文），拿它当任务进度会虚高。
  // PDF 全文翻译走外部引擎，块数只是映射估计值；引擎自己上报的 stage 才是准确口径。
  const [jobProgress, setJobProgress] = useState<ReaderJobProgress | null>(null)
  const [translationNotice, setTranslationNotice] = useState<{
    tone: 'info' | 'warn' | 'error'
    text: string
    detail?: string
    action?: 'retry' | 'settings' | 'resume' | 'engine' | 'reconnect'
  } | null>(null)
  const noticeRef = useRef(translationNotice)
  noticeRef.current = translationNotice
  const [engineDialogOpen, setEngineDialogOpen] = useState(false)
  const reconnectJob = useRef<{ job: TranslationJob; cursor: number } | null>(null)
  const manifestStatus = useMemo(
    () =>
      new Map(
        (translationManifest?.blocks ?? []).map((row) => [row.id, row.status] as const),
      ),
    [translationManifest],
  )
  const [settledPage, setSettledPage] = useState(1)
  const [pageTranslating, setPageTranslating] = useState(false)
  const [fullTranslating, setFullTranslating] = useState(false)
  const activeRef = useRef(active)
  activeRef.current = active
  // 全文翻译刚点击、清单与任务还没落地的瞬间：骨架直接进「翻译中」而不是「未开始」
  const [translateStarting, setTranslateStarting] = useState(false)
  // 估时只在译文栏状态中展示，不遮挡原文。
  const [estimate, setEstimate] = useState('')
  // 本机副本：页图、PDF 直链，以及来源（StoryReader 导入的书没有 PDF）
  const [pageUrls, setPageUrls] = useState<Record<number, string>>({})
  const [localKind, setLocalKind] = useState<'none' | 'paper' | 'storyreader'>('none')
  const [localPdfUrl, setLocalPdfUrl] = useState<string | null>(null)
  // 示例数据只有 paper.json，没有 PDF 可看
  const pdfHref = localPdfUrl ?? mediaUrl(`/api/papers/${encodeURIComponent(paperId)}/file`)
  const canShowPdf = paperId !== 'demo' && localKind !== 'storyreader'
  // 默认进入原文（PDF）阅读；双栏 / 重排通过 URL 参数显式进入
  const [pdfMode, setPdfMode] = useState(() => {
    if (paperId === 'demo') return false
    if (paperId.startsWith('localpdf-')) return true
    const view = new URLSearchParams(window.location.search).get('view')
    return view !== 'dual' && view !== 'reflow'
  })
  // 全文翻译双栏：左原 PDF、右按块流式译文；与 pdfMode 互斥
  const [dualMode, setDualMode] = useState(
    () =>
      paperId !== 'demo' && !paperId.startsWith('localpdf-') &&
      new URLSearchParams(window.location.search).get('view') === 'dual',
  )
  // Synchronous navigation intent prevents a late translation callback from reopening a view.
  const readerViewIntent = useRef<'source' | 'dual' | 'reflow'>(dualMode ? 'dual' : pdfMode ? 'source' : 'reflow')
  // 双栏模式临时折叠阅读助手：只影响本次模式，不写入用户偏好
  const [dualCollapsed, setDualCollapsed] = useState(
    () =>
      paperId !== 'demo' && !paperId.startsWith('localpdf-') &&
      new URLSearchParams(window.location.search).get('view') === 'dual',
  )
  // 原版 PDF 的显示宽度与当前页码；页码跟着 PDF 滚动更新，顶栏显示 P{n}
  const initialExpanded =
    new URLSearchParams(window.location.search).get('full') === '1'
  const [pdfWidth, setPdfWidth] = useState(initialExpanded ? 1200 : 1000)
  const [pdfPage, setPdfPage] = useState(1)
  // 右栏译文 PDF 的起始页：只在进入双栏那一刻取一次，之后完全交给滚动联动
  const [dualStartPage, setDualStartPage] = useState(1)
  // 默认只占右侧阅读区、保留左侧功能面板；展开后才占满整行
  const [pdfExpanded, setPdfExpanded] = useState(initialExpanded)
  // 审阅模式：在 PDF 页面右侧按位置渲染每条批注
  const [pdfReview, setPdfReview] = useState(readPdfReview)
  // 窄屏没有放右侧批注栏的位置：审阅模式改由底部「批注」抽屉承载
  const tabletWorkspace = useTabletWorkspace()
  const [tabletFocus,setTabletFocus] = useState(false)
  const focusOnly = tabletWorkspace && active && tabletFocus
  const exitTabletFocus = useCallback(()=>setTabletFocus(false),[])
  const enterTabletFocus = useCallback(()=>setTabletFocus(true),[])
  useEffect(()=>{if(!tabletWorkspace||!active)setTabletFocus(false)},[tabletWorkspace,active])
  useEffect(()=>{if(!focusOnly)return;const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();exitTabletFocus()}};window.addEventListener('keydown',key,true);return()=>window.removeEventListener('keydown',key,true)},[focusOnly,exitTabletFocus])
  const [narrowLayout, setNarrowLayout] = useState(
    () =>
      typeof window !== 'undefined' &&
      (isMobileShell() || window.matchMedia('(max-width: 860px)').matches),
  )

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 860px)')
    const onChange = () => setNarrowLayout(isMobileShell() || mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  // 面板里点目录/重点/图表时，PDF 视图要滚到对应页
  const [pdfJump, setPdfJump] = useState<{ page: number; token: number } | null>(null)
  const jumpSeq = useRef(0)
  // 设置只由用户点齿轮/侧栏打开；刷新页面不自动弹
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [connectionSettings, setConnectionSettings] = useState(false)
  const [configured, setConfigured] = useState(() =>
    Boolean(readyModel(loadModelSettings(), 'answer')),
  )
  const [settingsKind, setSettingsKind] = useState<ModelKind>('answer')
  const [settingsVersion, setSettingsVersion] = useState(0)
  const formulaConfigured = useMemo(() => Boolean(visionModel()), [settingsVersion])
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  // 撤销栈：记录用户对标注的新建/删除/颜色·批注修改，Ctrl+Z 或顶栏按钮回退一步
  const undoStackRef = useRef<UndoEntry[]>([])
  const [canUndo, setCanUndo] = useState(false)
  const annotationsRef = useRef<Annotation[]>([])
  useEffect(() => {
    annotationsRef.current = annotations
  }, [annotations])
  const pushUndo = useCallback((entry: UndoEntry) => {
    undoStackRef.current.push(entry)
    if (undoStackRef.current.length > 100) undoStackRef.current.shift()
    setCanUndo(true)
  }, [])
  // 切换论文时清空撤销栈，避免把上篇论文的标注 ID 撤到本篇
  useEffect(() => {
    undoStackRef.current = []
    setCanUndo(false)
  }, [paperId])
  // 撤销定位用：记录改动发生瞬间的完整界面状态，撤销后原样切回该界面
  // 初始值只用于挂载瞬间，effect 会在首次渲染后同步为真实状态
  const undoViewRef = useRef<UndoViewSnapshot>({
    pdfMode,
    dualMode,
    dualShowSource: true,
    mode,
  })

  const locationOfAnnotation = useCallback(
    (item: Annotation, view: UndoViewSnapshot = undoViewRef.current): UndoLocation => {
      if (item.page) {
        return {
          mode: view.dualMode ? 'dual' : 'pdf',
          page: item.page,
          pdf_side: item.pdf_side === 'zh' ? 'zh' : 'source',
          dualShowSource: view.dualShowSource,
        }
      }
      return {
        mode: 'reflow',
        block_id: item.block_id,
        viewMode: view.mode,
        textSide: item.source,
      }
    },
    [],
  )
  const [highlights, setHighlights] = useState<ReadingHighlight[]>([])
  const [autoHighlights, setAutoHighlights] = useState(loadAutoHighlights)
  const [autoTranslate, setAutoTranslate] = useState(loadAutoTranslate)
  // 当前目标译文语种：与原文语种一致时默认不自动翻译
  const [targetLang, setTargetLang] = useState(loadTargetLang)
  const [serverTranslatedPdfReady, setTranslatedPdfReady] = useState(false)
  const localPdfRemote = isMobileShell() && paperId.startsWith('localpdf-')
  const mobilePdfTranslation = useMobilePdfTranslation({
    enabled:localPdfRemote, paperId, lang:targetLang, pdfUrl:localPdfUrl,
    pages:paper?.page_count||0, entered:dualMode,
  })
  const translatedPdfReady = localPdfRemote ? Boolean(mobilePdfTranslation.url) : serverTranslatedPdfReady
  const [translatedPdfVersion, setTranslatedPdfVersion] = useState(0)
  // 该论文是否已产出译文 PDF：决定原文页顶栏是「PDF 翻译」入口还是「原文 / 译文 / 对照」三态。
  // null = 探测中（避免入口先闪一下再切换）。
  const [hasTranslatedPdf, setHasTranslatedPdf] = useState<boolean | null>(null)
  const [pdfBuilding, setPdfBuilding] = useState(false)
  // 双栏：左原文栏默认显示、滚动默认联动；关掉原文后译文占满
  const [dualShowSource, setDualShowSource] = useState(()=>!isMobileShell() || window.innerWidth>=760)
  const [dualSync, setDualSync] = useState(true)
  // 撤销快照随界面状态实时更新：撤销后要回到标注发生时的那套界面
  useEffect(() => {
    undoViewRef.current = { pdfMode, dualMode, dualShowSource, mode }
  }, [pdfMode, dualMode, dualShowSource, mode])
  // 对照模式下右侧浮动的「备注」面板是否展开（进入双栏时默认展开）
  const [notesDockOpen, setNotesDockOpen] = useState(false)
  // 双栏左右栏各自的页面放大倍率：1 = 适配列宽；参考独立 PDF 阅读器，左右可分别调整
  const [dualZoomLeft, setDualZoomLeft] = useState(1)
  const [dualZoomRight, setDualZoomRight] = useState(1)
  // 双栏分栏比例（默认 0.5 居中，可拖动分隔条调整）；顶栏两栏头部按此对齐
  const [dualSplit, setDualSplit] = useState(0.5)
  // 右栏（译文）当前页码：两栏可独立滚动，各自页码分别监视自己的 PDF
  const [dualPageRight, setDualPageRight] = useState(1)
  const restoreMobileDual = useRef(false)
  useEffect(()=>{
    if(!isMobileShell() || !dualMode)return
    const mq=window.matchMedia('(min-width:760px)')
    const resize=()=>{
      if(!mq.matches && dualShowSource){restoreMobileDual.current=true;setDualShowSource(false)}
      else if(mq.matches && restoreMobileDual.current){restoreMobileDual.current=false;setVisiblePage(dualPageRight);setPdfPage(dualPageRight);setDualShowSource(true)}
    }
    mq.addEventListener('change',resize)
    return()=>mq.removeEventListener('change',resize)
  },[dualMode,dualShowSource,dualPageRight])

  // 原版 PDF 的放大倍率与标注工具：Ctrl+滚轮改倍率，顶栏工具条切换手型/标注/绘制
  const [pdfZoom, setPdfZoom] = useState(1)
  const [pdfTool, setPdfTool] = useState<PdfTool | null>(null)
  const [reflowTool, setReflowTool] = useState<PdfTool | null>(null)
  const tabletPenInitialized = useRef(false)
  useEffect(() => {
    if (!tabletWorkspace || (!pdfMode && !dualMode) || tabletPenInitialized.current) return
    tabletPenInitialized.current = true
    setPdfTool(current => current ?? 'pen')
  }, [tabletWorkspace, pdfMode, dualMode])

  // 译文 PDF：P2 生成的页级回填产物，右栏直接用 pdf.js 渲染它
  const translatedPdfUrl = localPdfRemote ? mobilePdfTranslation.url :
    paperId !== 'demo'
      ? `/api/papers/${encodeURIComponent(paperId)}/translated-pdf?lang=${encodeURIComponent(targetLang)}&v=${translatedPdfVersion}`
      : ''
  // 译文页图：双栏右侧的视觉层（PNG 由后端 PyMuPDF 预渲染并缓存），
  // 宽度按「显示宽度 × 整站 1.2 缩放 × 2 倍像素」取，保证高 DPI 下不发虚。
  const translatedPageUrls = useMemo(() => {
    if(localPdfRemote)return {}
    const map: Record<number, string> = {}
    const count = Math.max(1, paper?.page_count || 1)
    for (let n = 1; n <= count; n += 1) {
      map[n] = mediaUrl(
        `/api/papers/${encodeURIComponent(paperId)}/translated-page/${n}.png?lang=${encodeURIComponent(targetLang)}&width=1800&v=${translatedPdfVersion}`,
      )
    }
    return map
  }, [paper?.page_count, paperId, targetLang, translatedPdfVersion, localPdfRemote])
  // 当前论文原文语种：中文文献打开时默认关掉自动翻译
  const [paperLang, setPaperLang] = useState<PaperLang>('unknown')
  // 示例数据没有后端，标注/进度只在真实论文上启用
  const annotationsEnabled = paperId !== 'demo'
  const [panelWidth, setPanelWidth] = useState(readPanelWidth)
  const [panelCollapsed, setPanelCollapsed] = useState(readPanelCollapsed)
  // 窗口太窄时自动折叠侧栏：只影响本次窗口尺寸，不覆盖用户手动折叠偏好
  const [autoCollapsed, setAutoCollapsed] = useState(
    () =>
      typeof window !== 'undefined' &&
      readingLayoutWidth() < AUTO_COLLAPSE_WIDTH,
  )
  // 用户在窄屏手动展开过：直到窗口重新变宽前都不再自动收起
  const narrowPanelOverride = useRef(false)
  const panelHidden = isMobileShell() || panelCollapsed || autoCollapsed || (dualCollapsed && dualShowSource)
  const comparingPdf = dualMode && dualShowSource
  const [comparisonAssistantMounted, setComparisonAssistantMounted] = useState(false)
  useEffect(() => {
    // 首次打开再加载导读，之后用 CSS 隐藏侧栏，保留当前标签与滚动位置。
    if (comparingPdf && !panelHidden) setComparisonAssistantMounted(true)
  }, [comparingPdf, panelHidden])
  const [panelTab, setPanelTab] = useState<TabKey>(readInitialTab)
  useEffect(() => {
    if (!active) return
    const url = new URL(window.location.href)
    if (url.searchParams.get('p') !== paperId) return
    url.searchParams.set('view', dualMode ? 'dual' : pdfMode ? 'pdf' : 'reflow')
    if (pdfExpanded) url.searchParams.set('full', '1')
    else url.searchParams.delete('full')
    url.searchParams.set('tab', panelTab)
    window.history.replaceState({}, '', url)
  }, [active, paperId, dualMode, pdfMode, pdfExpanded, panelTab])
  // 双击正文高亮后要聚焦的批注条：at 让连续双击同一条也能重新滚动
  const [focusAnnotation, setFocusAnnotation] = useState<{
    id: string
    at: number
  } | null>(null)
  // 双击自动阅读重点后要聚焦的条目
  const [focusHighlight, setFocusHighlight] = useState<{
    id: string
    at: number
  } | null>(null)
  // 阅读页点图表/公式旁的小圆圈 → 加入左侧问答附录
  const [contextItems, setContextItems] = useState<ReaderContextItem[]>([])
  const contextIds = useMemo(
    () => new Set(contextItems.map((item) => item.id)),
    [contextItems],
  )
  // 划词点「提问」→ 引用片段带到左侧问答面板
  const [quotes, setQuotes] = useState<ReaderQuote[]>([])
  // at 变化时问答面板聚焦输入框（连续划词也能重新聚焦）
  const [quoteFocus, setQuoteFocus] = useState<{ at: number } | null>(null)
  const [resizingPanel, setResizingPanel] = useState(false)
  const panelWidthRef = useRef(panelWidth)
  const dragRef = useRef<{
    startX: number
    startWidth: number
    zoom: number
  } | null>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const savedScroll = useRef(0)
  const restored = useRef(false)
  const paperRef = useRef<Paper | null>(null)
  const pageById = useRef<Map<string, number>>(new Map())
  const requested = useRef<Set<number>>(new Set())
  const abortRef = useRef<AbortController | null>(null)
  // 全文翻译与按页翻译分开中止：滚动换页只中止按页流，不能把整篇任务打断。
  const fullAbortRef = useRef<AbortController | null>(null)
  const fullRunning = useRef(false)
  // 轮询 token：换论文/卸载时只让前端停止轮询，服务端任务继续跑。
  const pollTokenRef = useRef(0)
  const inFlight = useRef(false)
  const inFlightPages = useRef<number[]>([])
  const inFlightBlocks = useRef<string[]>([])
  const queued = useRef<{ pages: number[]; ids?: string[] } | null>(null)
  // 供异步的翻译流读取最新开关：await 期间用户关掉自动翻译时，
  // 旧闭包里的 autoTranslate 仍是 true，必须用 ref 复检才能拦住。
  const autoTranslateRef = useRef(autoTranslate)
  /** 已经提取过阅读重点的页（服务端也会去重，这里只减少请求） */
  const extractedPages = useRef<Set<number>>(new Set())
  const requestingHighlights = useRef<Set<number>>(new Set())
  const highlightFailures = useRef<Map<number,number>>(new Map())

  /** 切换当前论文的自动翻译：关闭时立刻中止正在跑的翻译流 */
  const applyAutoTranslate = useCallback((enabled: boolean) => {
    setAutoTranslate(enabled)
    autoTranslateRef.current = enabled
    if (!enabled) {
      abortRef.current?.abort()
      abortRef.current = null
      queued.current = null
      // 关闭后重新打开时要能重新请求；同时立刻收起「翻译中」状态，
      // 不等被 abort 的流在自己的 finally 里才复位。
      requested.current.clear()
      setPageTranslating(false)
    }
  }, [])

  useEffect(() => {
    autoTranslateRef.current = autoTranslate
  }, [autoTranslate])

  /** 按论文语种给出默认值：与目标译文语种一致就关闭，不一致才自动翻译（尊重总开关） */
  const adoptPaperLanguage = useCallback((next: Paper) => {
    const lang = detectPaperLanguage(next)
    const target = loadTargetLang()
    setPaperLang(lang)
    setTargetLang(target)
    const manual = loadPaperAutoTranslate(paperId)
    applyAutoTranslate(
      manual ?? defaultAutoTranslateForPaper(lang, loadAutoTranslate(), target),
    )
  }, [paperId, applyAutoTranslate])

  /** 顶栏手动切换：只记这篇论文，不改全局总开关 */
  const toggleAutoTranslate = useCallback(() => {
    const next = !autoTranslate
    applyAutoTranslate(next)
    if (paperId !== 'demo') savePaperAutoTranslate(paperId, next)
  }, [autoTranslate, applyAutoTranslate, paperId])

  /** 拉取服务端可译清单；失败不打断阅读，沿用上一次结果。 */
  const refreshTranslationManifest = useCallback(async () => {
    if (paperId === 'demo' || isLocalReadingDocument(paperId)) return null
    if (!await canUseBackendPaper(paperId, await hasOffline(paperId))) return null
    try {
      const manifest = await fetchTranslationManifest(paperId, loadTargetLang())
      setTranslationManifest(manifest)
      return manifest
    } catch {
      return null
    }
  }, [paperId])

  useEffect(() => {
    if (paperId === 'demo' || paperId.startsWith('localpdf-')) return
    void refreshTranslationManifest()
  }, [paperId, targetLang, refreshTranslationManifest])

  // 探测该论文是否已有译文 PDF：已翻译的原文页直接展示「原文 / 译文 / 对照」三态，
  // 不必先点一次「PDF 翻译」。产物为空（含离线 / 无 PDF 副本）时回退到原有入口。
  const paperLoaded = paper !== null
  useEffect(() => {
    if (dualMode) return // The explicit dual entry owns artifact confirmation.
    if (!paperLoaded || paperId === 'demo' || paperId.startsWith('localpdf-') || localKind === 'storyreader') {
      setHasTranslatedPdf(false)
      return
    }
    let alive = true
    setHasTranslatedPdf(null)
    fetch(
      `/api/papers/${encodeURIComponent(paperId)}/translated-pdf?lang=${encodeURIComponent(targetLang)}`,
      { method: 'HEAD', signal: AbortSignal.timeout(10000) },
    )
      .then((res) => {
        if (alive && (res.ok || res.status === 404)) setHasTranslatedPdf(res.ok)
      })
      .catch(() => {
        // Connection issues do not prove a cached PDF is missing.
      })
    return () => {
      alive = false
    }
  }, [paperLoaded, paperId, targetLang, localKind, dualMode])

  // 本次会话内翻译产出译文 PDF 后，原文页也同步显示三态（无需重新探测）。
  useEffect(() => {
    if (translatedPdfReady) setHasTranslatedPdf(true)
  }, [translatedPdfReady])

  // Only an active desktop reader with a confirmed existing translated
  // artifact warms the PDF renderer. Home/library startup remains lazy.
  useEffect(() => {
    if (!active || isMobileShell() || hasTranslatedPdf !== true) return
    void import('./PdfPages').catch(() => {})
  }, [active, hasTranslatedPdf])

  /** A definitive 404 is different from a temporarily unreachable server.
   * Never launch another paid translation just because HEAD timed out. */
  const checkTranslatedPdf = useCallback(async (lang: string): Promise<'ready' | 'missing' | 'unavailable'> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const result = await fetch(
          `/api/papers/${encodeURIComponent(paperId)}/translated-pdf?lang=${encodeURIComponent(lang)}`,
          { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(10000) },
        )
        if (loadTargetLang() !== lang) return 'unavailable'
        if (result.ok) {
          setHasTranslatedPdf(true)
          setTranslatedPdfReady(true)
          return 'ready'
        }
        if (result.status === 404) {
          setHasTranslatedPdf(false)
          setTranslatedPdfReady(false)
          return 'missing'
        }
      } catch { /* retry connection once */ }
      if (attempt === 0) await new Promise(resolve => window.setTimeout(resolve, 600))
    }
    return 'unavailable'
  }, [paperId])

  /** 把服务端任务返回的新块合并进 paper；轮询与重连共用。 */
  const applyTranslationBlocks = useCallback(
    (blocks: Record<string, unknown>[], lang: string) => {
      if (!blocks.length) return
      const updates = new Map(
        blocks.map((item) => [
          String((item as { id?: string }).id),
          item as unknown as Block,
        ]),
      )
      setPaper((prev) =>
        prev
          ? {
              ...prev,
              translation_lang: lang,
              blocks: prev.blocks.map((b) => updates.get(b.id) ?? b),
            }
          : prev,
      )
    },
    [],
  )

  /**
   * 轮询服务端任务。组件卸载/切论文只停止轮询，不取消服务端任务；
   * 重新进入论文时由 active-job 副作用自动接上。
   */

  const pollTranslationJob = useCallback(
    async (job: TranslationJob, cursor = 0) => {
      if (fullRunning.current) return
      const token = ++pollTokenRef.current
      reconnectJob.current = null
      setTranslationNotice(null)
      fullRunning.current = true
      setTranslateStarting(false)
      setFullTranslating(true)
      let jobCursor = cursor
      let latest = job
      let failures = 0
      try {
        while (pollTokenRef.current === token) {
          let data: TranslationJob
          try {
            data = await getTranslationJob(paperId, job.job_id, jobCursor, AbortSignal.timeout(12000))
            if (pollTokenRef.current !== token) return
            if (failures) setTranslationNotice(null)
            failures = 0
          } catch (error) {
            if (pollTokenRef.current !== token) return
            const delay = translationPollDelay(error, failures++)
            if (delay === null) throw error
            setTranslationNotice(prev => prev?.tone === 'info' && prev.text === '正在重新连接翻译任务…' ? prev :
              { tone: 'info', text: '正在重新连接翻译任务…' })
            await new Promise(resolve => window.setTimeout(resolve, delay))
            continue
          }
          latest = data
          if (loadTargetLang() !== data.lang) return
          applyTranslationBlocks(data.blocks ?? [], data.lang)
          jobCursor = data.next_cursor ?? jobCursor
          setJobProgress(prev => stableJobProgress(prev, {
            done: data.done, total: data.total, failed: data.failed,
            stage: data.stage, stageDone: data.stage_done, stageTotal: data.stage_total,
          }))
          if (data.status === 'running' || data.status === 'queued') {
            await new Promise((resolve) => window.setTimeout(resolve, activeRef.current ? 1200 : 4000))
            continue
          }
          break
        }
        if (pollTokenRef.current !== token) return
        // An existing text report is not proof of a generated PDF. Check the
        // actual artifact only after terminal success (including partial).
        if (latest.status === 'succeeded' || latest.status === 'partial') {
          setPdfBuilding(true)
          const ready = await checkTranslatedPdf(latest.lang)
          if (pollTokenRef.current !== token) return
          if (ready === 'ready') {
            setTranslatedPdfVersion(v => v + 1)
            setTranslationNotice(null)
          } else if (ready === 'unavailable') {
            reconnectJob.current = { job: latest, cursor: jobCursor }
            setTranslationNotice({ tone: 'warn', text: '翻译已结束，暂时无法确认译文文件。', action: 'reconnect' })
          } else {
            setTranslationNotice({
              tone: 'error',
              text: '译文 PDF 未生成，已译正文保留。请重试生成 PDF。',
              action: 'retry',
            })
          }
        } else if (latest.status === 'paused') {
          setTranslationNotice({
            tone: 'warn', text: '翻译任务已暂停，进度已保存。', detail: latest.error?.message,
            action: latest.error?.code === 'engine_missing' ? 'engine' : 'resume',
          })
        } else if (latest.status === 'failed') {
          setTranslationNotice({
            tone: 'error', text: '译文暂未完成，已译正文保留。', detail: latest.error?.message,
            action: latest.error?.code === 'engine_missing' ? 'engine' : ['auth', 'quota'].includes(latest.error?.code ?? '') ? 'settings' : 'retry',
          })
        } else if (latest.status === 'cancelled') {
          setTranslationNotice({ tone: 'warn', text: '翻译任务已取消，已译部分保留。', action: 'retry' })
        }
      } catch (e) {
        if (pollTokenRef.current === token) {
          const msg = e instanceof Error ? e.message : String(e)
          const missingJob = e instanceof ApiError && e.status === 404
          reconnectJob.current = missingJob ? null : { job: latest, cursor: jobCursor }
          setTranslationNotice({ tone: 'warn', text: missingJob ? '找不到之前的翻译任务，请重新检查。' : '暂时无法查看翻译进度，后台任务可能仍在运行。', detail: msg, action: missingJob ? 'retry' : 'reconnect' })
        }
      } finally {
        if (pollTokenRef.current === token) {
          fullRunning.current = false
          setFullTranslating(false)
          setPdfBuilding(false)
          setJobProgress(null)
          setEstimate('')
          void refreshTranslationManifest()
        }
      }
    },
    [paperId, applyTranslationBlocks, checkTranslatedPdf, refreshTranslationManifest],
  )

  // Only PDF view navigation chooses a view. This async routine may reconnect
  // or start a job but must never pull the user out of original/reflow reading.
  const pdfStartPending = useRef(false)
  const translateAll = useCallback(
    async (_action: 'toggle' | 'enter' = 'enter', opts?: { force?: boolean }) => {
      if (localPdfRemote || readerViewIntent.current !== 'dual' || paperId === 'demo' ||
          pdfStartPending.current || fullRunning.current) return
      const current = paperRef.current
      if (!current) return
      const targetLangNow = loadTargetLang()
      const stillRequested = () => readerViewIntent.current === 'dual' && loadTargetLang() === targetLangNow
      pdfStartPending.current = true
      setTranslateStarting(true)
      setEstimate('')
      const priorNotice = noticeRef.current
      if (opts?.force || !priorNotice || priorNotice.tone === 'info') setTranslationNotice(null)
      try {
        // HEAD comes before parse/model/engine checks. Cached PDFs remain
        // readable without a configured model or an installed engine.
        const artifact = await checkTranslatedPdf(targetLangNow)
        if (!stillRequested()) return
        const existingPdf = artifact === 'ready'
        if (existingPdf && !opts?.force) { setTranslationNotice(null); return }

        if (!blocksReady) {
          dualAutoStarted.current = false
          manualEnterRef.current = false
          return
        }
        const online = await serverReachable(Boolean(opts?.force))
        if (!stillRequested()) return
        if (!online) {
          setTranslationNotice({
            tone: 'warn',
            text: '本地翻译服务未连接，无法生成保留原版式的译文 PDF。可先在重排阅读中看已译正文。',
            action: 'retry',
          })
          return
        }
        // A running task can be followed without a model/engine preflight.
        // Do not create a second paid job when lookup failed due to a transient connection.
        const active = await getActiveTranslationJob(paperId, targetLangNow)
        if (!stillRequested()) return
        if (active?.status === 'running' || active?.status === 'queued') {
          void pollTranslationJob(active, 0)
          return
        }
        if (active?.status === 'paused' && !opts?.force) {
          setTranslationNotice({
            tone: 'warn', text: '上次翻译已暂停，已保存进度。', detail: active.error?.message,
            action: active.error?.code === 'engine_missing' ? 'engine' : 'resume',
          })
          return
        }
        if (artifact === 'unavailable') {
          setTranslationNotice({ tone: 'warn', text: '暂时无法确认是否已有译文，请重试连接。', action: 'retry' })
          return
        }
        // Do not silently retry a previous failure when the reader switches modes.
        if (priorNotice && priorNotice.tone !== 'info' && !opts?.force) {
          setTranslationNotice(priorNotice)
          return
        }
        const cfg = readyModel(loadModelSettings(), 'answer')
        if (!cfg) {
          setTranslationNotice({ tone: 'warn', text: '请先配置翻译模型，再生成译文 PDF。', action: 'settings' })
          return
        }
        let cacheCold = false
        try {
          const engine = await getEngineStatus()
          if (!stillRequested()) return
          if (!engine.installed) {
            setTranslationNotice({
              tone: 'warn', text: '本地翻译引擎尚未安装。安装完成后可继续翻译。',
              action: 'engine',
            })
            return
          }
          cacheCold = engine.cache_ready === false
        } catch { /* job endpoint provides the authoritative error */ }

        let manifest: TranslationManifest | null = null
        try {
          manifest = await fetchTranslationManifest(paperId, targetLangNow)
          if (stillRequested()) setTranslationManifest(manifest)
        } catch { /* use the local block snapshot */ }
        if (!stillRequested()) return
        if (manifest?.eligible_total === 0) {
          setTranslationNotice({ tone: 'error', text: '本篇没有可翻译的正文块（可能是扫描版）。' })
          return
        }
        const pending = manifest
          ? manifest.pending > 0 || manifest.failed > 0
          : current.blocks.some(b => (b.translatable || b.kind === 'caption') && b.text.trim() && !(b.translated ?? '').trim())
        const existingBlocks = manifest ? manifest.translated > 0 : current.blocks.some(b => (b.translated ?? '').trim())
        // A PDF must be generated even when every reflow block is already translated.
        const rebuildPdf = !existingPdf
        if (pending && !existingBlocks) {
          const pendingPages = new Set<number>()
          for (const row of manifest?.blocks ?? []) {
            if (row.status !== 'done' && row.status !== 'skipped') pendingPages.add(row.page)
          }
          setEstimate(translationEstimate(pendingPages.size || current.page_count,
            manifest ? manifest.pending + manifest.failed : current.blocks.filter(b => b.translatable && !b.translated?.trim()).length, cacheCold))
        }
        if (!stillRequested()) return
        const job = active?.status === 'paused'
          ? await resumeTranslationJob(paperId, active.job_id, toPayload(cfg))
          : await startTranslationJob(
              paperId, toPayload(cfg), [], targetLangNow, autoHighlights,
              undefined, undefined, rebuildPdf,
            )
        // Once submitted, polling can continue in the background without
        // changing readerViewIntent or navigation state.
        void pollTranslationJob(job, 0)
      } catch (e) {
        if (stillRequested()) {
          const missing = e instanceof ApiError && e.code === 'engine_missing'
          setTranslationNotice({
            tone: missing ? 'warn' : 'error',
            text: missing ? '本地翻译引擎尚未就绪，请先完成安装。' : '暂时无法启动翻译任务。',
            detail: e instanceof Error ? e.message : String(e),
            action: missing ? 'engine' : 'retry',
          })
        }
      } finally {
        pdfStartPending.current = false
        setTranslateStarting(false)
      }
    },
    [blocksReady, paperId, autoHighlights, checkTranslatedPdf, pollTranslationJob, localPdfRemote],
  )

  // 打开论文 / 切回阅读页：有运行中的任务就自动接上；暂停则提示继续。
  useEffect(() => {
    if (paperId === 'demo' || paperId.startsWith('localpdf-') || !blocksReady) return
    let alive = true
    void getActiveTranslationJob(paperId, targetLang)
      .then((job) => {
        if (!alive || !job) return
        if (job.status === 'running' || job.status === 'queued') {
          void pollTranslationJob(job, 0)
        } else if (job.status === 'paused') {
          setTranslationNotice({
            tone: 'warn',
            text: '上次翻译已暂停，已保存进度。', detail: job.error?.message,
            action: job.error?.code === 'engine_missing' ? 'engine' : 'resume',
          })
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [paperId, targetLang, configured, pollTranslationJob, blocksReady])

  // 离开论文/切页时只停前端轮询，不取消服务端任务。
  useEffect(() => {
    return () => {
      pollTokenRef.current += 1
      fullRunning.current = false
    }
  }, [paperId])

  // 切换论文时清掉上一轮任务的进度，避免新论文首屏显示旧数字。
  useEffect(() => {
    setJobProgress(null)
  }, [paperId])

  // One automatic start per dual entry, including direct URL loading.
  const dualAutoStarted = useRef(false)
  const manualEnterRef = useRef(false)
  useEffect(() => {
    if (!dualMode || localPdfRemote) {
      dualAutoStarted.current = false
      manualEnterRef.current = false
      return
    }
    if (dualAutoStarted.current || !blocksReady) return
    dualAutoStarted.current = true
    if (manualEnterRef.current) {
      manualEnterRef.current = false
      return
    }
    void translateAll('enter')
  }, [dualMode, translateAll, blocksReady, localPdfRemote])

  // 进入双栏时记下当前页作为右栏起点；之后左右只按滚动比例联动，不再按页跳转
  useEffect(() => {
    if (dualMode) {
      setDualStartPage(pdfPage)
      setDualPageRight(pdfPage)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dualMode])

  // Keep the comparison paper area clear by default. The review button
  // and clicking an existing annotation still open the sidebar on demand.

  // ── 阅读助手宽度：拖动中间分隔线调整 ───────────────────
  const maxPanelWidth = () => {
    const total = workspaceRef.current?.clientWidth || window.innerWidth
    return Math.max(
      MIN_PANEL_WIDTH,
      Math.min(MAX_PANEL_WIDTH, total - 360),
    )
  }

  const clampPanelWidth = (width: number) =>
    Math.min(maxPanelWidth(), Math.max(MIN_PANEL_WIDTH, width))

  const persistPanelWidth = (width: number) => {
    try {
      localStorage.setItem(PANEL_WIDTH_KEY, String(Math.round(width)))
    } catch {
      // 隐私模式写不了 localStorage：本次会话仍可拖动
    }
  }

  useEffect(() => {
    panelWidthRef.current = panelWidth
  }, [panelWidth])

  useEffect(() => {
    const onResize = () => {
      setPanelWidth((width) => clampPanelWidth(width))
      const narrow = readingLayoutWidth() < AUTO_COLLAPSE_WIDTH
      if (narrow) {
        if (!narrowPanelOverride.current) setAutoCollapsed(true)
      } else {
        narrowPanelOverride.current = false
        setAutoCollapsed(false)
      }
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!resizingPanel) return
    document.body.classList.add('col-resizing')

    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const next = clampPanelWidth(
        drag.startWidth + (event.clientX - drag.startX) / drag.zoom,
      )
      panelWidthRef.current = next
      setPanelWidth(next)
    }
    const stop = () => {
      setResizingPanel(false)
      dragRef.current = null
      document.body.classList.remove('col-resizing')
      persistPanelWidth(panelWidthRef.current)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      document.body.classList.remove('col-resizing')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resizingPanel])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const zoom =
      Number.parseFloat(
        getComputedStyle(document.documentElement).zoom || '1',
      ) || 1
    dragRef.current = {
      startX: event.clientX,
      startWidth: panelWidthRef.current,
      zoom,
    }
    setResizingPanel(true)
  }

  const resizeBy = (delta: number) => {
    const next = clampPanelWidth(panelWidthRef.current + delta)
    panelWidthRef.current = next
    setPanelWidth(next)
    persistPanelWidth(next)
  }

  const onResizerKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      resizeBy(-20)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      resizeBy(20)
    } else if (event.key === 'Home') {
      event.preventDefault()
      resizeBy(DEFAULT_PANEL_WIDTH - panelWidthRef.current)
    }
  }

  const resetPanelWidth = () => {
    const next = clampPanelWidth(DEFAULT_PANEL_WIDTH)
    panelWidthRef.current = next
    setPanelWidth(next)
    persistPanelWidth(next)
  }

  const togglePanel = useCallback(() => {
    if (readingLayoutWidth() < AUTO_COLLAPSE_WIDTH) narrowPanelOverride.current = true
    // 对照双栏左上角图标：对照默认折叠，点一下＝展开阅读侧栏；译文单栏按普通侧栏开关处理
    if (dualCollapsed && dualShowSource) {
      setDualCollapsed(false)
      setAutoCollapsed(false)
      setPanelCollapsed(false)
      return
    }
    // 自动折叠时点按钮＝手动展开，不影响用户持久化的折叠偏好
    if (autoCollapsed) {
      setAutoCollapsed(false)
      return
    }
    setPanelCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(PANEL_COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        // 隐私模式写不了 localStorage：本次会话仍可折叠
      }
      return next
    })
  }, [dualCollapsed, dualShowSource, autoCollapsed])

  // ── 图表/公式 → 问答附录 ───────────────────────────────
  const attachContext = useCallback((item: ReaderContextItem) => {
    setContextItems((prev) =>
      prev.some((one) => one.id === item.id) ? prev : [...prev, item].slice(-6),
    )
    setPanelTab('chat')
  }, [])
  const removeContext = useCallback((id: string) => {
    setContextItems((prev) => prev.filter((one) => one.id !== id))
  }, [])
  const clearContext = useCallback(() => setContextItems([]), [])

  // ── 划词 → 问答引用 ───────────────────────────────────
  const addQuote = useCallback(
    (draft: ReaderQuoteDraft) => {
      const text = draft.text.trim()
      if (!text) return
      // 同一块（或同一页）的同一段文字只引用一次，避免重复划词塞满面板
      const id = `${draft.blockId ?? `p${draft.page ?? 0}`}:${draft.source}:${text}`
      setQuotes((prev) =>
        prev.some((one) => one.id === id)
          ? prev
          : [...prev, { ...draft, text, id }].slice(-6),
      )
      // 侧栏可能被折叠、或原版 PDF 正处于展开态（此时没有侧栏）：先恢复侧栏
      setPanelCollapsed(false)
      try {
        localStorage.setItem(PANEL_COLLAPSED_KEY, '0')
      } catch {
        // 隐私模式写不了 localStorage：本次会话仍可展开
      }
      if (pdfExpanded) {
        setPdfExpanded(false)
        const url = new URL(window.location.href)
        url.searchParams.delete('full')
        if (url.searchParams.get('p') === paperId) window.history.replaceState({}, '', url)
      }
      setPanelTab('chat')
      setQuoteFocus({ at: Date.now() })
    },
    [pdfExpanded],
  )
  const removeQuote = useCallback((id: string) => {
    setQuotes((prev) => prev.filter((one) => one.id !== id))
  }, [])
  const clearQuotes = useCallback(() => setQuotes([]), [])

  const openPanelSettings = useCallback((kind?: ModelKind) => {
    setSettingsKind(kind ?? 'answer')
    setSettingsOpen(true)
  }, [])

  useEffect(() => {
    setContextItems([])
    setQuotes([])
    setQuoteFocus(null)
  }, [paperId])

  // ── 加载（解析没完成时自动重试） ───────────────────────
  useEffect(() => {
    let alive = true
    let timer: number | undefined
    let hasPreview = false
    setPaper(null)
    setError('')
    setBlocksReady(false)
    setParseError('')
    setLocalReflowNotice('')
    setParsing(false)
    setVisiblePage(1)
    setSettledPage(1)
    setTranslationFailures({})
    setPageUrls({})
    setLocalKind('none')
    setLocalPdfUrl(null)

    setPaperLang('unknown')
    requested.current.clear()

    const attempt = async (n: number) => {
      // 下载到本机的副本优先：离开电脑后也能直接读电脑解析好的 blocks
      const local = await readOffline(paperId).catch(() => null)
      if (!alive) return
      if (local) {
        setParsing(false)
        setBlocksReady(true)
        setPageUrls(local.pageUrls)
        setLocalPdfUrl(local.pdfUrl)
        setLocalKind(local.source)
        adoptPaperLanguage(local.paper)
        setPdfPage(local.paper.progress?.page || 1)
        setVisiblePage(local.paper.progress?.page || 1)
        setPaper(local.paper)
        if (paperId.startsWith('localpdf-') && local.textIndexReady) {
          setLocalReflowNotice(local.textIndexArtworkIncomplete
            ? '部分图表或公式无法可靠重排'
            : local.textIndexedPages && local.textIndexedPages < local.paper.page_count ? '部分页面尚未重排' : '')
        }
        if (paperId.startsWith('localpdf-') && !local.textIndexReady) {
          setBlocksReady(false)
          setParsing(true)
          try {
            const indexed = await ensureLocalPdfText(paperId, local.pdfUrl!)
            if (!alive) return
            if (indexed) {
              const next = mergeExtractedMetadata({ ...local.paper, blocks: indexed.blocks, page_sizes: indexed.pageSizes }, indexed.metadata)
              setLocalReflowNotice(indexed.artworkIncomplete ? '部分图表或公式无法可靠重排' : indexed.indexedPages < local.paper.page_count ? '部分页面尚未重排' : '')
              setPaper(next)
              adoptPaperLanguage(next)
              // A v1 local index may have moved uniquely matched real source annotations.
              // Refresh from the durable local store after migration, not from stale UI ids.
              if (indexed.legacyIndexPreserved) {
                void listAnnotations(paperId).then(rows => { if (alive) setAnnotations(rows) }).catch(() => undefined)
              }
              if (!indexed.blocks.length) setParseError('此 PDF 没有可读取的文字层，请先 OCR。')
            }
          } catch {
            if (alive) setParseError('本地文字层解析失败，请重新打开 PDF 重试。')
          } finally {
            if (alive) { setParsing(false); setBlocksReady(true) }
          }
        }
        return
      }
      try {
        const p = await loadPaper(paperId)
        if (!alive) return
        // A scan-only PDF can legitimately have zero extracted blocks; keep
        // the raw PDF usable and surface the extraction failure only in flow view.
        if (paperId !== 'demo' && !p.blocks.length) {
          const preview = await loadPaperPreview(paperId).catch(() => null)
          if (!alive) return
          if (preview?.error) {
            setPaper(p)
            setParseError(preview.error)
            setParsing(false)
            return
          }
        }
        setParsing(false)
        setParseError('')
        setBlocksReady(true)
        adoptPaperLanguage(p)
        if (!hasPreview) {
          setPdfPage(p.progress?.page || 1)
          setVisiblePage(p.progress?.page || 1)
        }
        setPaper(p)
        void refreshTranslationManifest()
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (!alive) return
        // PDF is already uploaded. Use its lightweight library metadata while
        // layout parsing continues, without blocking the original PDF reader.
        if (paperId !== 'demo' && msg.includes('解析')) {
          setParsing(true)
          if (!hasPreview || n % 8 === 0) {
            try {
              const preview = await loadPaperPreview(paperId)
              if (!alive) return
              if (!hasPreview) {
                hasPreview = true
                setVisiblePage(preview.paper.progress?.page || 1)
                setPdfPage(preview.paper.progress?.page || 1)
                setPaper(preview.paper)
              }
              if (preview.error) {
                setParseError(preview.error)
                setParsing(false)
                return
              }
            } catch (previewError) {
              if (!alive) return
              if (!hasPreview) {
                setError(previewError instanceof Error ? previewError.message : String(previewError))
                setParsing(false)
                return
              }
            }
          }
          // Keep listening for lengthy documents until the tab is explicitly
          // closed, backing off rather than restarting or timing out the job.
          timer = window.setTimeout(() => void attempt(n + 1), n < 160 ? 1500 : 5000)
          return
        }
        setParsing(false)
        if (hasPreview) setParseError(msg)
        else setError(msg)
      }
    }
    void attempt(0)
    return () => {
      alive = false
      if (timer) window.clearTimeout(timer)
    }
  }, [paperId, adoptPaperLanguage, refreshTranslationManifest, loadEpoch])

  // A guide is prepared quietly once the parsed blocks actually exist.
  useEffect(() => {
    if (!blocksReady || !configured || paperId === 'demo' || paperId.startsWith('localpdf-')) return
    void (async () => { if (await canUseBackendPaper(paperId, await hasOffline(paperId))) await prefetchGuide(paperId) })().catch(() => {})
  }, [blocksReady, configured, paperId, settingsVersion])

  // 公式截图可直接阅读。重排页可见的公式按需识别（EquationBody），
  // 不再在打开 PDF 时启动整篇识图任务或插入全局提示条。

  // StoryReader 导入的书没有 PDF，误带 ?view=pdf 时回到重排阅读
  useEffect(() => {
    if (localKind === 'storyreader' && pdfMode) { readerViewIntent.current = 'reflow'; setPdfMode(false) }
  }, [localKind, pdfMode])

  useEffect(() => {
    paperRef.current = paper
    if (!paper) return
    const map = new Map<string, number>()
    paper.blocks.forEach((b) => map.set(b.id, b.page))
    pageById.current = map
  }, [paper])

  // ── 高亮 / 笔记 ────────────────────────────────────────
  useEffect(() => {
    if (!annotationsEnabled) {
      setAnnotations([])
      return
    }
    let alive = true
    listAnnotations(paperId)
      .then((rows) => {
        if (alive) setAnnotations(rows)
      })
      .catch(() => {
        if (alive) setAnnotations([])
      })
    return () => {
      alive = false
    }
  }, [paperId, annotationsEnabled, targetLang])

  useEffect(()=>{
    if(!annotationsEnabled)return
    let alive=true
    const onSync=()=>{void listAnnotations(paperId).then(rows=>{if(alive)setAnnotations(rows)}).catch(()=>undefined)}
    window.addEventListener('paperead:sync-v2-changed',onSync)
    return()=>{alive=false;window.removeEventListener('paperead:sync-v2-changed',onSync)}
  },[paperId,annotationsEnabled])

  // 设置里切换「自动阅读重点」：立即生效，不用刷新
  useEffect(() => {
    const onChanged = (event: Event) => {
      setAutoHighlights(Boolean((event as CustomEvent).detail))
    }
    window.addEventListener('paperead:auto-highlights-changed', onChanged)
    return () =>
      window.removeEventListener('paperead:auto-highlights-changed', onChanged)
  }, [])

  // 设置里切换「自动翻译」总开关：原文与目标语种一致时仍保持关闭，需在顶栏手动打开
  useEffect(() => {
    const onChanged = (event: Event) => {
      const enabled = Boolean((event as CustomEvent).detail)
      applyAutoTranslate(enabled && !sameLanguage(paperLang, targetLang))
    }
    window.addEventListener('paperead:auto-translate-changed', onChanged)
    return () =>
      window.removeEventListener('paperead:auto-translate-changed', onChanged)
  }, [applyAutoTranslate, paperLang, targetLang])

  // 设置里切换「默认阅读模式」：当前论文立即跟着换视图
  useEffect(() => {
    const onChanged = (event: Event) => {
      setMode((event as CustomEvent<ViewMode>).detail)
    }
    window.addEventListener('paperead:reading-mode-changed', onChanged)
    return () =>
      window.removeEventListener('paperead:reading-mode-changed', onChanged)
  }, [])

  const mergeHighlights = useCallback((page: number, items: ReadingHighlight[]) => {
    setHighlights((prev) => [...prev.filter((item) => item.page !== page), ...items])
    extractedPages.current.add(page)
  }, [])

  // ── 自动阅读重点（研究目标 / 方法 / 结论） ──────────────
  useEffect(() => {
    if (!annotationsEnabled) {
      setHighlights([])
      extractedPages.current = new Set()
      return
    }
    let alive = true
    void (async () => await canUseBackendPaper(paperId, await hasOffline(paperId)) ? listHighlights(paperId) : loadLocalHighlights(paperId, targetLang))()
      .then((data) => {
        if (!alive) return
        setHighlights(data.highlights ?? [])
        extractedPages.current = new Set(
          Object.keys(data.pages ?? {}).map((page) => Number(page)),
        )
      })
      .catch(() => {
        if (alive) setHighlights([])
      })
    return () => {
      alive = false
    }
  }, [paperId, annotationsEnabled, targetLang])

  const annotationActions = useMemo<AnnotationActions | undefined>(() => {
    if (!annotationsEnabled) return undefined
    return {
      create: async (input) => {
        // 先拍下动作发起瞬间的界面，避免等待后端返回期间用户切换视图导致撤销回错界面
        const view = undoViewRef.current
        const row = await addAnnotation(paperId, input)
        setAnnotations((prev) => [...prev, row])
        pushUndo({ type: 'create', id: row.id, location: locationOfAnnotation(row, view) })
        return row
      },
      update: async (id, patch) => {
        const view = undoViewRef.current
        const item = annotationsRef.current.find((entry) => entry.id === id)
        const prev = undoPatchOf(item, patch as Record<string, unknown>)
        const row = await updateAnnotation(paperId, id, patch)
        setAnnotations((prev) => prev.map((entry) => (entry.id === row.id ? row : entry)))
        // 只并入「另一侧对应片段」是译文就绪后的自动回填，不进撤销栈，避免 Ctrl+Z 撤到看不见的东西
        const keys = Object.keys(patch as Record<string, unknown>)
        const autoPair = keys.length === 1 && keys[0] === 'pair'
        if (!autoPair && item) {
          pushUndo({ type: 'update', id, prev, location: locationOfAnnotation(item, view) })
        }
      },
      updateInkGroup: async (patches) => {
        const view = undoViewRef.current
        const initial=annotationsRef.current.filter(a=>patches.some(p=>p.id===a.id))
        if(initial.length!==patches.length||initial.some(a=>!isDrawStrokeAnnotation(a)))throw new Error('Invalid group')
        const done:{id:string;prev:Record<string,unknown>}[]=[]
        try{
          for(const {id,...patch} of patches){
            const item=initial.find(a=>a.id===id)!
            const row=await updateAnnotation(paperId,id,patch)
            done.push({id,prev:undoPatchOf(item,patch)})
            setAnnotations(items=>items.map(a=>a.id===row.id?row:a))
          }
        }finally{
          if(done.length)pushUndo({type:'ink-group',entries:done,location:locationOfAnnotation(initial[0],view)})
        }
      },
      remove: async (id) => {
        const view = undoViewRef.current
        const data = annotationsRef.current.find((entry) => entry.id === id)
        await deleteAnnotation(paperId, id)
        setAnnotations((prev) => prev.filter((entry) => entry.id !== id))
        if (data) pushUndo({ type: 'remove', data, location: locationOfAnnotation(data, view) })
      },
    }
  }, [paperId, annotationsEnabled, pushUndo, locationOfAnnotation])

  // 荧光笔 / 手写笔这类「画笔」的笔迹只渲染在页面上，不作为批注进入列表与计数。
  const listedAnnotations = useMemo(
    () => annotations.filter((item) => !isDrawStrokeAnnotation(item)),
    [annotations],
  )


  // 旧标注、或在译文还没出来时划的荧光笔：等译文就绪后补上另一侧片段，
  // 这样原文高亮会自动出现在译文里；重译后对不上的也会重算一次。
  const pairAttempts = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!paper || !annotationsEnabled || !annotationActions) return
    const blocks = new Map(paper.blocks.map((b) => [b.id, b]))
    for (const item of annotations) {
      const block = blocks.get(item.block_id)
      if (!block) continue
      const ownText = item.source === 'en' ? block.text : (block.translated ?? '')
      const otherText = item.source === 'en' ? (block.translated ?? '') : block.text
      if (!ownText || !otherText) continue
      // 已有对侧片段且合得上就跳过
      if (item.pair?.source !== item.source && pairFits(otherText, item.pair)) continue
      const attempt = `${item.id}:${ownText.length}:${otherText.length}`
      if (pairAttempts.current.has(attempt)) continue
      pairAttempts.current.add(attempt)
      const pair = mapRangeToOther(ownText, otherText, item.start, item.end, item.source)
      if (pair) {
        void annotationActions.update(item.id, { pair }).catch(() => {
          // 段落刚好在重译、文本变短时后端会拒绝；下一轮文本长度变了再试
        })
      }
    }
  }, [paper, annotations, annotationsEnabled, annotationActions])

  // 设置里切换译文语言：清掉本地旧译文，并按新目标语种重新判定自动翻译
  useEffect(() => {
    if (paperId === 'demo') return
    const onChanged = () => {
      requested.current.clear()
      abortRef.current?.abort()
      // 目标语种变了：整篇任务也不能继续用旧语种写回
      fullAbortRef.current?.abort()
      fullRunning.current = false
      pollTokenRef.current += 1
      reconnectJob.current = null
      setTranslationNotice(null)
      setTranslationFailures({})
      setTranslateStarting(false)
      setPdfBuilding(false)
      setFullTranslating(false)
      setPageTranslating(false)
      setJobProgress(null)
      const lang = loadTargetLang()
      setTargetLang(lang)
      setHasTranslatedPdf(null)
      setTranslatedPdfReady(false)
      setHighlights([])
      extractedPages.current = new Set()
      requestingHighlights.current.clear(); highlightFailures.current.clear()
      setPaper((prev) =>
        prev
          ? {
              ...prev,
              translation_lang: lang,
              glossary: {},
              blocks: prev.blocks.map((b) => ({ ...b, translated: '' })),
            }
          : prev,
      )
      // 目标语种变了，原文与目标是否一致也随之变化；用户手动切换过的仍以手动为准
      const manual = loadPaperAutoTranslate(paperId)
      applyAutoTranslate(
        manual ?? defaultAutoTranslateForPaper(paperLang, loadAutoTranslate(), lang),
      )
    }
    window.addEventListener('paperead:translation-changed', onChanged)
    return () =>
      window.removeEventListener('paperead:translation-changed', onChanged)
  }, [paperId, paperLang, applyAutoTranslate])

  // 打开论文时如果库里的译文语言和当前设置不一致，先清掉旧译文再按新语言翻。
  // 空值表示旧版本数据（默认中文），不能因此误清。
  useEffect(() => {
    if (!paper || paperId === 'demo') return
    const lang = loadTargetLang()
    if ((paper.translation_lang || 'zh-Hans') === lang) return
    setHighlights([])
    extractedPages.current = new Set()
    requestingHighlights.current.clear(); highlightFailures.current.clear()
    setPaper((prev) =>
      prev
        ? {
            ...prev,
            translation_lang: lang,
            glossary: {},
            blocks: prev.blocks.map((b) => ({ ...b, translated: '' })),
          }
        : prev,
    )
  }, [paper, paperId])

  // ── 阅读进度 ───────────────────────────────────────────
  // 打开论文时回到上次位置；深链优先，避免覆盖用户主动跳转
  useEffect(() => {
    if (!paper || !blocksReady || !active || pdfMode || !annotationsEnabled || restored.current) return
    restored.current = true
    const hash = decodeURIComponent(window.location.hash.slice(1))
    const progress = paper.progress
    // On mobile, a new document (or a PDF-only page-one bookmark) starts at
    // the real paper title and its collapsed metadata, not below the hero.
    // Existing reflow block anchors and page>1 reading positions are preserved.
    if (narrowLayout && !hash && (!progress || (!progress.block_id && (!progress.pct || progress.page <= 1)))) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0
      return
    }
    // 未读论文默认从摘要开始：封面标题、作者与单位已经在 hero 里折叠，
    // 正文流不再从首页的作者/投稿信息读起。已读论文仍回到上次位置。
    if (!hash && (!progress || (!progress.block_id && !progress.pct))) {
      window.setTimeout(() => {
        const el = scrollRef.current
        const target =
          el?.querySelector<HTMLElement>('[data-block-kind="abstract"]') ??
          el?.querySelector<HTMLElement>('[data-block-kind="para"]')
        target?.scrollIntoView({ block: 'start' })
      }, 120)
      return
    }
    if (hash || !progress || (!progress.block_id && !progress.pct)) return
    // 一次性动作：论文对象会随翻译流更新，这里不能把定时器绑在依赖清理上
    window.setTimeout(() => {
      const el = scrollRef.current
      if (!el) return
      const node = progress.block_id
        ? el.querySelector<HTMLElement>(`#${CSS.escape(progress.block_id)}`)
        : null
      if (node) {
        node.scrollIntoView({ block: 'start' })
      } else {
        el.scrollTop = (progress.pct / 100) * Math.max(0, el.scrollHeight - el.clientHeight)
      }
    }, 120)
  }, [paper, pdfMode, annotationsEnabled, blocksReady, active, narrowLayout])

  // 滚动停稳后低频上报，避免每帧写盘
  const readerReady = Boolean(paper) && blocksReady && active
  useEffect(() => {
    if (!readerReady || pdfMode || dualMode || !annotationsEnabled) return
    const el = scrollRef.current
    if (!el) return
    let timer: number | undefined
    const report = () => {
      const max = Math.max(0, el.scrollHeight - el.clientHeight)
      const pct = max ? Math.min(100, Math.max(0, (el.scrollTop / max) * 100)) : 0
      const threshold = el.getBoundingClientRect().top + 120
      const nodes = el.querySelectorAll<HTMLElement>('[data-block-id]')
      const index = lastFlowIndex(nodes.length, i => nodes[i].getBoundingClientRect().top, threshold)
      const blockId = index >= 0 ? nodes[index].dataset.blockId || '' : ''
      void saveProgress(paperId, {
        pct: Math.round(pct * 10) / 10,
        block_id: blockId,
        page: pageById.current.get(blockId) ?? 1,
      }).catch(() => {})
    }
    const onScroll = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(report, 1200)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (timer) window.clearTimeout(timer)
    }
  }, [readerReady, pdfMode, dualMode, annotationsEnabled, paperId])

  // Store mobile PDF position without sending large document content or repeated requests.
  useEffect(() => {
    if (!isMobileShell() || !active || !paper || (!pdfMode && !dualMode) || paperId === 'demo') return
    const current = dualMode && !dualShowSource ? dualPageRight : pdfPage
    if (current < 1 || current > paper.page_count) return
    const progress = {pct: Math.round(current / Math.max(1,paper.page_count)*1000)/10,block_id:'',page:current}
    const timer = window.setTimeout(()=>{void saveProgress(paperId,progress).catch(()=>{})},350)
    return () => window.clearTimeout(timer)
  }, [paperId,paper?.page_count,pdfMode,dualMode,dualShowSource,pdfPage,dualPageRight,active])

  // ── 按页懒翻译：单飞 + 看门狗重试（流式，逐段出现） ──────
  const ensurePages = useCallback(
    async (pages: number[], ids?: string[]) => {
      const current = paperRef.current
      if (!current || paperId === 'demo') return
      if (!autoTranslateRef.current || !activeRef.current || readerViewIntent.current !== 'reflow') return
      // 整篇任务持有服务端的 paper 锁，按页再起一条只会排队等锁；
      // 这里直接让路，避免用户滚动时堆积无意义的请求。
      if (fullRunning.current) return
      const cfg = readyModel(loadModelSettings(), 'answer')
      if (!cfg) return
      const targetLang = loadTargetLang()
      // 同一时刻只跑一条流。用户快速滑动时：若正在翻的页已经离开视野，
      // 直接中止它，把配额让给用户真正停下来的那一页；否则排到队尾。
      if (inFlight.current) {
        if (!inFlightPages.current.includes(pages[0]) || (ids?.length && !inFlightBlocks.current.includes(ids[0]))) {
          abortRef.current?.abort()
        }
        queued.current = { pages, ids }
        return
      }

      const sameLang = (current.translation_lang || 'zh-Hans') === targetLang
      const need = pages.filter((pg) => {
        if (requested.current.has(pg)) return false
        const blocks = current.blocks.filter(
          (b) =>
            b.page === pg
            && (!ids || ids.includes(b.id))
            // 图注/表注随论文一起翻，历史论文的 caption 块也要放行；
            // 服务端判定为 skipped（参考文献/图内文字/公式碎片）的块不再反复请求。
            && (b.translatable || b.kind === 'caption')
            && manifestStatus.get(b.id) !== 'skipped'
            && b.text.trim(),
        )
        if (!blocks.length) return false
        // 目标语言变了：即使本地已有旧译文，也要重新请求
        return !sameLang || blocks.some((b) => !b.translated)
      })
      if (!need.length) return

      // 服务器不可达时走本机：模型请求由 Rust 发出，逐段流式回填
      inFlight.current = true
      inFlightPages.current = pages
      inFlightBlocks.current = ids ?? []
      const online = await canUseBackendPaper(paperId, await hasOffline(paperId))
      const localAvailable = canUseNativeLlm(cfg) || await serverReachable()
      // await 期间（最长 2.5s）用户可能已经关掉自动翻译：此时不能再
      // 新建一条翻译流，否则顶栏会重新出现「翻译中」且请求照发。
      if (!autoTranslateRef.current || !activeRef.current || readerViewIntent.current !== 'reflow' || (!online && !localAvailable)) {
        if (autoTranslateRef.current && activeRef.current && readerViewIntent.current === 'reflow' && ids?.length) {
          setTranslationFailures((prev) => {
            const next = { ...prev }
            for (const id of ids) next[id] = (next[id] ?? 0) + 1
            return next
          })
        }
        inFlight.current = false
        inFlightPages.current = []
        inFlightBlocks.current = []
        return
      }
      if (queued.current) {
        const next = queued.current
        queued.current = null
        inFlight.current = false
        inFlightPages.current = []
        inFlightBlocks.current = []
        window.setTimeout(() => void ensurePages(next.pages, next.ids), 0)
        return
      }

      need.forEach((pg) => requested.current.add(pg))
      inFlight.current = true
      inFlightPages.current = need
      const ac = new AbortController()
      abortRef.current = ac
      setPageTranslating(true)
      const completed = new Set<string>()
      let interrupted = false
      let timedOut = false
      const timeout = window.setTimeout(() => { timedOut = true; ac.abort() }, 60000)
      try {
        if (!online) {
          // 本地状态可能还没提交到 paperRef，单独留一份，保证写库不丢译文
          const translated = new Map<string, string>()
          const localPaper = sameLang ? current : { ...current, translation_lang: targetLang, blocks: current.blocks.map(b => ({ ...b, translated: '' })) }
          if (!sameLang) {
            setPaper(localPaper)
            await saveOfflineBlocks(paperId, localPaper.blocks, targetLang)
          }
          const apply = (blockId: string, text: string) => {
            if (loadTargetLang() !== targetLang) return
            setPaper((prev) =>
              prev
                ? {
                    ...prev,
                    translation_lang: targetLang,
                    blocks: prev.blocks.map((b) =>
                      b.id === blockId ? { ...b, translated: text } : b,
                    ),
                  }
                : prev,
            )
          }
          await translatePagesLocal({
            paper: localPaper,
            pages: need,
            blockIds: ids,
            config: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model },
            targetLang,
            signal: ac.signal,
            onPartial: apply,
            onBlock: (blockId, text) => { completed.add(blockId); translated.set(blockId, text); apply(blockId, text) },
            onPageDone: async () => {
              if (loadTargetLang() !== targetLang) return
              const blocks = localPaper.blocks.map((b) =>
                translated.has(b.id)
                  ? { ...b, translated: translated.get(b.id) as string }
                  : b,
              )
              await saveOfflineBlocks(paperId, blocks, targetLang).catch(() => undefined)
            },
          })
          return
        }
        await translateStream(
          paperId,
          toPayload(cfg),
          need,
          (evt) => {
            if (evt.type === 'reset') {
              setHighlights([])
              extractedPages.current = new Set()
              requestingHighlights.current.clear(); highlightFailures.current.clear()
              setPaper((prev) =>
                prev
                  ? {
                      ...prev,
                      translation_lang: evt.target_lang ?? loadTargetLang(),
                      glossary: {},
                      blocks: prev.blocks.map((b) => ({ ...b, translated: '' })),
                    }
                  : prev,
              )
            }
            if (evt.type === 'highlights' && evt.page) {
              mergeHighlights(evt.page, evt.highlights ?? [])
            }
            if (evt.type === 'block' && evt.block) {
              const updated = evt.block as unknown as Block
              completed.add(updated.id)
              setPaper((prev) =>
                prev
                  ? {
                      ...prev,
                      blocks: prev.blocks.map((b) => (b.id === updated.id ? updated : b)),
                    }
                  : prev,
              )
            }
          },
          ac.signal,
          targetLang,
          autoHighlights,
          ids,
        )
      } catch (e) {
        interrupted = ac.signal.aborted && !timedOut
        if (!(e instanceof DOMException && e.name === 'AbortError')) {
          console.warn('翻译流中断：', e)
        }
        // 失败/中断都撤销标记，交给看门狗重试
        need.forEach((pg) => requested.current.delete(pg))
      } finally {
        window.clearTimeout(timeout)
        if (!interrupted && ids?.length) {
          setTranslationFailures((prev) => {
            const next = { ...prev }
            for (const id of ids) {
              if (completed.has(id)) delete next[id]
              else next[id] = (next[id] ?? 0) + 1
            }
            return next
          })
        }
        need.forEach((pg) => requested.current.delete(pg))
        inFlight.current = false
        inFlightPages.current = []
        inFlightBlocks.current = []
        abortRef.current = null
        setPageTranslating(false)
        const next = queued.current as { pages: number[]; ids?: string[] } | null
        queued.current = null
        if (next) window.setTimeout(() => void ensurePages(next.pages, next.ids), 0)
      }
    },
    [paperId, mergeHighlights, autoHighlights, autoTranslate, manifestStatus],
  )

  // 进入阅读页先翻当前页 + 下一页；滚动停稳后换页继续增量翻
  useEffect(() => {
    if (!paper || !blocksReady || !active || pdfMode || dualMode || !autoTranslate) return
    const page = settledPage
    const eligible = paper.blocks.filter(
      (b) =>
        (b.translatable || b.kind === 'caption') &&
        manifestStatus.get(b.id) !== 'skipped' &&
        b.text.trim(),
    )
    const ids = priorityBlocks(paper.blocks, visibleBlocks, pdfMode, page)
    const wanted = new Set(ids)
    // The reflow title lives in the metadata header instead of a body block.
    // Translate the document-backed title once on the first page with the
    // ordinary user-enabled translation queue.
    if (isLocalReadingDocument(paperId) && page === 1 && !paper.title_zh) {
      const heading = eligible.find(b => b.kind === 'title' && b.page === 1 && !b.translated)
      if (heading) wanted.add(heading.id)
    }
    const selected = eligible.filter((b) => wanted.has(b.id) && !b.translated && (translationFailuresRef.current[b.id] ?? 0) < 2)
    if (selected.length) void ensurePages([...new Set(selected.map((b) => b.page))], selected.map((b) => b.id))
  }, [paper, settledPage, pdfMode, dualMode, visibleBlocks, ensurePages, translationRetry, manifestStatus, blocksReady, active, autoTranslate, paperId])

  // 滚动停稳 700ms 才算「用户停留」，快速滑动过程中不触发翻译
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledPage(visiblePage), 700)
    return () => window.clearTimeout(timer)
  }, [visiblePage])

  // 看门狗：每 3 秒检查当前页是否还有没翻的块。
  // 流被中断、429、网络抖动都能自愈，不会出现"一直转圈但不动"。
  useEffect(() => {
    if (paperId === 'demo' || !autoTranslate || !active || !blocksReady || pdfMode || dualMode || !configured) return
    const timer = window.setInterval(() => {
      if (inFlight.current || fullRunning.current) return
      const snapshot = paperRef.current
      if (!snapshot) return
      const ids = priorityBlocks(snapshot.blocks, visibleBlocks, false, settledPage)
      if (ids.some(id => manifestStatus.get(id) !== 'skipped' && (translationFailures[id] ?? 0) < 2))
        setTranslationRetry((value) => value + 1)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [paperId, autoTranslate, active, blocksReady, pdfMode, dualMode, configured, settledPage, visibleBlocks, manifestStatus, translationFailures])

  // 翻译完成后补提取阅读重点：新翻的页由翻译流直接带回，
  // 这里兜底处理「打开时已经翻好」的旧论文。服务端会跳过已处理页。
  useEffect(() => {
    if (paperId === 'demo' || !configured || !autoHighlights || !active || !blocksReady) return
    const run = () => {
      const current = paperRef.current
      if (!current) return
      const cfg = readyModel(loadModelSettings(), 'answer')
      if (!cfg) return
      const maxPage = current.page_count || 1
      const pages = [settledPage, settledPage + 1].filter((p) => p >= 1 && p <= maxPage)
      const need = pages.filter(
        (pg) =>
          !extractedPages.current.has(pg) &&
          !requestingHighlights.current.has(pg) &&
          (highlightFailures.current.get(pg) ?? 0) < 2 &&
          current.blocks.some(
            (b) => b.page === pg && b.translatable && b.text.trim() && b.translated,
          ),
      )
      if (!need.length) return
      need.forEach((pg) => requestingHighlights.current.add(pg))
      void (async () => {
        if (await canUseBackendPaper(paperId, await hasOffline(paperId))) return extractHighlights(paperId, toPayload(cfg), need)
        const results = await Promise.all(need.map(pg => extractLocalHighlights(current, pg, targetLang, cfg)))
        return { processed: need, highlights: results.flat(), pages: {} }
      })()
        .then((res) => {
          if (loadTargetLang() !== targetLang) return
          const processed = new Set(res.processed ?? [])
          need.filter(pg => !processed.has(pg) && !(String(pg) in (res.pages ?? {}))).forEach(pg => highlightFailures.current.set(pg, (highlightFailures.current.get(pg) ?? 0) + 1))
          processed.forEach((pg) =>
            mergeHighlights(
              pg,
              (res.highlights ?? []).filter((item) => item.page === pg),
            ),
          )
          // 服务端已经处理过的页也记下来，避免每 4 秒重复请求
          Object.keys(res.pages ?? {}).forEach((page) =>
            extractedPages.current.add(Number(page)),
          )
        })
        .catch(() => { need.forEach(pg => highlightFailures.current.set(pg, (highlightFailures.current.get(pg) ?? 0) + 1)) })
        .finally(() => {
          need.forEach((pg) => requestingHighlights.current.delete(pg))
        })
    }
    const first = window.setTimeout(run, 1500)
    const timer = window.setInterval(run, 4000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [paperId, settledPage, configured, mergeHighlights, autoHighlights, active, blocksReady, targetLang])

  useEffect(() => {
    if (!pdfMode && !dualMode && active) return
    queued.current = null
    abortRef.current?.abort()
  }, [pdfMode, dualMode, active])

  // ── 深链 / 目录高亮 / 当前页 ───────────────────────────
  useEffect(() => {
    if (!readerReady || pdfMode || dualMode) return
    const hash = decodeURIComponent(window.location.hash.slice(1))
    if (!hash) return
    const timer = window.setTimeout(() => {
      const el = scrollRef.current
      const node = el?.querySelector<HTMLElement>(`#${CSS.escape(hash)}`)
      node?.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior })
      // scrollIntoView 在部分浏览器不会触发 scroll 事件，手动派发一次让页码同步
      el?.dispatchEvent(new Event('scroll'))
    }, 120)
    return () => window.clearTimeout(timer)
  }, [readerReady, paperId, pdfMode, dualMode])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !readerReady || pdfMode || dualMode) return
    const article = el.querySelector<HTMLElement>('.reader')
    let nodes: HTMLElement[] = []
    let headings: string[] = []
    let dirty = true
    let frame = 0
    const rebuild = () => {
      nodes = Array.from(el.querySelectorAll<HTMLElement>('[data-block-id], [data-heading-id]'))
      let heading = ''
      headings = nodes.map(node => {
        if (node.dataset.headingId) heading = node.dataset.headingId
        return heading
      })
      dirty = false
    }
    const measure = () => {
      frame = 0
      if (dirty) rebuild()
      const bounds = el.getBoundingClientRect()
      const { start, end, index } = flowViewport(
        nodes.length, i => nodes[i].getBoundingClientRect(), bounds.top, bounds.bottom, bounds.top + 140,
      )
      const heading = index >= 0 ? headings[index] : ''
      const page = index >= 0 ? pageById.current.get(nodes[index].id) ?? 1 : 1
      const ids = nodes.slice(start, end).map(node => node.id)
      setActiveId(prev => prev === heading ? prev : heading)
      setVisiblePage(prev => prev === page ? prev : page)
      setVisibleBlocks(prev => prev.length === ids.length && prev.every((id, i) => id === ids[i]) ? prev : ids)
    }
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure) }
    // Structural mutations only invalidate the cached block list. Updates to
    // text and KaTeX inside a block do not rebuild the whole list.
    const mutation = new MutationObserver(records => {
      if (records.some(record => record.target === article || record.target === el ||
          [...record.addedNodes, ...record.removedNodes].some(node => node instanceof HTMLElement &&
            (node.matches('[data-block-id], [data-heading-id]') || node.querySelector('[data-block-id], [data-heading-id]'))))) dirty = true
      schedule()
    })
    mutation.observe(el, { childList: true, subtree: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(el)
    if (article) resize.observe(article)
    el.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      el.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      mutation.disconnect()
      resize.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [readerReady, paperId, pdfMode, dualMode])

  const jump = useCallback((id: string, page?: number) => {
    if (page && dualMode) {
      // 对照模式的备注面板：直接让左栏（原文 PDF）滚到该页，右栏按滚动联动跟随
      jumpSeq.current += 1
      setPdfJump({ page, token: jumpSeq.current })
      setPdfPage(page)
      if(!dualShowSource)setDualPageRight(page)
      return
    }
    if (page) {
      // 批注栏里的 PDF 标注：即使当前在重排视图也切回原版并滚到该页
      if (!pdfMode) {
        savedScroll.current = scrollRef.current?.scrollTop ?? 0
        readerViewIntent.current = 'source'
        setPdfMode(true)
        const url = new URL(window.location.href)
        url.searchParams.set('view', 'pdf')
        if (url.searchParams.get('p') === paperId) window.history.replaceState({}, '', url)
      }
      jumpSeq.current += 1
      setPdfJump({ page, token: jumpSeq.current })
      return
    }
    const targetPage = pageById.current.get(id)
    if (pdfMode && targetPage) {
      // 原版视图没有重排节点，改成滚到这一页
      jumpSeq.current += 1
      setPdfJump({ page: targetPage, token: jumpSeq.current })
      return
    }
    const node = scrollRef.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [dualMode, dualShowSource, pdfMode, paperId])

  /** 双击/单击正文里的荧光笔/批注：拉起右侧固定批注栏或左侧批注列表，并高亮对应卡片。 */
  const openAnnotation = useCallback((annotation: Annotation) => {
    if (tabletWorkspace) { setFocusAnnotation({ id: annotation.id, at: Date.now() }); return }
    if (dualMode && dualShowSource && !narrowLayout) {
      // 对照模式：展开右侧固定批注栏并定位（点哪一侧批注，侧栏会自动切到该侧）
      setNotesDockOpen(true)
    } else if (!narrowLayout && !isDrawStrokeAnnotation(annotation) &&
      (annotation.page ? Boolean(annotation.rects?.length) : Boolean(annotation.block_id))) {
      // 单栏批注直接展开 Word 式页边审阅，不再把读者拉离正文到左侧列表。
      setPdfReview(true)
    } else {
      setPanelCollapsed(false)
      setPanelTab('comments')
    }
    setFocusAnnotation({ id: annotation.id, at: Date.now() })
  }, [dualMode, dualShowSource, narrowLayout, tabletWorkspace])

  const closeNotesDock = useCallback(() => setNotesDockOpen(false), [])
  const focusPdfAnnotation = useCallback((item: Annotation) => {
    setFocusAnnotation({ id: item.id, at: Date.now() })
  }, [])

  /** 双击自动阅读重点：左侧切到「阅读重点」，并定位对应条目。 */
  const openHighlight = useCallback((highlight: ReadingHighlight) => {
    setPanelCollapsed(false)
    setPanelTab('key')
    setFocusHighlight({ id: highlight.id, at: Date.now() })
  }, [])

  /** Persist only this paper's view; hidden tabs never rewrite the active URL. */
  const rememberReadingView = (next: 'source' | 'dual' | 'reflow') => {
    const url = new URL(window.location.href)
    if (url.searchParams.get('p') !== paperId) return
    url.searchParams.set('view', next === 'source' ? 'pdf' : next)
    window.history.replaceState({}, '', url)
  }

  /** Direct source route; does not start, cancel or toggle a translation task. */
  const enterOriginal = () => {
    if (!canShowPdf) return
    readerViewIntent.current = 'source'
    if (pdfMode && !dualMode) return
    const target = dualMode ? (dualShowSource ? pdfPage : dualPageRight) : visiblePage
    if (!pdfMode && !dualMode) savedScroll.current = scrollRef.current?.scrollTop ?? 0
    setDualMode(false)
    setDualCollapsed(false)
    setPdfMode(true)
    setNotesDockOpen(false)
    setTranslateStarting(false)
    setEstimate('')
    setEngineDialogOpen(false)
    setPdfPage(target)
    setVisiblePage(target)
    jumpSeq.current += 1
    setPdfJump({ page: target, token: jumpSeq.current })
    rememberReadingView('source')
  }

  /** Stream-oriented reading is one independent destination, not a PDF sub-mode. */
  const enterReflow = () => {
    if (paperId.startsWith('localpdf-') && !paperRef.current?.blocks.length) return
    if (!pdfMode && !dualMode) return
    readerViewIntent.current = 'reflow'
    savedScroll.current = 0
    setDualMode(false)
    setDualCollapsed(false)
    setPdfMode(false)
    setNotesDockOpen(false)
    setTranslateStarting(false)
    setEstimate('')
    setEngineDialogOpen(false)
    setMode(prev => prev === 'en' ? 'bilingual' : prev)
    rememberReadingView('reflow')
  }

  /** The PDF translation destination always starts with both panes;
   * the contextual only-translation toggle changes layout, not the job. */
  const setPdfReadingMode = (next: 'source' | 'zh' | 'dual') => {
    if (next === 'source') { enterOriginal(); return }
    if (!canShowPdf || (paperId.startsWith('localpdf-') && !localPdfRemote)) return
    readerViewIntent.current = 'dual'
    const showSource = next === 'dual' && (!isMobileShell() || window.innerWidth >= 760)
    if (dualMode) {
      if (showSource !== dualShowSource) {
        if (showSource) {
          setVisiblePage(dualPageRight)
          setPdfPage(dualPageRight)
        }
        setDualShowSource(showSource)
        setDualCollapsed(showSource)
        if (!showSource) setNotesDockOpen(false)
      }
      rememberReadingView('dual')
      return
    }
    if (!pdfMode) {
      savedScroll.current = scrollRef.current?.scrollTop ?? 0
      setPdfPage(visiblePage)
    } else {
      setVisiblePage(pdfPage)
    }
    // This explicit entry starts at most one job; the URL auto-start effect
    // remains responsible for a dual deep link and for parse completion.
    manualEnterRef.current = true
    setDualShowSource(showSource)
    setDualCollapsed(showSource)
    setDualMode(true)
    setPdfMode(false)
    rememberReadingView('dual')
    if (!localPdfRemote) {
      if (hasTranslatedPdf === true || translatedPdfReady) setTranslatedPdfReady(true)
      void translateAll('enter')
    }
  }

  const togglePdfExpand = () => {
    const next = !pdfExpanded
    setPdfExpanded(next)
    if (next) setPdfWidth((w) => Math.max(w, 1200))
    const url = new URL(window.location.href)
    if (next) url.searchParams.set('full', '1')
    else url.searchParams.delete('full')
    if (url.searchParams.get('p') === paperId) window.history.replaceState({}, '', url)
  }

  const togglePdfReview = () => {
    const next = !pdfReview
    setPdfReview(next)
    try {
      localStorage.setItem(PDF_REVIEW_KEY, next ? '1' : '0')
    } catch {
      // 写不了就只在本次会话生效
    }
  }

  /** 顶栏「审阅」图标统一入口：对照模式展开/收起右侧批注栏，单栏切换页面右侧审阅卡片。 */
  const toggleReviewEntry = () => {
    if (dualMode && dualShowSource) {
      setNotesDockOpen((open) => !open)
    } else {
      togglePdfReview()
    }
  }

  /** Ctrl/⌘ + 滚轮：原版 PDF 改 pdfZoom；对比阅读左右两栏各自由自己的回调处理。 */
  const zoomByWheel = useCallback((delta: number) => {
    setPdfZoom((z) => clampZoom(z + delta * 0.1))
  }, [])
  const zoomDualLeftByWheel = useCallback((delta: number) => {
    setDualZoomLeft((z) => clampZoom(z + delta * 0.1))
  }, [])
  const zoomDualRightByWheel = useCallback((delta: number) => {
    setDualZoomRight((z) => clampZoom(z + delta * 0.1))
  }, [])

  /** 撤销后把视图切回改动发生时所在的界面，并定位到该处（原文/译文/双栏/重排）。 */
  const restoreUndoLocation = async (loc: UndoLocation | undefined) => {
    if (!loc) return
    if (loc.mode === 'reflow') {
      readerViewIntent.current = 'reflow'
      rememberReadingView('reflow')
      setDualMode(false)
      setDualCollapsed(false)
      setPdfMode(false)
      // 恢复当时的重排阅读模式（对照 / 译文 / 原文），不能在译文里标完却落到别的模式
      if (loc.viewMode) setMode(loc.viewMode)
      else if (loc.textSide) setMode(loc.textSide === 'zh' ? 'zh' : 'en')
      if (loc.block_id) {
        const blockId = loc.block_id
        window.setTimeout(() => {
          const node = scrollRef.current?.querySelector<HTMLElement>(
            `#${CSS.escape(blockId)}`,
          )
          node?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 120)
      }
      return
    }
    if (loc.mode === 'dual') {
      readerViewIntent.current = 'dual'
      rememberReadingView('dual')
      // 双栏内部保持原形态：译文单栏仍是译文单栏，不得被撤销强行切回对照
      setPdfMode(false)
      setDualMode(true)
      setDualShowSource(loc.dualShowSource ?? true)
    } else {
      readerViewIntent.current = 'source'
      rememberReadingView('source')
      setDualMode(false)
      setPdfMode(true)
    }
    if (loc.page) {
      const page = loc.page
      if (loc.mode === 'dual') {
        // 右栏（译文）按初始页跳转；左栏走 jump 令牌
        setDualStartPage(page)
        setDualPageRight(page)
      }
      jumpSeq.current += 1
      setPdfJump({ page, token: jumpSeq.current })
      setPdfPage(page)
    }
  }

  /** 撤销最近一次标注操作（新建→删除、删除→重建、修改→还原旧值），并回到当时界面位置。 */
  const undo = async () => {
    const entry = undoStackRef.current.pop()
    setCanUndo(undoStackRef.current.length > 0)
    if (!entry) return
    try {
      let focusId: string | undefined
      if (entry.type === 'create') {
        await deleteAnnotation(paperId, entry.id)
        setAnnotations((prev) => prev.filter((item) => item.id !== entry.id))
      } else if (entry.type === 'remove') {
        const row = await addAnnotation(paperId, annotationInputOf(entry.data))
        setAnnotations((prev) => [...prev, row])
        focusId = row.id
      } else if(entry.type==='ink-group'){
        // Retain only unfinished restores if a request fails during group undo.
        while(entry.entries.length){
          const part=entry.entries[entry.entries.length-1]
          const row=await updateAnnotation(paperId,part.id,part.prev as Parameters<typeof updateAnnotation>[2])
          setAnnotations(items=>items.map(a=>a.id===row.id?row:a))
          entry.entries.pop()
        }
      } else {
        await updateAnnotation(
          paperId,
          entry.id,
          entry.prev as Parameters<typeof updateAnnotation>[2],
        )
        setAnnotations((prev) =>
          prev.map((item) => (item.id === entry.id ? { ...item, ...entry.prev } : item)),
        )
        focusId = entry.id
      }
      await restoreUndoLocation(entry.location)
      if (focusId && entry.location?.mode !== 'reflow') {
        setFocusAnnotation({ id: focusId, at: Date.now() })
      }
    } catch {
      // 撤销失败（例如后端已不可用）：把这条放回栈顶，避免丢失可撤销历史
      undoStackRef.current.push(entry)
      setCanUndo(true)
    }
  }
  const undoRef = useRef<() => Promise<void>>(async () => {})
  undoRef.current = undo

  // Ctrl/Cmd+Z 撤销；输入框/文本域内交给浏览器原生撤销，不拦截
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return
      if (event.key.toLowerCase() !== 'z') return
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return
      event.preventDefault()
      void undoRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [active])

  // 原版视图里 Reader 是卸载状态，滚动位置存在内存里，切回来补上
  useEffect(() => {
    if (pdfMode) return
    const el = scrollRef.current
    if (!el || !savedScroll.current) return
    const top = savedScroll.current
    const timer = window.setTimeout(() => {
      el.scrollTop = top
    }, 60)
    return () => window.clearTimeout(timer)
  }, [pdfMode])

  const blocks = paper?.blocks
  const outline = useMemo(() => blocks ? outlineOf(blocks) : [], [blocks])
  const points = useMemo(() => blocks ? keyPoints(blocks) : [], [blocks])
  const legacy = useMemo(() => {
    let translated = 0, total = 0
    let sample: string | undefined
    for (const block of blocks ?? []) {
      if (block.translated?.trim()) translated += 1
      if ((block.translatable || block.kind === 'caption') && block.text.trim()) total += 1
      if (!sample && block.kind === 'equation' && block.image_path) sample = block.image_path
    }
    return { translated, total, sample }
  }, [blocks])
  const retryReflowTranslation = useCallback((id: string) => {
    setTranslationFailures(prev => { const next = { ...prev }; delete next[id]; return next })
    setTranslationRetry(value => value + 1)
  }, [])
  const openAnswerSettings = useCallback(() => {
    setSettingsKind('answer')
    setSettingsOpen(true)
  }, [])
  const openVisionSettings = useCallback(() => {
    setSettingsKind('vision')
    setSettingsOpen(true)
  }, [])
  const runNoticeAction = () => {
    const action = translationNotice?.action
    if (action === 'engine') { setEngineDialogOpen(true); return }
    if (action === 'settings') { openAnswerSettings(); return }
    if (action === 'reconnect' && reconnectJob.current) {
      const { job, cursor } = reconnectJob.current
      void pollTranslationJob(job, cursor)
      return
    }
    void translateAll('enter', { force: true })
  }


  if (error) {
    return (
      <div className="splash">
        <div>
          <p style={{ fontWeight: 600, color: 'var(--ink)' }}>加载失败</p>
          <p>{error}</p>
          <button className="btn" onClick={onBack} style={{ marginTop: 12 }}>
            返回文献库
          </button>
        </div>
      </div>
    )
  }

  if (!paper) {
    return (
      <div className="splash">
        <button
          className="icon-btn splash-back"
          onClick={onBack}
          title="返回文献库"
          aria-label="返回文献库"
        >
          <IconBack />
        </button>
        <div>
          <div className="spinner" />
          {parsing && !pdfMode ? '正在解析版面、图表和公式…' : '正在打开论文…'}
        </div>
      </div>
    )
  }

  // 分母用服务端可译清单：参考文献/图内文字不再被算成「没翻」。
  const manifestTotal = translationManifest?.eligible_total ?? legacy.total
  const manifestDone = translationManifest?.translated ?? legacy.translated
  // 运行中的任务进度优先于清单：分块任务（离线/按页）的进度会由服务端逐段递增，
  // 而清单要等任务落盘后才刷新，拿清单顶替会停在 0。
  const jobRunning = fullTranslating || translateStarting || pdfBuilding
  const jobScope =
    jobRunning && jobProgress && (jobProgress.total > 0 || jobProgress.stage)
      ? jobProgress
      : null
  // 离线/分块翻译的兜底计数：只有拿不到引擎阶段时才展示块数。
  const progressTotal = Math.max(0, jobScope ? jobScope.total : manifestTotal)
  const progressDone = Math.min(
    jobScope ? jobScope.done : manifestDone,
    progressTotal,
  )
  // PDF 全文翻译由外部引擎完成，它按自己的阶段与段落推进。
  const engineStage = jobScope?.stage
  const engineStageDone = jobScope?.stageDone ?? 0
  const engineStageTotal = jobScope?.stageTotal ?? 0
  // 顶栏「已翻译 x/y 段」只用于流式阅读，统一取可译清单口径；
  // PDF 阅读/对照模式不显示块数（引擎的块数是映射估算，不能当真实计数）。
  const translated = manifestDone
  const total = manifestTotal
  const showTranslationCount = !pdfMode && !dualMode
  // 右栏骨架阶段：翻译中 → 译文 PDF 生成中 → 还没开始
  const skeletonPhase: 'translating' | 'building' | 'parsing' | 'idle' =
    pdfBuilding ? 'building' :
    !blocksReady ? (parseError ? 'idle' : 'parsing') :
    fullTranslating || translateStarting ? 'translating' : 'idle'

  const sampleImage = legacy.sample
  const floatingPaperChrome = !narrowLayout
  const chromeLeft = !panelHidden && !(pdfMode && pdfExpanded) ? panelWidth + 6 : 0
  const chromeRight = comparingPdf && notesDockOpen && !narrowLayout
    ? 'clamp(180px, 14vw, 260px)' : '0px'
  // The comparison skeleton already reports the running stage. Only show
  // additional notices that are actionable, errors, or have no skeleton.
  const showTranslationNotice = translationNotice && dualMode &&
    translatedPdfReady && translationNotice.tone !== 'info'

  return (
    <div data-tablet-focus={focusOnly || undefined} className={'app' + (narrowLayout ? ' mobile-reader-app' : '') + (floatingPaperChrome ? ' has-floating-paper-chrome' : '')}
      style={{
        '--reader-chrome-left': chromeLeft + 'px',
        '--reader-chrome-right': chromeRight,
      } as CSSProperties}>
      <TopBar
        active={active}
        paper={paper}
        isDemo={paperId === 'demo'}
        mode={mode}
        onMode={setMode}
        scale={scale}
        onScale={(v) => {
          if (pdfMode) {
            // 原版视图下 ± 与 Ctrl+滚轮一致，都改页面放大倍率
            setPdfZoom((z) => clampZoom(z + (v > scale ? 0.1 : -0.1)))
          } else {
            setScale(Math.min(1.35, Math.max(0.85, v)))
          }
        }}
        translated={translated}
        total={total}
        showTranslationCount={showTranslationCount}
        onOpenSettings={() => {
          setSettingsKind('answer')
          setSettingsOpen(true)
        }}
        configured={configured}
        onBack={onBack && (() => {
          if(isMobileShell() && (pdfMode || dualMode) && paperId!=='demo'){
            const page=dualMode&&!dualShowSource?dualPageRight:pdfPage
            void saveProgress(paperId,{pct:Math.round(page/Math.max(1,paper.page_count)*1000)/10,block_id:'',page}).catch(()=>{})
          }
          onBack()
        })}
        hasTranslation={translated > 0}
        translating={pdfMode || dualMode ? localPdfRemote ? ['uploading','running','downloading'].includes(mobilePdfTranslation.state.phase) : fullTranslating : pageTranslating}
        page={dualMode && !dualShowSource ? dualPageRight : pdfMode || dualMode ? pdfPage : visiblePage}
        canShowPdf={canShowPdf}
        pdfMode={pdfMode}
        pdfHref={pdfHref}
        pdfExpanded={pdfExpanded}
        onTogglePdfExpand={togglePdfExpand}
        pdfReview={dualMode && dualShowSource ? notesDockOpen : pdfReview}
        narrow={narrowLayout}
        localPdfOnly={paperId.startsWith('localpdf-')}
        localPdfRemote={localPdfRemote}
        onTogglePdfReview={toggleReviewEntry}
        panelCollapsed={panelHidden}
        onTogglePanel={togglePanel}
        showPanelToggle={!(pdfMode && pdfExpanded)}
        autoHighlights={autoHighlights}
        onToggleAutoHighlights={() => saveAutoHighlights(!autoHighlights)}
        autoTranslate={autoTranslate}
        onToggleAutoTranslate={toggleAutoTranslate}
        dualMode={dualMode}
        onDualViewMode={setPdfReadingMode}
        onEnterReflow={enterReflow}
        dualShowSource={dualShowSource}
        dualSync={dualSync}
        onToggleDualSync={() => setDualSync((v) => !v)}
        pdfTool={pdfMode || dualMode ? pdfTool : reflowTool}
        onPickPdfTool={(t) => (pdfMode || dualMode ? setPdfTool : setReflowTool)((prev) => (prev === t ? null : t))}
        onClearPdfTool={() => (pdfMode || dualMode ? setPdfTool : setReflowTool)(null)}
        canUndo={canUndo}
        onUndo={() => void undo()}
        translatedPdfReady={translatedPdfReady}
        translatedPdfUrl={translatedPdfUrl}
        translationLang={targetLang}
        tabletPdfDocument={pdfDirectoryDoc?.paperId===paperId ? pdfDirectoryDoc.doc : null}
        onTabletPageJump={page=>jump('',page)}
        onTabletFocus={enterTabletFocus}
      />
      {focusOnly && <button type="button" className="tablet-focus-exit" aria-label="退出全屏专注" onClick={exitTabletFocus}><IconCollapse />退出专注</button>}

      <EngineDownloadDialog
        open={active && engineDialogOpen}
        onClose={() => setEngineDialogOpen(false)}
        onReady={() => {
          setEngineDialogOpen(false)
          void translateAll('enter', { force: true })
        }}
      />

      {/* Full-document translation progresses in the background while reading
          the original PDF. Keep its status and recovery actions in translation
          view instead of stealing a row from the original page. */}
      {translationNotice && showTranslationNotice && (
        <div
          className={`formula-notice translation-notice is-${translationNotice.tone}`}
          role="status"
        >
          <span>{translationNotice.text}{translationNotice.detail && (
            <details className="translation-status-details"><summary>查看详情</summary>{translationNotice.detail}</details>
          )}</span>
          {translationNotice.action && (
            <button type="button" onClick={runNoticeAction}>{noticeActionText[translationNotice.action]}</button>
          )}
          <button type="button" onClick={() => setTranslationNotice(null)}>
            关闭
          </button>
        </div>
      )}

      <div
        ref={workspaceRef}
        className={`workspace ${comparingPdf ? 'is-pdf-comparison' : ''} ${pdfMode && pdfExpanded ? 'is-pdf-expanded' : ''}${
          panelHidden ? ' is-panel-collapsed' : ''
        }`}
        style={{ '--panel-w': `${panelWidth}px` } as CSSProperties}
      >
        {!isMobileShell() && !(pdfMode && pdfExpanded) && (!panelHidden || (comparingPdf && comparisonAssistantMounted)) && (
          <>
            <LeftPanel
              paperId={paperId}
              paper={paper}
              active={active}
              contentReady={blocksReady}
              outline={outline}
              points={points}
              activeId={activeId}
              onJump={jump}
              onOpenSettings={openPanelSettings}
              settingsVersion={settingsVersion}
              annotations={listedAnnotations}
              onUpdateAnnotation={annotationActions?.update ?? (async () => {})}
              onDeleteAnnotation={annotationActions?.remove ?? (async () => {})}
              highlights={highlights}
              tab={panelTab}
              onTab={setPanelTab}
              focusAnnotation={panelHidden ? null : focusAnnotation}
              focusHighlight={focusHighlight}
              contextItems={contextItems}
              onRemoveContext={removeContext}
              onClearContext={clearContext}
              quotes={quotes}
              onRemoveQuote={removeQuote}
              onClearQuotes={clearQuotes}
              quoteFocus={quoteFocus}
              onCollapse={togglePanel}
            />
            <div
              className="panel-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整阅读助手宽度"
              tabIndex={0}
              title="拖动调整宽度，双击恢复默认"
              onPointerDown={startResize}
              onKeyDown={onResizerKey}
              onDoubleClick={resetPanelWidth}
            />
          </>
        )}
        {!pdfMode && !dualMode && !blocksReady ? (
          <div className="reader-parse-wait" role="status">
            {!parseError && <div className="spinner" />}
            <strong>{parseError ? '暂时无法准备流式阅读' : '正在解析版面、图表和公式…'}</strong>
            <p>{parseError || '解析完成后会自动进入翻译阅读；也可以先返回原版 PDF。'}</p>
            {parseError && <button className="btn" onClick={() => void retryParse()}>重试解析</button>}
            <button className="btn" onClick={enterOriginal}>返回原版 PDF</button>
          </div>
        ) : dualMode ? (
          <div className="reader-split">
          <DualReader
            showSource={dualShowSource}
            syncEnabled={dualSync}
            translationReady={translatedPdfReady}
            zoomLeft={dualZoomLeft}
            zoomRight={dualZoomRight}
            splitRatio={dualSplit}
            onSplitRatioChange={setDualSplit}

            progress={
              localPdfRemote || translatedPdfReady || skeletonPhase === 'idle'
                ? null
                : {
                    done: progressDone,
                    total: progressTotal,
                    building: skeletonPhase === 'building',
                    stage: engineStage,
                    stageDone: engineStageDone,
                    stageTotal: engineStageTotal,
                  }
            }
            pdfPane={
              <PdfPaneChrome active={active} side="source" page={pdfPage} pageCount={paper.page_count} zoom={dualZoomLeft} onZoom={setDualZoomLeft}>
              <Suspense
                fallback={
                  <div className="pdf-view">
                    <div className="pdf-pages">
                      <p className="pdf-page-hint">正在准备原版 PDF…</p>
                    </div>
                  </div>
                }
              >
                <PdfPages
                  active={active}
                  paperId={paperId}
                  pageCount={paper.page_count}
                  pageSizes={paper.page_sizes}
                  initialPage={visiblePage}
                  width={pdfWidth}
                  zoom={dualZoomLeft}
                  compact={dualShowSource || isMobileShell()}
                  tool={pdfTool}
                  onToolChange={setPdfTool}
                  onZoomWheel={zoomDualLeftByWheel}
                  jump={pdfJump}
                  onPageChange={setPdfPage}
                  onDocumentLoaded={narrowLayout ? captureDirectoryDoc : undefined}
                  pageUrls={pageUrls}
                  pdfUrl={pdfHref}
                  annotations={annotations}
                  annotationActions={annotationActions}
                  onOpenAnnotation={openAnnotation}
                  onAskQuote={addQuote}
                  clickOpensSidebar
                  reviewMode={false}
                  focusAnnotation={focusAnnotation}
                  pdfSide="source"
                  highlights={EMPTY_READING_HIGHLIGHTS}
                  onOpenHighlight={openHighlight}
                />
              </Suspense>
              </PdfPaneChrome>
            }
            translationPane={
              <PdfPaneChrome active={active} side="zh" page={dualPageRight} pageCount={paper.page_count} zoom={dualZoomRight} onZoom={setDualZoomRight} ready={translatedPdfReady}>
              {translatedPdfReady ? (
                <Suspense
                  fallback={
                    <div className="pdf-view">
                      <div className="pdf-pages">
                        <p className="pdf-page-hint">正在准备译文 PDF…</p>
                      </div>
                    </div>
                  }
                >
                  <PdfPages
                  active={active}
                    paperId={paperId}
                    pageCount={paper.page_count}
                    pageSizes={paper.page_sizes}
                    initialPage={dualStartPage}
                    width={pdfWidth}
                    zoom={dualZoomRight}
                    compact={dualShowSource || isMobileShell()}
                    tool={pdfTool}
                    onToolChange={setPdfTool}
                    onZoomWheel={zoomDualRightByWheel}
                    onPageChange={setDualPageRight}
                    jump={!dualShowSource ? pdfJump : null}
                    pageUrls={translatedPageUrls}
                    pdfUrl={translatedPdfUrl}
                    annotations={annotations}
                    annotationActions={annotationActions}
                    onOpenAnnotation={openAnnotation}
                    onAskQuote={addQuote}
                    clickOpensSidebar={dualShowSource}
                    focusAnnotation={focusAnnotation}
                    pdfSide="zh"
                    layoutBlocks={paper.blocks}
                    reviewMode={pdfReview && !dualShowSource && !narrowLayout}
                  />
                </Suspense>
              ) : localPdfRemote ? (
                <MobilePdfTranslationPanel translation={mobilePdfTranslation} onSettings={worker => {
                  setConnectionSettings(worker==='paired');setSettingsOpen(true)
                }} />
              ) : (
                <TranslationSkeleton
                  pageCount={paper.page_count}
                  pageSizes={paper.page_sizes}
                  currentPage={pdfPage}
                  phase={skeletonPhase}
                  done={progressDone}
                  total={progressTotal}
                  statusText={skeletonPhase === 'idle' ? (parseError || (translationNotice?.tone !== 'info' ? translationNotice?.text : undefined)) : translationNotice?.tone === 'info' ? translationNotice.text : undefined}
                  detail={skeletonPhase === 'idle' ? (parseError ? undefined : translationNotice?.detail) : undefined}
                  estimate={skeletonPhase === 'translating' ? estimate : undefined}
                  actionLabel={skeletonPhase === 'idle' ? (parseError ? '重试解析' : translationNotice?.action ? noticeActionText[translationNotice.action] : translationNotice ? undefined : '重试翻译') : undefined}
                  onAction={skeletonPhase === 'idle' ? (parseError ? () => void retryParse() : runNoticeAction) : undefined}
                  stageText={
                    skeletonPhase === 'translating' && engineStage
                      ? engineStageText(
                          engineStage,
                          engineStageDone,
                          engineStageTotal,
                          '正在翻译全文',
                        )
                      : ''
                  }
                />
              )}
              </PdfPaneChrome>
            }
          />
          {comparingPdf && !narrowLayout && (
            <NotesDock
              open={notesDockOpen}
              count={listedAnnotations.length}
              paper={paper}
              annotations={listedAnnotations}
              onClose={closeNotesDock}
              onJump={jump}
              onUpdate={annotationActions?.update ?? (async () => {})}
              onDelete={annotationActions?.remove ?? (async () => {})}
              focusAnnotation={focusAnnotation}
              onFocus={focusPdfAnnotation}
              defaultSide="source"
            />
          )}
          </div>
        ) : pdfMode ? (
          <PdfPaneChrome active={active} side="source" page={pdfPage} pageCount={paper.page_count} zoom={pdfZoom} onZoom={setPdfZoom}>
          <Suspense
            fallback={
              <div className="pdf-view">
                <div className="pdf-pages">
                  <p className="pdf-page-hint">正在准备原版 PDF…</p>
                </div>
              </div>
            }
          >
            <PdfPages
                  active={active}
              allowSupplements
              paperId={paperId}
              pageCount={paper.page_count}
              pageSizes={paper.page_sizes}
              initialPage={visiblePage}
              width={pdfWidth}
              compact={isMobileShell()}
              zoom={pdfZoom}
              tool={pdfTool}
              onToolChange={setPdfTool}
              onZoomWheel={zoomByWheel}
              jump={pdfJump}
              onPageChange={setPdfPage}
                  onDocumentLoaded={narrowLayout ? captureDirectoryDoc : undefined}
              pageUrls={pageUrls}
              pdfUrl={pdfHref}
              annotations={annotations}
              annotationActions={annotationActions}
              onOpenAnnotation={openAnnotation}
              onAskQuote={addQuote}
              reviewMode={pdfReview && !narrowLayout}
              focusAnnotation={focusAnnotation}
              highlights={EMPTY_READING_HIGHLIGHTS}
              onOpenHighlight={openHighlight}
            />
          </Suspense>
          </PdfPaneChrome>
        ) : (
          <Reader
            compactMetadata={narrowLayout}
            sourceNotice={localReflowNotice}
            onOpenOriginal={() => setPdfReadingMode('source')}
            reviewMode={pdfReview && !narrowLayout}
            focusAnnotation={focusAnnotation}
            tool={reflowTool}
            paper={paper}
            mode={mode}
            scale={scale}
            scrollRef={scrollRef}
            canTranslate={configured}
            translationFailures={translationFailures}
            onRetryTranslation={retryReflowTranslation}
            formulaActive={active && paperId !== 'demo' && localKind !== 'storyreader'}
            formulaConfigured={formulaConfigured}
            formulaRevision={settingsVersion}
            onOpenVisionSettings={openVisionSettings}
            autoTranslate={autoTranslate}
            onOpenSettings={openAnswerSettings}
            hint={
              !configured
                ? (isMobileShell() && translated > 0 ? '' : '未配置回答模型，翻译未开启。填写模型与密钥后，打开论文会自动翻译当前页和下一页。')
                : sameLanguage(paperLang, targetLang) && !autoTranslate
                  ? `本篇原文是${PAPER_LANG_LABELS[paperLang]}，与目标译文语言一致，已默认关闭翻译。可在顶栏开启自动翻译。`
                  : !autoTranslate
                    ? '自动翻译已关闭，可在顶栏开启自动翻译。'
                    : pageTranslating
                      ? '正在翻译当前页…'
                      : '当前页还没有译文，停在这里几秒会自动开始翻译。'
            }
            annotations={annotations}
            annotationActions={annotationActions}
            highlights={highlights}
            contextIds={contextIds}
            onAttachContext={attachContext}
            onAskQuote={addQuote}
            onOpenAnnotation={openAnnotation}
            onOpenHighlight={openHighlight}
          />
        )}

      </div>

      {(active || tabletWorkspace) && (!(pdfMode && pdfExpanded) || narrowLayout) && (
        <MobileDock
          active={active}
          localPdfOnly={paperId.startsWith('localpdf-')}
          pdfDocument={pdfDirectoryDoc?.paperId === paperId ? pdfDirectoryDoc.doc : null}
          pdfReading={pdfMode || dualMode}
          contentReady={blocksReady}
          paperId={paperId}
          paper={paper}
          outline={outline}
          points={points}
          activeId={activeId}
          onJump={jump}
          onOpenSettings={(kind) => {
            setSettingsKind(kind ?? 'answer')
            setSettingsOpen(true)
          }}
          settingsVersion={settingsVersion}
          annotations={tabletWorkspace ? annotations : listedAnnotations}
          onUpdateAnnotation={annotationActions?.update ?? (async () => {})}
          onDeleteAnnotation={annotationActions?.remove ?? (async () => {})}
          highlights={highlights}
          focusAnnotation={focusAnnotation}
          focusHighlight={focusHighlight}
          contextItems={contextItems}
          onRemoveContext={removeContext}
          onClearContext={clearContext}
          quotes={quotes}
          onRemoveQuote={removeQuote}
          onClearQuotes={clearQuotes}
          quoteFocus={quoteFocus}
          focusChat={quoteFocus}
        />
      )}

      <TabletAnnotatedExport paperId={paperId} active={active && tabletWorkspace} />

      <SettingsDialog
        open={active && settingsOpen}
        onClose={() => {setSettingsOpen(false);setConnectionSettings(false)}}
        initialConnection={connectionSettings}
        initialKind={settingsKind}
        sampleImage={sampleImage}
        onSaved={(next) => {
          setConfigured(Boolean(readyModel(next, 'answer')))
          setSettingsVersion((v) => v + 1)
          requested.current.clear() // 换模型后允许重翻
          setTranslationFailures({})
          void syncVisionConfig() // 识图模型变了：同步给服务端，重新解析时生效
        }}
      />
    </div>
  )
}
