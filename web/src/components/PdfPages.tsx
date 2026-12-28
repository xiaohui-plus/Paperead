import {
  memo,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
} from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { createPortal } from 'react-dom'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'react-pdf/dist/Page/TextLayer.css'
import '../pdf-ink-input.css'
import { mergeWaveLineRects, waveRoomRatio } from '../lib/pdfWaveUnderline'
import { InkBounds, InkTrace, pointInRect, pointerSamples, rectangleOutline, type InkPoint } from '../lib/pdfInkInput'
import { inkBox, inkRect, lassoHits, moveInk, scaleInk, transformInk, snapInkShape } from '../lib/pdfInkEdit'
import { useTabletSupplementPages } from './TabletSupplementPages'
import { savedInkPath, eraseInkStroke } from '../lib/pdfInkGeometry'
import { snapPenMark } from '../lib/pdfPenMark'
import { mediaUrl, isMobileShell } from '../lib/mobile'
import { useTabletWorkspace } from '../lib/tabletWorkspace'
import { useTabletReaderPrefs } from '../lib/tabletReaderPrefs'
import { mobilePdfPixelRatio, mobilePdfRasterUrl } from '../lib/mobilePdfResolution'
import type { Block, ReaderQuoteDraft } from '../types'
import type {
  Annotation,
  AnnotationColor,
  AnnotationKind,
  AnnotationLineStyle,

  PdfRect,
  PdfStroke,
  ReadingHighlight,
} from '../lib/library'
import { ANNOTATION_COLOR_HEX } from '../lib/library'
import { penPrefs, eraserPrefs, activeTabletInkBrush, TABLET_INK_PROFILES } from '../lib/annotationPrefs'
import { PdfMarginNotes } from './WordCommentMargin'
import { TabletPdfAnnotationPins } from './TabletAnnotationPopup'
import type { AnnotationActions } from './Annotations'
import { PDF_VIEWPORT_RESIZED, PDF_PANE_PANNED } from '../lib/pdfViewport'
import {
  AnnotationContextMenu,
  AnnotationPopover,
  AnnotationToolbar,
  DRAW_STROKE_BLOCK_ID,
  HIGHLIGHT_LABELS,
  PdfToolPalette,
  SelectionToolbar,
  TranslateCard,
  isDrawStrokeAnnotation,
  isPdfDrawTool,
  isPdfTextTool,
  uiZoom,
  type PdfAnnotTool,
  type PdfDrawTool,

  type PdfTool,
  type PinnedTranslate,
} from './Annotations'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// The dependency carries these resources locally. Stable options avoid
// PDF.js reloading the document whenever page or annotation state changes.
const TRANSLATED_PDF_OPTIONS = {
  cMapUrl: '/pdfjs-support/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs-support/standard_fonts/',
  wasmUrl: '/pdfjs-support/wasm/',
  iccUrl: '/pdfjs-support/iccs/',
}


interface Props {
  active?: boolean
  /** Supplemental paper belongs to the single original-PDF reader only. */
  allowSupplements?: boolean
  paperId: string
  pageCount: number
  /** 每页 [宽, 高]（PDF 点）；用来给页图占位，跳页时不会因为图片没加载而错位 */
  pageSizes?: [number, number][]
  /** 切到原版时停留的页码（1 起），进来后直接滚到这一页 */
  initialPage: number
  /** 页面显示宽度（px）；图片按固定分辨率取，缩放只改 CSS 宽度 */
  width: number
  /**
   * 页面放大倍率（1 = 适配当前宽度）。大于 1 时页宽超出容器、可横向滚动，
   * 双栏对比用它做「放大到只显示页面一部分」的局部放大。
   */
  zoom?: number
  /** 当前标注工具（顶栏切换）：hand＝平移，其余为划词/自由绘制；null＝普通文本选择 */
  tool?: PdfTool | null
  /** 顶栏工具切换回调（含手型与退出到 null） */
  onToolChange?: (tool: PdfTool | null) => void
  /** Ctrl/⌘ + 滚轮：-1 缩小、+1 放大，倍率由外层维护 */
  onZoomWheel?: (delta: 1 | -1) => void
  /** 面板里点目录/重点/图表时滚到对应页；token 变化即触发。双栏不传，交给滚动联动 */
  jump?: { page: number; token: number } | null
  onPageChange: (page: number) => void
  onDocumentLoaded?: (doc: PDFDocumentProxy) => void
  /** 离线页图（页码 → blob URL）；有值时不再请求服务器 */
  pageUrls?: Record<number, string>
  /** PDF 文件地址；有值时用 pdf.js 文本层渲染，可在原文上划词批注 */
  pdfUrl?: string | null
  annotations?: Annotation[]
  annotationActions?: AnnotationActions
  /** 双击页面上已有的荧光笔/批注：左侧批注栏切到并定位到这一条 */
  onOpenAnnotation?: (annotation: Annotation) => void
  /**
   * 对照模式下单击已有批注：不再就地浮出小窗，而是直接拉起右侧固定批注栏并定位。
   * 由视图层根据是否处于对照布局决定，独立 PDF 阅读仍保留就地小窗。
   */
  clickOpensSidebar?: boolean
  /** 划词工具条点「提问」：把原版 PDF 里选中的文字带到左侧问答面板 */
  onAskQuote?: (quote: ReaderQuoteDraft) => void
  /** 审阅模式：在每一页右侧按位置渲染批注卡片（类似 Word 的批注气泡） */
  reviewMode?: boolean
  compact?: boolean
  /** 双击标注后聚焦：右侧对应卡片滚动到视野并闪两下 */
  focusAnnotation?: { id: string; at: number } | null
  /**
   * PDF 标注所在侧：'source' = 原文 PDF（默认），'zh' = 译文 PDF。
   * 两侧共用同一批标注数据，靠它把原文/译文标注隔离开，避免画到对面页面上。
   */
  pdfSide?: 'source' | 'zh'
  /** 原论文的表格边界，用于识别保持原版式的译文 PDF 表格。 */
  layoutBlocks?: Block[]
  /** 自动阅读重点：在原文 PDF 的文本层上按原文片段定位并高亮 */
  highlights?: ReadingHighlight[]
  /** 双击 PDF 上的自动阅读重点：切到左侧「阅读重点」并定位 */
  onOpenHighlight?: (highlight: ReadingHighlight) => void
}

interface PdfSelection {
  page: number
  quote: string
  rects: PdfRect[]
  pages?: SelectedPdfPage[]
  /** 选区在视口里的位置，用于浮出工具条 */
  rect: DOMRect
}

/** 跨页选区里属于某一页的部分：本页引文 + 本页矩形 */
interface SelectedPdfPage {
  page: number
  quote: string
  rects: PdfRect[]
}

/** 自定义选区高亮：每页一组按行合并后的连续矩形 */
interface PageSelectionRects {
  page: number
  rects: PdfRect[]
}

/** 原文 PDF 上的自动阅读重点：一条重点在页内的一组归一化矩形 */
interface PageAutoHighlight {
  highlight: ReadingHighlight
  rects: PdfRect[]
}

function sameAutoRects(
  left: PageAutoHighlight[] | undefined,
  right: PageAutoHighlight[],
): boolean {
  if (left === right) return true
  if (!left || left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i].highlight.id !== right[i].highlight.id) return false
    if (left[i].rects.length !== right[i].rects.length) return false
    for (let j = 0; j < left[i].rects.length; j += 1) {
      const a = left[i].rects[j]
      const b = right[i].rects[j]
      if (
        Math.abs(a.x - b.x) > 0.0004 ||
        Math.abs(a.y - b.y) > 0.0004 ||
        Math.abs(a.w - b.w) > 0.0004 ||
        Math.abs(a.h - b.h) > 0.0004
      ) {
        return false
      }
    }
  }
  return true
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function normalizeRect(rect: DOMRect, frame: DOMRect): PdfRect {
  const x = clamp01((rect.left - frame.left) / Math.max(1, frame.width))
  const y = clamp01((rect.top - frame.top) / Math.max(1, frame.height))
  return {
    x,
    y,
    // 宽高各自截断到页面边界内：文本层若比页面略宽，高亮条会被页框裁掉，看着像「右边少了半截」
    w: Math.min(clamp01(rect.width / Math.max(1, frame.width)), 1 - x),
    h: Math.min(clamp01(rect.height / Math.max(1, frame.height)), 1 - y),
  }
}

const RECT_EPS = 0.0015

/**
 * 把一条自动重点句子对到本页文本层，返回若干「本页能对上的连续字符段」。
 *
 * 先做整句精确匹配（去掉空白）；整句因跨页、连字符断词、换行拆分而无法整段对上时，
 * 退回按词序列匹配本页能连续对上的词段——这样跨页/断行的重点句子不会整句丢失，
 * 也不会只标出句首 16 个字符造成「间断、没标完整」。
 */
function matchQuoteSegments(hay: string, quote: string): Array<[number, number]> {
  const needle = quote.replace(/\s+/g, '')
  if (!needle || !hay) return []
  const exact = hay.indexOf(needle)
  if (exact >= 0) return [[exact, exact + needle.length - 1]]
  const strip = (word: string) =>
    word.replace(/^[^A-Za-z0-9\u4e00-\u9fff]+|[^A-Za-z0-9\u4e00-\u9fff]+$/g, '')
  const words = quote
    .split(/\s+/)
    .map(strip)
    .filter((word) => word.length >= 2)
  // 中文等无空格整句：退回最长前缀匹配，至少标出本页能对上的开头一段
  if (words.length < 2) {
    const prefix = strip(quote.replace(/\s+/g, '').slice(0, 24))
    const at = prefix ? hay.indexOf(prefix) : -1
    return at >= 0 ? [[at, at + prefix.length - 1]] : []
  }
  const segments: Array<[number, number]> = []
  let cursor = 0
  let matched = 0
  for (const word of words) {
    const at = hay.indexOf(word, cursor)
    if (at < 0) continue
    segments.push([at, at + word.length - 1])
    cursor = at + word.length
    matched += 1
  }
  // 至少连续命中 2 个词才落点，避免常用短词把高亮标到无关位置
  return matched >= 2 ? segments : []
}

/**
 * 把一次选区拆出的矩形合并成「每行一个」。
 *
 * pdf.js 文本层是按 span 排的，`range.getClientRects()` 在同一行会返回多个
 * 互相重叠的小矩形；逐个画半透明色会叠成实色并遮住页面文字，逐个画下划线
 * 则同一行出现两条甚至更多线。先去掉重复框，再把同一行的框横向并成一段，
 * 荧光笔是连续的一条、批注是干净的一条下划线。
 *
 * `maxGapRatio` 限制同一行内可合并的最大横向空隙（相对行高）：选区高亮传入
 * 一个有限值，把单词间的字距抹平又不把跨栏/跳选的两段连成一条；标注沿用默认
 * 的无限大，保持「一行一段」的旧行为。
 */
function mergeLineRects(
  rects: PdfRect[],
  maxGapRatio = Number.POSITIVE_INFINITY,
): PdfRect[] {
  if (rects.length <= 1) return rects.map((rect) => ({ ...rect }))
  // 按 y/x 排序后，完全重合的矩形必然相邻，线性去重即可；原实现对每个矩形全表
  // 扫描是 O(n²)——译文逐字符 span 的选区可达 6000+ 矩形，单次耗时数十毫秒会直接卡住拖动。
  const sorted = rects.map((rect) => ({ ...rect })).sort((a, b) => a.y - b.y || a.x - b.x)
  const unique: PdfRect[] = []
  for (const rect of sorted) {
    const prev = unique[unique.length - 1]
    if (
      prev &&
      Math.abs(prev.x - rect.x) < RECT_EPS &&
      Math.abs(prev.y - rect.y) < RECT_EPS &&
      Math.abs(prev.w - rect.w) < RECT_EPS &&
      Math.abs(prev.h - rect.h) < RECT_EPS
    ) {
      continue
    }
    unique.push(rect)
  }
  const lines: PdfRect[] = []
  for (const rect of unique) {
    const line = lines.find((item) => {
      if (Math.abs(item.y - rect.y) > Math.max(item.h, rect.h) * 0.45) return false
      const gap = Math.max(rect.x - (item.x + item.w), item.x - (rect.x + rect.w))
      return gap <= Math.max(item.h, rect.h) * maxGapRatio
    })
    if (!line) {
      lines.push({ ...rect })
      continue
    }
    const left = Math.min(line.x, rect.x)
    const right = Math.min(1, Math.max(line.x + line.w, rect.x + rect.w))
    const top = Math.min(line.y, rect.y)
    const bottom = Math.min(1, Math.max(line.y + line.h, rect.y + rect.h))
    line.x = left
    line.y = top
    line.w = Math.max(0, right - left)
    line.h = Math.max(0, bottom - top)
  }
  return lines
}

/** 判断一条标注是否属于当前 PDF 侧（原文/译文）；旧数据无 pdf_side 视为原文侧。 */
function annotationOnSide(item: Annotation, side: 'source' | 'zh'): boolean {
  if (side === 'zh') return item.pdf_side === 'zh'
  return item.pdf_side !== 'zh'
}

// 稳定的空数组 / 占位节点：让 memo 化的页面与图层在「选区每帧变化」时能浅比较跳过重渲染。
const EMPTY_RECTS: PdfRect[] = []
const EMPTY_AUTO: PageAutoHighlight[] = []
const PAGE_LOADING_NODE = <span className="pdf-page-loading" />
const PAGE_ERROR_NODE = <span className="pdf-page-loading">页面加载失败</span>
// react-pdf 的 Page 是普通函数组件；memo 后 selection 变化不再触发 16 页重渲染。
const MemoPage = memo(Page)

const EMPTY_HIGHLIGHTS: ReadingHighlight[] = []
const EMPTY_ANNOTATIONS: Annotation[] = []

function comparisonRasterWidth(width: number, zoom: number): number {
  return Math.max(160, Math.round(Math.min(width, window.innerWidth / 2) * Math.max(1, zoom)))
}


/** 页内标注层：按归一化矩形画荧光笔填色或彩色下划线。 */
const PdfAnnotationLayer = memo(function PdfAnnotationLayer({
  page,
  annotations,
  pdfSide,
  pageAspect,
}: {
  page: number
  annotations: Annotation[]
  pdfSide: 'source' | 'zh'
  pageAspect: number
}) {
  const items = annotations.filter(
    (item) =>
      item.page === page &&
      item.rects?.length &&
      !item.strokes?.length &&
      annotationOnSide(item, pdfSide),
  )
  if (!items.length) return null
  // 同页同类型同颜色的标注合并成一簇：重复划同一段文字时，两条半透明矩形
  // 完全重合会叠成一条更深的框（肉眼就是「上下两层框」），合并后只画一次。
  const groups = new Map<
    string,
    { kind: string; color: string; lineStyle: string; rects: PdfRect[] }
  >()
  for (const item of items) {
    // 下划线与波浪线都属于批注，但要各自合并/绘制，不能混成一层
    const lineStyle =
      item.kind === 'comment' ? item.line_style ?? 'underline' : 'none'
    const key = `${item.kind}:${item.color}:${lineStyle}`
    const group =
      groups.get(key) ??
      { kind: item.kind, color: item.color, lineStyle, rects: [] }
    const sourceRects = item.rects ?? []
    group.rects.push(...(lineStyle === 'wavy'
      ? mergeWaveLineRects(sourceRects, pageAspect)
      : pdfSide === 'zh' ? sourceRects : mergeLineRects(sourceRects, 1.2)))
    groups.set(key, group)
  }
  const waveGroups = [...groups.values()].filter(group => group.lineStyle === 'wavy')
  const mergedWaves = new Map(waveGroups.map(group => [group, mergeWaveLineRects(group.rects, pageAspect, false)]))
  const allWaves = [...mergedWaves.values()].flat()
  return (
    <div className="pdf-annot-layer" aria-hidden>
      {[...groups.entries()].flatMap(([key, group]) =>
        (mergedWaves.get(group) ?? mergeOverlaps(group.rects)).map((rect, index) => {
          const room = group.lineStyle === 'wavy' ? waveRoomRatio(rect, allWaves) : undefined
          return (
          <span
            key={`${key}-${index}`}
            className={`pdf-annot pdf-annot-${group.kind} pdf-annot-${group.color}${
              group.kind === 'comment' ? ` pdf-annot-line-${group.lineStyle}` : ''
            }`}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.w * 100}%`,
              height: `${rect.h * 100}%`,
              ...(room !== undefined ? { '--wave-room': `${room * 100}%` } : {}),
            } as CSSProperties}
          />
        )}),
      )}
    </div>
  )
})

interface DrawGesture {
  pointerId: number
  page: number
  frame: HTMLElement
  capture: HTMLDivElement
  tool: PdfDrawTool | 'underline' | 'wavy'
  textMark?: 'highlight'|'underline'|'wavy'
  bounds: InkBounds
  trace: InkTrace | null
  annotationColor: AnnotationColor
  snapEnabled?: boolean
  snapTimer?: number
  snapped?: InkPoint[]
  snapAnchor?: InkPoint
  lasso?: {mode:'select'|'move'|'scale';start:InkPoint;points:InkPoint[];path?:SVGPolylineElement;layer?:SVGSVGElement;targets:Annotation[];from?:PdfRect;to?:PdfRect}
}
interface PendingInk {
  rowId: string | null
  timeout: number | null
}

/** 把一条笔迹渲染成 SVG 折线（单点渲染成一个小圆点）。 */
const InkStroke = memo(function InkStroke({
  stroke,
  marker,
}: {
  stroke: PdfStroke
  marker: boolean
}) {
  const pts = stroke.points
  if (!pts.length) return null
  const smooth=savedInkPath(stroke)
  if(smooth)return <path d={smooth} fill={stroke.color} fillOpacity={stroke.opacity} stroke="none" />
  if (pts.length === 1) {
    const [x, y] = pts[0]
    return (
      <polyline
        points={`${x},${y} ${x + 0.0001},${y}`}
        fill="none"
        stroke={stroke.color}
        strokeOpacity={stroke.opacity}
        strokeWidth={stroke.width}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        style={marker ? { mixBlendMode: 'multiply' } : undefined}
      />
    )
  }
  return (
    <polyline
      points={pts.map(([x, y]) => `${x},${y}`).join(' ')}
      fill="none"
      stroke={stroke.color}
      strokeOpacity={stroke.opacity}
      strokeWidth={stroke.width}
      strokeLinecap="round"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
      style={marker ? { mixBlendMode: 'multiply' } : undefined}
    />
  )
})

/** 已保存的自由笔迹层（荧光笔 / 手写）。 */
const PdfInkLayer = memo(function PdfInkLayer({
  page,
  annotations,
  pdfSide,
  erasePreview,
}: {
  page: number
  annotations: Annotation[]
  pdfSide: 'source' | 'zh'
  /** 橡皮拖拽过程中的实时笔迹（按标注 id 覆盖原笔迹；空数组表示已擦净） */
  erasePreview?: Map<string, PdfStroke[]> | null
}) {
  const items = annotations.filter(
    (item) => item.page === page && item.strokes?.length && annotationOnSide(item, pdfSide),
  )
  if (!items.length) return null
  return (
    <svg className="pdf-ink-layer" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
      {items.flatMap((item) =>
        (erasePreview?.get(item.id) ?? item.strokes ?? []).map((stroke, index) => (
          <InkStroke
            key={`${item.id}-${index}`}
            stroke={stroke}
            marker={item.kind === 'highlight'}
          />
        )),
      )}
    </svg>
  )
})

/** 橡皮拖拽中的临时状态：候选标注 + 各自擦除后的剩余笔迹。 */
interface EraseSession {
  frame: HTMLElement
  targets: Annotation[]
  /** 标注 id → 擦除后的剩余笔迹（空数组＝整条擦净） */
  strokes: Map<string, PdfStroke[]>
  /** 上一次取样的归一化坐标，用于快速拖动时插值 */
  last: { x: number; y: number }
}

/** 两组笔迹是否完全一致（坐标逐点比较），用于跳过没有变化的标注。 */
function sameStrokes(left: PdfStroke[], right: PdfStroke[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i].points
    const b = right[i].points
    if (a.length !== b.length) return false
    for (let j = 0; j < a.length; j += 1) {
      if (a[j][0] !== b[j][0] || a[j][1] !== b[j][1]) return false
    }
  }
  return true
}

/**
 * 聚焦层：备注面板点某条标注后，在 PDF 上把对应矩形高亮闪一下（原文 ↔ 批注双向对应）。
 * 与合并绘制的标注层分开，保证只闪「被点的那一条」而不影响同色合并色块。
 */
const PdfFocusAnnotationLayer = memo(function PdfFocusAnnotationLayer({
  rects,
}: {
  rects: PdfRect[]
}) {
  if (!rects.length) return null
  return (
    <div className="pdf-annot-layer pdf-annot-focus-layer" aria-hidden>
      {rects.map((rect, index) => (
        <span
          key={index}
          className="pdf-annot-focus"
          style={{
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.w * 100}%`,
            height: `${rect.h * 100}%`,
          }}
        />
      ))}
    </div>
  )
})

/**
 * 原文 PDF 的自动阅读重点层：按「研究目标 / 研究方法 / 主要结论」三类颜色
 * 画半透明底色。透明度对齐用户荧光笔，保证不压住 PDF 字形。
 */
const PdfAutoHighlightLayer = memo(function PdfAutoHighlightLayer({
  rects,
}: {
  rects: PageAutoHighlight[]
}) {
  if (!rects.length) return null
  return (
    <div className="pdf-auto-hl-layer" aria-hidden>
      {rects.flatMap((item, groupIndex) =>
        item.rects.map((rect, index) => (
          <span
            key={`${item.highlight.id}-${groupIndex}-${index}`}
            data-hl={item.highlight.id}
            className={`pdf-auto-hl pdf-auto-${item.highlight.category}`}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.w * 100}%`,
              height: `${rect.h * 100}%`,
            }}
          />
        )),
      )}
    </div>
  )
})

/**
 * 把同色跨标注的重叠矩形并成一段。
 *
 * 只合并真正相交（同一行且横向有交集）的框，中间留白不填色，因此不会把
 * 同一行里两处分开的荧光笔连成一条；完全重合的重复标注只保留一个。
 */
function mergeOverlaps(rects: PdfRect[]): PdfRect[] {
  const out: PdfRect[] = []
  for (const rect of rects) {
    let merged = false
    for (const line of out) {
      const sameLine = Math.abs(line.y - rect.y) <= Math.max(line.h, rect.h) * 0.45
      const overlapsX = rect.x < line.x + line.w - RECT_EPS && rect.x + rect.w > line.x + RECT_EPS
      if (!sameLine || !overlapsX) continue
      const left = Math.min(line.x, rect.x)
      const right = Math.min(1, Math.max(line.x + line.w, rect.x + rect.w))
      const top = Math.min(line.y, rect.y)
      const bottom = Math.min(1, Math.max(line.y + line.h, rect.y + rect.h))
      line.x = left
      line.y = top
      line.w = Math.max(0, right - left)
      line.h = Math.max(0, bottom - top)
      merged = true
      break
    }
    if (!merged) out.push({ ...rect })
  }
  return out
}

/**
 * 自定义选区高亮层。
 *
 * 浏览器原生 `::selection` 是按 pdf.js 的 span 逐块绘制的：词与词之间有缝、
 * 相邻 span 重叠处还会叠成更深的色块。标准 PDF 阅读器的选区是「每行一条
 * 连续矩形」，这里用 `range.getClientRects()`（已按行合并）自己画一层，
 * 原生高亮在 CSS 里设成透明。
 */
const PdfSelectionLayer = memo(function PdfSelectionLayer({ rects }: { rects: PdfRect[] }) {
  if (!rects.length) return null
  return (
    <div className="pdf-selection-layer" aria-hidden>
      {rects.map((rect, index) => (
        <span
          key={index}
          className="pdf-selection"
          style={{
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.w * 100}%`,
            height: `${rect.h * 100}%`,
          }}
        />
      ))}
    </div>
  )
})

/**
 * 找页面里离 (x, y) 最近的字符位置。
 *
 * pdf.js 的文本层是「每个 span 绝对定位」的，文字之间的空白不属于任何字符；
 * 浏览器原生选择在空白处按下不会启动，所以用户必须正好点中文字才能划选。
 * 标准 PDF 阅读器的做法是把空白处的按下点吸附到最近的字符：优先交给
 * `caretRangeFromPoint`，浏览器不支持或没命中文本层时退回到遍历 span 求最近点。
 *
 * `direction` 用于双栏版式的栏缝：向右拖（1）时只在鼠标右侧的字符里找，
 * 向左拖（-1）时只在左侧找，避免从栏缝起拖却把相邻栏的行尾一起选进来。
 */
function caretAtPoint(
  frame: HTMLElement,
  x: number,
  y: number,
  direction: -1 | 0 | 1 = 0,
): { node: Node; offset: number } | null {
  const layer = frame.querySelector<HTMLElement>('.textLayer')
  if (!layer) return null
  // 快路径：无方向约束（拖动过程中每帧都会调用）时用浏览器原生 caret 命中（O(1)），
  // 避免遍历逐字符 span——译文一页可达 3000+ 个 span，全量求最近点单次约 6ms。
  // 原生命中必须确实落在本页文本层，否则回退到下面按几何距离遍历 span 的慢路径。
  if (direction === 0) {
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    }
    const range = doc.caretRangeFromPoint?.(x, y)
    if (
      range &&
      range.startContainer.nodeType === Node.TEXT_NODE &&
      layer.contains(range.startContainer)
    ) {
      return { node: range.startContainer, offset: range.startOffset }
    }
    const pos = doc.caretPositionFromPoint?.(x, y)
    if (pos && pos.offsetNode.nodeType === Node.TEXT_NODE && layer.contains(pos.offsetNode)) {
      return { node: pos.offsetNode, offset: pos.offset }
    }
  }
  // 不能直接用 caretRangeFromPoint（见上）：它在页面空白处会按阅读顺序跳到任意一侧
  // （右栏右侧的空白常吸到左栏行尾）。需要方向约束时统一遍历 span 按几何距离取，
  // 才能保证「从栏缝向右拖只吸右栏」。
  let best: { node: Node; offset: number; distance: number } | null = null
  for (const span of Array.from(layer.querySelectorAll<HTMLElement>('span'))) {
    const text = span.firstChild
    if (!text || text.nodeType !== Node.TEXT_NODE) continue
    const content = text.textContent ?? ''
    if (!content) continue
    for (const rect of span.getClientRects()) {
      if (rect.width <= 0 || rect.height <= 0) continue
      if (direction > 0 && rect.right < x) continue
      if (direction < 0 && rect.left > x) continue
      const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
      const distance = dx * dx + dy * dy
      if (best && best.distance <= distance) continue
      const ratio = Math.min(1, Math.max(0, (x - rect.left) / rect.width))
      best = {
        node: text,
        offset: Math.round(ratio * content.length),
        distance,
      }
    }
  }
  // 该方向上没有任何字符（例如点在页面最右侧的空白里）时退回全局最近点
  if (!best && direction !== 0) return caretAtPoint(frame, x, y, 0)
  return best ? { node: best.node, offset: best.offset } : null
}

/**
 * 把整页选区按页裁开：返回该页范围内的 Range 副本，跨页拖动时每页各得一条引文。
 *
 * 这是浏览器原生 Range 的标准做法（pdf.js 官方阅读器、Zotero 等同理），不需要
 * 自己维护"行/栏"模型——阅读顺序由 PDF 文本层的内容流顺序决定。
 */
function clipRangeToFrame(range: Range, frame: HTMLElement): Range | null {
  // 与整页不相交（选区整体在本页之前或之后）直接跳过，顺便省掉本页树遍历。
  // 这里用 intersectsNode 而不是 compareBoundaryPoints：后者的 START_TO_END /
  // END_TO_START 语义是按「源区间端点 → 本区间端点」组合的，极易写反，
  // 一旦方向搞错就会把任何正常选区都判成「不相交」，划词彻底失效。
  if (!range.intersectsNode(frame)) return null
  const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT)
  let first: Text | null = null
  let last: Text | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    if (!text.data) continue
    if (!first) first = text
    last = text
  }
  if (!first || !last) return null
  const part = document.createRange()
  // 选区端点落在本页内就用真实端点，否则说明选区盖过了整页，取本页首尾文字
  if (frame.contains(range.startContainer)) {
    part.setStart(range.startContainer, range.startOffset)
  } else {
    part.setStart(first, 0)
  }
  if (frame.contains(range.endContainer)) {
    part.setEnd(range.endContainer, range.endOffset)
  } else {
    part.setEnd(last, last.data.length)
  }
  return part
}

/** 两次选区高亮是否等价（避免 selectionchange 反复触发时的无谓重渲染） */
function sameSelectionRects(
  left: PageSelectionRects[],
  right: PageSelectionRects[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a.page !== b.page || a.rects.length !== b.rects.length) return false
    for (let j = 0; j < a.rects.length; j += 1) {
      const p = a.rects[j]
      const q = b.rects[j]
      if (
        Math.abs(p.x - q.x) > 0.0004 ||
        Math.abs(p.y - q.y) > 0.0004 ||
        Math.abs(p.w - q.w) > 0.0004 ||
        Math.abs(p.h - q.h) > 0.0004
      ) {
        return false
      }
    }
  }
  return true
}

// 服务端按这个宽度渲染，前端只做等比缩放；再大对公式也没有额外增益。
const RENDER_WIDTH = 1600

/**
 * PDF 画布渲染像素比。
 *
 * pdf.js 的 canvas 内部像素 = 显示宽度 × devicePixelRatio。阅读器根节点带
 * 1.2 倍全局 CSS 缩放（--ui-zoom），普通屏 DPR=1 时位图会被再拉伸 1.2 倍，
 * 图像/公式/图表因此发糊，观感像「预览图」而非原 PDF。
 * 这里取「物理 DPR × 1.2」并兜底到至少 2 倍、上限 3 倍，保证任意显示器下
 * 画布都已按足量像素绘制、缩放不虚。
 */
function pdfPixelRatio(): number {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  return Math.min(3, Math.max(2, dpr * 1.2))
}

/** 审阅模式右侧批注栏宽度与卡片间距（布局像素）。 */
const REVIEW_WIDTH = 244
const REVIEW_GAP = 16
/**
 * 原版 PDF 视图：逐页竖排、连续滚动。
 *
 * 有 PDF 文件时用 pdf.js 渲染页面并叠加透明文本层，文字可以像普通网页一样选中，
 * 选中后能直接划荧光笔 / 写批注；PDF 不可用（离线包只有页图）时回退到服务端页图，
 * 保证任何环境都能看论文。
 */
export const PdfPages = memo(function PdfPages({
  active = true,
  allowSupplements = false,
  paperId,
  pageCount,
  pageSizes,
  initialPage,
  width,
  zoom = 1,
  tool = null,
  onToolChange,
  onZoomWheel,
  jump = null,
  onPageChange,
  onDocumentLoaded,
  pageUrls,
  pdfUrl,
  annotations = EMPTY_ANNOTATIONS,
  annotationActions,
  onOpenAnnotation,
  onAskQuote,
  clickOpensSidebar = false,
  reviewMode = false,
  compact = false,
  focusAnnotation,
  pdfSide = 'source',
  highlights = EMPTY_HIGHLIGHTS,
  onOpenHighlight,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const pagesRef = useRef<HTMLDivElement>(null)
  const displayScaleRef = useRef(1)
  const jumped = useRef(false)
  const total = Math.max(1, pageCount)
  const fitComparison = compact && !reviewMode
  const mobileResolution = isMobileShell()
  const [pdfFailed, setPdfFailed] = useState(false)
  // Desktop translated PDFs already contain their final typeset geometry.
  // Avoid downloading and decoding a second whole-page PNG for every page.
  const desktopTranslated = pdfSide === 'zh' && !mobileResolution
  const desktopVector = desktopTranslated && Boolean(pdfUrl) && !pdfFailed
  const [vectorFailed, setVectorFailed] = useState<Set<number>>(() => new Set())
  const vectorErrorCallbacks = useRef(new Map<number, () => void>())
  const getVectorErrorCallback = useCallback((page: number) => {
    let callback = vectorErrorCallbacks.current.get(page)
    if (!callback) {
      callback = () => setVectorFailed(prev => prev.has(page) ? prev : new Set([...prev, page]))
      vectorErrorCallbacks.current.set(page, callback)
    }
    return callback
  }, [])
  // 原文本机副本 / blob URL 失效（离线缓存被回收、本机副本损坏）时，退回到后端 API
  // 直链再试一次：原文栏必须由 pdf.js 正常渲染，不能只剩一个空白页框。
  // 译文侧不做这个兜底——译文 PDF 失败时退回原文 PDF 是错的。
  const [apiPdfFallback, setApiPdfFallback] = useState(false)
  const apiPdfUrl = `/api/papers/${encodeURIComponent(paperId)}/file`
  const effectivePdfUrl = pdfSide === 'source' && apiPdfFallback ? apiPdfUrl : pdfUrl
  // 页图兜底：离线 blob 失效时逐页换回后端渲染的页图，避免整栏都是破图空白
  const [pageSrcFix, setPageSrcFix] = useState<Record<number, string>>({})
  const apiPageUrl = (page: number) =>
    mediaUrl(`/api/papers/${encodeURIComponent(paperId)}/page/${page}.png?width=${RENDER_WIDTH}`)
  // react-pdf 在 PDF 加载完成前不会渲染 children；观察器必须等页面节点真正出现后再注册，
  // 否则一次空查询后就再也不会重跑，表现为只能看到前两页。
  const [pdfReady, setPdfReady] = useState(false)
  const [learnedSizes,setLearnedSizes]=useState<Record<number,[number,number]>>({})
  const learnPageSize=useCallback((page:PDFPageProxy)=>{
    if(!paperId.startsWith('localpdf-'))return
    const v=page.getViewport({scale:1})
    setLearnedSizes(prev=>prev[page.pageNumber]?.[0]===v.width&&prev[page.pageNumber]?.[1]===v.height?prev:{...prev,[page.pageNumber]:[v.width,v.height]})
  },[paperId])
  const [available, setAvailable] = useState(0)
  const [visible, setVisible] = useState<Set<number>>(
    // 译文页的视觉由预渲染 PNG 承担，Page 只建透明文本层；逐字符文本层每页
    // 30–50ms，首屏没必要为上下邻页提前建，等真正进入视口再加。
    () =>
      pdfSide === 'zh'
        ? new Set([initialPage])
        : new Set([initialPage - 1, initialPage, initialPage + 1]),
  )
  // 观察器回调里要按当前可见集合做增量更新，但不应因集合变化重建 observer。
  const visibleRef = useRef(visible)
  useEffect(() => {
    visibleRef.current = visible
  }, [visible])
  // 译文页的视觉来自后端预渲染 PNG（PyMuPDF 每页 6–20ms），解码也远比 pdf.js
  // 光栅化 CJK 页面便宜；因此它可以在滚动中立即出现，文本层仍冻结到停滚后再建。
  const [rasterPages, setRasterPages] = useState<Set<number>>(
    () => new Set([initialPage - 1, initialPage, initialPage + 1]),
  )
  // 页图请求失败（后端 404 / 生成失败）时回退到 pdf.js 画布，避免整页空白。
  // A single low-cost opening-page preview gives the user readable content
  // while PDF.js starts. Keep a blob reference across Document's loading
  // replacement so the opening page is not fetched again. Never prefetch
  // neighboring PNGs on the vector-success path.
  const openingPage = useRef(initialPage)
  const [openingVectorReady, setOpeningVectorReady] = useState(false)
  const [openingTextReady, setOpeningTextReady] = useState(false)
  const [openingPreview, setOpeningPreview] = useState('')
  const openingReadyRef = useRef(false)
  const openingPreviewSrc = desktopVector ? pageUrls?.[openingPage.current] : undefined
  useEffect(() => {
    openingReadyRef.current = false
    setOpeningVectorReady(false)
    setOpeningTextReady(false)
    setOpeningPreview('')
    if (!openingPreviewSrc) return
    let url = ''
    const controller = new AbortController()
    const src = openingPreviewSrc.replace(/([?&]width=)\d+(?=&|$)/, '$1' + '1200')
    // The normal vector path wins automatically if it completes quickly.
    const timer = window.setTimeout(async () => {
      if (openingReadyRef.current) return
      try {
        const response = await fetch(src, {signal: controller.signal})
        if (!response.ok || !response.headers.get('content-type')?.includes('image/png')) return
        const body = await response.blob()
        if (controller.signal.aborted || openingReadyRef.current || body.size > 12 * 1024 * 1024) return
        url = URL.createObjectURL(body)
        setOpeningPreview(url)
      } catch { /* vector rendering is still the primary path */ }
    }, 80)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [openingPreviewSrc])
  // The opening preview is readable immediately. Give the selectable text
  // layer the first turn; vector upgrade happens without competing for the
  // initial CJK text/layout pass. A deadline handles malformed text layers.
  const onOpeningTextRendered = useCallback(() => setOpeningTextReady(true), [])
  useEffect(() => {
    if (!desktopVector || !pdfReady || openingTextReady || !openingPreviewSrc) return
    const timer = window.setTimeout(onOpeningTextRendered, openingPreview ? 1800 : 500)
    return () => window.clearTimeout(timer)
  }, [desktopVector, pdfReady, openingTextReady, openingPreviewSrc, openingPreview, onOpeningTextRendered])
  const onOpeningVectorRendered = useCallback(() => {
    if (openingReadyRef.current) return
    openingReadyRef.current = true
    setOpeningVectorReady(true)
  }, [])
  const [rasterFailed, setRasterFailed] = useState<Set<string>>(() => new Set())
  const markRasterFailed = useCallback((src: string) => {
    setRasterFailed((prev) => {
      if (prev.has(src)) return prev
      const next = new Set(prev)
      next.add(src)
      return next
    })
  }, [])
  // 预取译文邻页 PNG：滚到新页时直接命中缓存/解码，不再等后端首字节。
  // 只保留最近 8 页的引用，避免解码后的位图长期占内存。
  const prefetchPool = useRef<Map<string, HTMLImageElement>>(new Map())
  const prefetchPage = useCallback(
    (page: number) => {
      if (pdfSide !== 'zh' || desktopTranslated) return
      const src = pageUrls?.[page]
      if (!src) return
      const pool = prefetchPool.current
      if (pool.has(src)) return
      const image = new Image()
      image.decoding = 'async'
      image.src = src
      pool.set(src, image)
      while (pool.size > 8) {
        const oldest = pool.keys().next().value
        if (!oldest) break
        pool.delete(oldest)
      }
    },
    [pdfSide, pageUrls, desktopTranslated],
  )
  const prefetchAround = useCallback(
    (pages: Iterable<number>) => {
      if (pdfSide !== 'zh' || desktopTranslated) return
      for (const page of pages) {
        for (let n = page - 2; n <= page + 2; n += 1) {
          if (n >= 1 && n <= total) prefetchPage(n)
        }
      }
    },
    [pdfSide, prefetchPage, total, desktopTranslated],
  )
  useEffect(() => {
    prefetchAround([initialPage])
  }, [initialPage, prefetchAround])
  const [selection, setSelection] = useState<PdfSelection | null>(null)
  // 自定义选区高亮：原生 ::selection 按 span 逐块绘制，词间有缝、重叠处加深，
  // 这里改成按行合并的连续矩形，观感与标准 PDF 阅读器一致。
  const [selectionRects, setSelectionRects] = useState<PageSelectionRects[]>([])
  // 在文字外的空白处按下时手动建立的选区起点（浏览器原生不会在空白处启动选择）
  // 空白处起拖：记录起点坐标与所在页框，第一次横向拖动时按方向修正吸附栏
  const blankDrag = useRef<{
    node: Node
    offset: number
    originX: number
    originY: number
    frame: HTMLElement
    locked: boolean
  } | null>(null)
  const selectionRaf = useRef<number | null>(null)
  // 已固定的划词翻译卡片可多张并存：固定后脱离选区，滚动时随页面内容上移
  const [pinnedTranslations, setPinnedTranslations] = useState<PinnedTranslate[]>([])
  // 右键工具条：手（平移）/ 高亮 / 下划线 / 波浪线
  const [palette, setPalette] = useState<{ x: number; y: number } | null>(null)
  // 右键命中已有笔记：弹出「颜色选择 / 批注 / 删除 / 翻译 / 手型」专用菜单（不弹工具条）
  const [annotCtx, setAnnotCtx] = useState<{
    annotation: Annotation
    point: { x: number; y: number }
  } | null>(null)
  // 工具状态由顶栏统一持有：hand＝平移；其余非空值为标注/绘制工具；null＝普通文本选择
  const pan = tool === 'hand'
  const activeTool: PdfAnnotTool | null = tool && tool !== 'hand' ? (tool as PdfAnnotTool) : null
  // Share the same hardware/viewport gate as the tablet workspace.
  const tabletInput = useTabletWorkspace()
  const tabletReaderPrefs = useTabletReaderPrefs()
  const tabletMargin = tabletInput && tabletReaderPrefs.margin !== 'default' ? (tabletReaderPrefs.margin === 'narrow' ? 4 : 64) : null
  const tabletMarkMode = tabletInput && isPdfTextTool(activeTool)
  const drawingMode = isPdfDrawTool(activeTool) || tabletMarkMode
  // 空白处拖选与页框 mouseup 可能各提交一次，用短时间去重避免建两条一样的标注
  const lastMarkRef = useRef<{ key: string; at: number } | null>(null)
  const [editing, setEditing] = useState<{
    annotation: Annotation
    rect: DOMRect
    /** 单击已有标注的查看态：不自动聚焦输入 */
    peek?: boolean
  } | null>(null)
  // 标注被撤销或从别处删除后，编辑框要随之关闭，不能停在已不存在的标注上
  useEffect(() => {
    if (!editing) return
    if (!annotations.some((item) => item.id === editing.annotation.id)) setEditing(null)
  }, [annotations, editing])
  // 单击已有批注/荧光笔：弹出「翻译/复制/注释/样式/链接/删除」小组件
  const [annToolbar, setAnnToolbar] = useState<{
    annotation: Annotation
    rect: DOMRect
  } | null>(null)
  // 单击标注与双击（切批注栏）共用同一次点击序列，靠这个延时区分两者
  const peekTimer = useRef<number | null>(null)
  // 阅读区太窄时，右侧批注栏改到页面下方，避免把页面挤得过窄
  const [stackedNotes, setStackedNotes] = useState(false)
  const useTextLayer = Boolean(effectivePdfUrl) && !pdfFailed
  // 换了 PDF 源（版本/语言/兜底切换）时重置失败标记，避免一次失败永久回退到页图
  useEffect(() => {
    setPdfFailed(false)
    setVectorFailed(new Set())
    setRasterFailed(new Set())
    prefetchPool.current.clear()
  }, [pdfUrl])
  useEffect(() => {
    if (pdfSide === 'source') setApiPdfFallback(false)
  }, [pdfUrl, pdfSide])
  // ── 自动阅读重点落到原文 PDF ─────────────────────────────
  // 重排视图里重点画在段落文本上；原版 PDF 没有段落 DOM，只能按 quote_en
  // 在 pdf.js 文本层里做「忽略空白」的字符匹配，再换算成页内归一化矩形。
  const [autoRects, setAutoRects] = useState<Record<number, PageAutoHighlight[]>>({})
  // 悬停到原版 PDF 的自动重点时，就近浮出「研究目标 / 研究方法 / 主要结论」标签。
  // 直接改 DOM 文本与位置，避免 mousemove 每帧 setState 触发整页重渲染。
  const autoTipRef = useRef<HTMLDivElement | null>(null)
  const frameRefs = useRef(new Map<number, HTMLDivElement>())
  const highlightsRef = useRef(highlights)
  highlightsRef.current = highlights
  const openHighlightRef = useRef(onOpenHighlight)
  openHighlightRef.current = onOpenHighlight
  // 每页复用一个稳定的文本层渲染回调：react-pdf 会把它放进 memo 依赖，
  // 每次渲染新建函数会反复重绘文本层，甚至触发「渲染 → 回调 → 重渲染」的循环。
  const textLayerCallbacks = useRef(new Map<number, () => void>())

  const hideAutoHighlightTip = useCallback(() => {
    const el = autoTipRef.current
    if (el) el.style.display = 'none'
  }, [])

  /** 鼠标在页框上移动时，命中自动阅读重点就浮出类别标签；不拦截选择与点击。 */
  const handleFrameMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const el = autoTipRef.current
      if (!el) return
      const selection = window.getSelection()
      if (pan || drawingMode || (selection && !selection.isCollapsed)) {
        el.style.display = 'none'
        return
      }
      const frame = event.currentTarget
      const page = Number(frame.closest<HTMLElement>('.pdf-page')?.dataset.page ?? 0)
      const items = autoRects[page] ?? []
      if (!items.length) {
        el.style.display = 'none'
        return
      }
      const bounds = frame.getBoundingClientRect()
      if (!bounds.width || !bounds.height) {
        el.style.display = 'none'
        return
      }
      const x = (event.clientX - bounds.left) / bounds.width
      const y = (event.clientY - bounds.top) / bounds.height
      const target = items.find((item) =>
        item.rects.some(
          (rect) =>
            x >= rect.x - 0.002 &&
            x <= rect.x + rect.w + 0.002 &&
            y >= rect.y - 0.002 &&
            y <= rect.y + rect.h + 0.002,
        ),
      )
      if (!target) {
        el.style.display = 'none'
        return
      }
      const zoom = uiZoom()
      const left = Math.min(
        Math.max(event.clientX / zoom, 46),
        Math.max(46, window.innerWidth / zoom - 46),
      )
      el.textContent = HIGHLIGHT_LABELS[target.highlight.category]
      el.style.left = `${left}px`
      el.style.top = `${(event.clientY - 12) / zoom}px`
      el.style.display = 'block'
    },
    [pan, activeTool, autoRects],
  )

  const measurePageHighlights = useCallback((page: number) => {
    const frame = frameRefs.current.get(page)
    const list = (highlightsRef.current ?? []).filter(
      (item) => item.page === page && item.quote_en,
    )
    if (!frame || !list.length) {
      setAutoRects((prev) => {
        if (!prev[page]) return prev
        const next = { ...prev }
        delete next[page]
        return next
      })
      return
    }
    const layer = frame.querySelector<HTMLElement>('.textLayer')
    if (!layer) {
      setAutoRects((prev) => {
        if (!prev[page]) return prev
        const next = { ...prev }
        delete next[page]
        return next
      })
      return
    }
    // 遍历文本层全部文本节点（不只 span 的首个子节点），跳过空白，便于做「忽略空白」匹配
    const chars: { node: Text; offset: number; ch: string }[] = []
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node) {
      const text = node as Text
      const content = text.textContent ?? ''
      for (let i = 0; i < content.length; i += 1) {
        const ch = content[i]
        if (/\s/.test(ch)) continue
        chars.push({ node: text, offset: i, ch })
      }
      node = walker.nextNode()
    }
    if (!chars.length) return
    const hay = chars.map((item) => item.ch).join('')
    const frameRect = frame.getBoundingClientRect()
    const rectsOfSegment = (start: number, end: number): PdfRect[] => {
      const startChar = chars[start]
      const endChar = chars[end]
      if (!startChar || !endChar) return []
      try {
        const range = document.createRange()
        range.setStart(startChar.node, startChar.offset)
        range.setEnd(endChar.node, endChar.offset + 1)
        return Array.from(range.getClientRects())
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => normalizeRect(rect, frameRect))
      } catch {
        // 文本层正好在重建时 Range 可能失效，下一次渲染回调会重新计算
        return []
      }
    }
    const next: PageAutoHighlight[] = []
    for (const item of list) {
      const segments = matchQuoteSegments(hay, item.quote_en)
      if (!segments.length) continue
      const rects: PdfRect[] = []
      // 逐段取矩形：每段只覆盖本段连续字符，不会因首尾之间夹了跨栏/页眉而横跨整页
      for (const [start, end] of segments) rects.push(...rectsOfSegment(start, end))
      if (!rects.length) continue
      // 同一行内允许把词间空隙抹平连成一条，跨栏大间隙仍保持分开
      next.push({ highlight: item, rects: mergeLineRects(rects, 1.0) })
    }
    setAutoRects((prev) =>
      sameAutoRects(prev[page], next) ? prev : { ...prev, [page]: next },
    )
  }, [])

  const getTextLayerCallback = useCallback(
    (page: number) => {
      let callback = textLayerCallbacks.current.get(page)
      if (!callback) {
        callback = () => {
          measurePageHighlights(page)
        }
        textLayerCallbacks.current.set(page, callback)
      }
      return callback
    },
    [measurePageHighlights, pdfSide],
  )

  // 文本层渲染完成时已按页定位。只有重点数据变了才重测已渲染的页。
  useEffect(() => {
    if (!useTextLayer || pdfSide !== 'source') return
    const id = window.requestAnimationFrame(() => {
      for (const page of frameRefs.current.keys()) {
        if (frameRefs.current.get(page)?.querySelector('.textLayer')) {
          measurePageHighlights(page)
        }
      }
    })
    return () => window.cancelAnimationFrame(id)
  }, [useTextLayer, pdfSide, highlights, measurePageHighlights])

  // Esc：收起右键菜单并退出标注模式，回到普通划词
  useEffect(() => {
    if (!active) { setPalette(null); setSelection(null); return }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setPalette(null)
      if (pdfSide === 'zh') setSelection(null)
      if (!activeTool && !pan) return
      onToolChange?.(null)
      window.getSelection()?.removeAllRanges()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [active, activeTool, pan, onToolChange, pdfSide])

  useEffect(() => {
    if (pdfSide === 'zh') setSelection(null)
  }, [pdfUrl, pan, pdfSide, useTextLayer])

  // 适配宽度 = min(基准宽度, 本栏可用宽度)；放大时在此基础上乘倍率，允许超出容器横向滚动。
  // 下限必须低于双栏分栏后的实际可用宽度：若这里强制 320 而容器只有 260，
  // .pdf-page 会被 max-width 压到 260，但 canvas/文本层仍按 320 渲染，
  // 页面右侧会被裁掉，文本层与页框宽度也不再一致（选择框与文字对不上）。
  const marginWidthCap = tabletMargin === 64 ? Math.max(160,width - 96) : width
  const fitWidth = Math.max(160, Math.min(marginWidthCap, available ||
    (desktopTranslated && fitComparison ? Math.max(160, window.innerWidth / 2 - 16) :
      mobileResolution ? Math.max(160, window.innerWidth - 16) : width)))
  // 显示宽度：随容器/缩放实时变化，只用于外层盒子与 CSS 缩放，不触发布局重绘
  const pageWidth = zoom > 1 ? Math.max(320, Math.round(fitWidth * zoom)) : fitWidth
  // 渲染宽度：真正用于 pdf.js 画布的像素宽度。主流阅读器的做法是「渲染尺度」与「显示尺度」解耦：
  // 容器连续变化（拖动面板、展开侧栏、窗口缩放）期间保持旧尺度，只用 CSS 缩放显示，
  // 尺寸稳定后再按新宽度重绘一次，避免每帧重新栅格化整页 canvas。
  // 对照栏的纸张显示尺寸跟随侧栏变化，画布按窗口可提供的半屏宽度栅格化。
  // 展开或收起任一侧栏只改变 CSS 缩放，复用画布和文字层。
  const [renderWidth, setRenderWidth] = useState(
    () => fitComparison && !mobileResolution && !desktopTranslated ? comparisonRasterWidth(width, zoom) : pageWidth,
  )
  const [settledZoom, setSettledZoom] = useState(zoom)
  useEffect(() => {
    let timer = 0
    const schedule = () => {
      window.clearTimeout(timer)
      const next = fitComparison && !mobileResolution && !desktopTranslated ? comparisonRasterWidth(width, zoom) : pageWidth
      timer = window.setTimeout(() => { setRenderWidth(next); setSettledZoom(zoom) }, mobileResolution ? 180 : 200)
    }
    schedule()
    if (fitComparison) window.addEventListener('resize', schedule)
    return () => {
      window.clearTimeout(timer)
      if (fitComparison) window.removeEventListener('resize', schedule)
    }
  }, [fitComparison, pageWidth, width, zoom, mobileResolution, desktopTranslated])
  const tabletZoomBudget = mobileResolution && settledZoom > 1.08 && window.innerWidth >= 760 && renderWidth >= 720
  const pageScale = renderWidth > 0 ? pageWidth / renderWidth : 1
  const displayedWidth = fitComparison ? undefined : `${pageWidth}px`
  const setComparisonCanvas = useCallback((canvas: HTMLDivElement | null) => {
    if (canvas) canvas.style.transform = `scale(${displayScaleRef.current})`
  }, [])
  const pagesClass = `pdf-pages${zoom > 1 ? ' is-zoomed' : ''}${tabletMargin !== null ? ' tablet-pages-margin-' + (tabletMargin===4?'narrow':'wide') : ''}`

  // 手型工具：拖拽起点只在 ref 里（不触发重渲染），panning 仅用于切光标
  const panDrag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [panning, setPanning] = useState(false)
  // 滚轮回调每次渲染都是新函数：用 ref 托管，避免反复解绑 non-passive 监听
  const zoomWheel = useRef(onZoomWheel)
  useEffect(() => {
    zoomWheel.current = onZoomWheel
  }, [onZoomWheel])

  // Ctrl/⌘ + 滚轮缩放：必须 non-passive 才能 preventDefault 掉浏览器自己的页面缩放
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      const handler = zoomWheel.current
      if (!handler || !(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      handler(event.deltaY > 0 ? -1 : 1)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Mobile pinch zoom changes the PDF pane, not the surrounding application.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !isMobileShell() || !active || drawingMode) return
    let distance = 0
    const span = (touches: TouchList) => Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY)
    const start = (e:TouchEvent) => {
      if(e.touches.length === 2){distance=span(e.touches);window.getSelection()?.removeAllRanges();if(e.cancelable)e.preventDefault()}
    }
    const move = (e:TouchEvent) => {
      if(e.touches.length !== 2 || !distance) return
      if(e.cancelable)e.preventDefault()
      const next=span(e.touches), ratio=next/distance
      if(ratio>1.08 || ratio<.92){zoomWheel.current?.(ratio>1?1:-1);distance=next}
    }
    const end = () => {distance=0}
    el.addEventListener('touchstart',start,{passive:false});el.addEventListener('touchmove',move,{passive:false})
    el.addEventListener('touchend',end);el.addEventListener('touchcancel',end)
    return ()=>{el.removeEventListener('touchstart',start);el.removeEventListener('touchmove',move);el.removeEventListener('touchend',end);el.removeEventListener('touchcancel',end)}
  }, [active,activeTool,drawingMode])

  // 手型工具：pointer capture 保证指针移出容器后仍然跟手，拖到哪儿滚到哪儿
  const onPanPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pan || event.button !== 0 || (isMobileShell() && event.pointerType === 'touch')) return
    const el = scrollRef.current
    if (!el) return
    // 点在竖向滚动条上仍然交给浏览器拖滚动条
    const bounds = el.getBoundingClientRect()
    if (
      event.clientX - bounds.left > el.clientWidth ||
      event.clientY - bounds.top > el.clientHeight
    ) {
      return
    }
    event.preventDefault()
    window.getSelection()?.removeAllRanges()
    panDrag.current = {
      x: event.clientX,
      y: event.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setPanning(true)
  }

  const onPanPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDrag.current
    const el = scrollRef.current
    if (!drag || !el) return
    el.scrollLeft = drag.left - (event.clientX - drag.x)
    el.scrollTop = drag.top - (event.clientY - drag.y)
    if (fitComparison) el.dispatchEvent(new CustomEvent(PDF_PANE_PANNED, { bubbles: true }))
  }

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panDrag.current) return
    panDrag.current = null
    setPanning(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  /**
   * 按当前 window.getSelection() 重算自定义高亮。
   *
   * 只处理选区起点/终点所在的页（含跨页），把每页矩形按行合并成一段连续矩形；
   * 归一化坐标相对页框，因此滚动、缩放后无需重算，高亮本身会跟着页面走。
   */
  const syncSelectionRects = useCallback(() => {
    const root = scrollRef.current
    if (!root) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionRects((prev) => (prev.length ? [] : prev))
      return
    }
    const range = sel.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) {
      setSelectionRects((prev) => (prev.length ? [] : prev))
      return
    }
    const pageElementOf = (node: Node | null) => {
      if (!node) return null
      const element =
        node.nodeType === Node.ELEMENT_NODE
          ? (node as Element)
          : (node as Node).parentElement
      return element?.closest<HTMLElement>('[data-page]') ?? null
    }
    const allPages = Array.from(root.querySelectorAll<HTMLElement>('[data-page]'))
    const startPage = pageElementOf(range.startContainer)
    const endPage = pageElementOf(range.endContainer)
    let scope = allPages
    if (startPage && endPage) {
      const startIndex = allPages.indexOf(startPage)
      const endIndex = allPages.indexOf(endPage)
      if (startIndex >= 0 && endIndex >= 0) {
        const from = Math.min(startIndex, endIndex)
        const to = Math.max(startIndex, endIndex)
        scope = allPages.slice(from, to + 1)
      }
    }
    const clientRects = Array.from(range.getClientRects()).filter(
      (rect) => rect.width > 1 && rect.height > 1,
    )
    if (!clientRects.length) {
      setSelectionRects((prev) => (prev.length ? [] : prev))
      return
    }
    const next: PageSelectionRects[] = []
    for (const pageNode of scope) {
      const frame = pageNode.querySelector<HTMLElement>('.pdf-page-frame')
      if (!frame) continue
      const bounds = frame.getBoundingClientRect()
      if (!bounds.width || !bounds.height) continue
      const rects: PdfRect[] = []
      for (const rect of clientRects) {
        if (
          rect.right <= bounds.left ||
          rect.left >= bounds.right ||
          rect.bottom <= bounds.top ||
          rect.top >= bounds.bottom
        ) {
          continue
        }
        rects.push(normalizeRect(rect, bounds))
      }
      if (!rects.length) continue
      // 0.9 倍行高的横向空隙视为同一段（单词/字距）；栏缝通常 ≥ 1 倍行高，保持分开
      next.push({ page: Number(pageNode.dataset.page), rects: mergeLineRects(rects, 0.9) })
    }
    setSelectionRects((prev) => (sameSelectionRects(prev, next) ? prev : next))
  }, [])

  // selectionchange 在拖动时可能一帧触发多次，用 rAF 收敛成每帧一次
  const queueSelectionSync = useCallback(() => {
    if (selectionRaf.current !== null) return
    selectionRaf.current = window.requestAnimationFrame(() => {
      selectionRaf.current = null
      syncSelectionRects()
    })
  }, [syncSelectionRects])

  useEffect(() => {
    if (!active) return
    document.addEventListener('selectionchange', queueSelectionSync)
    return () => document.removeEventListener('selectionchange', queueSelectionSync)
  }, [active, queueSelectionSync])

  // 切到页图模式（无文本层）时清掉自定义高亮
  useEffect(() => {
    if (!useTextLayer) setSelectionRects((prev) => (prev.length ? [] : prev))
  }, [useTextLayer])

  /**
   * 三击：把原生选区扩到整行。
   *
   * 译文文本层合并后「一行（一栏内）」正好是一个 span，直接选中它的内容即可，
   * 不需要像以前那样自己按几何模型找行的首尾——也就不会把相邻栏的行一起选进来。
   */
  const selectLineAt = (frame: HTMLElement, x: number, y: number) => {
    const caret = caretAtPoint(frame, x, y)
    const span = caret?.node.parentElement
    if (!span || !span.closest('.textLayer')) return
    const range = document.createRange()
    range.selectNodeContents(span)
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(range)
    queueSelectionSync()
  }

  /**
   * 在文字之间的空白处按下：把起点吸附到最近的字符，并手动建立选区。
   *
   * 浏览器原生只在按下点落在文字上时才启动选择，所以从段旁/页边距按下会完全没反应。
   * 这里按标准 PDF 阅读器的行为，空白处按下也立即建立折叠选区，拖动时再扩展。
   * 按在文字本身时直接返回，保留浏览器原生的双击选词、三击选段等行为。
   */
  const beginBlankSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pan || event.button !== 0) return
    if (event.pointerType === 'touch' || event.pointerType === 'pen') return
    const target = event.target as HTMLElement | null
    if (!target) return
    if (target.closest('.textLayer span, .textLayer br')) return
    const frame = target.closest<HTMLElement>('.pdf-page-frame')
    if (!frame) return
    const caret = caretAtPoint(frame, event.clientX, event.clientY)
    if (!caret) return
    const sel = window.getSelection()
    if (!sel) return
    sel.setBaseAndExtent(caret.node, caret.offset, caret.node, caret.offset)
    blankDrag.current = {
      node: caret.node,
      offset: caret.offset,
      originX: event.clientX,
      originY: event.clientY,
      frame,
      locked: false,
    }
    event.preventDefault()
    queueSelectionSync()
  }

  const continueBlankSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = blankDrag.current
    if (!drag) return
    // 双栏论文从栏缝起拖时，按下点两侧都有文字：第一次横向拖动按方向锁定起点所在栏，
    // 向右拖只吸右栏、向左拖只吸左栏，避免把相邻栏的行尾一起选进来。
    if (!drag.locked && Math.abs(event.clientX - drag.originX) >= 4) {
      const direction: -1 | 1 = event.clientX > drag.originX ? 1 : -1
      const base = caretAtPoint(
        drag.frame,
        drag.originX,
        drag.originY,
        direction,
      )
      if (base) {
        drag.node = base.node
        drag.offset = base.offset
      }
      drag.locked = true
    }
    const element = document.elementFromPoint(
      event.clientX,
      event.clientY,
    ) as HTMLElement | null
    const frame = element?.closest<HTMLElement>('.pdf-page-frame') ?? null
    if (!frame) return
    const caret = caretAtPoint(frame, event.clientX, event.clientY)
    if (!caret) return
    const sel = window.getSelection()
    if (!sel) return
    sel.setBaseAndExtent(drag.node, drag.offset, caret.node, caret.offset)
    queueSelectionSync()
  }

  const endBlankSelection = (
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ) => {
    if (!blankDrag.current) return
    blankDrag.current = null
    queueSelectionSync()
    if (!commit) return
    // pointerdown 上的 preventDefault 会屏蔽兼容的 mouseup，空白处拖选自己收尾，
    // 否则「从文字旁拖动」虽然选中了文字，但划词工具条永远不出现。
    const element = document.elementFromPoint(
      event.clientX,
      event.clientY,
    ) as HTMLElement | null
    const frame = element?.closest<HTMLElement>('.pdf-page-frame') ?? null
    if (frame) window.setTimeout(() => commitSelection(frame), 0)
  }

  const scrollToPage = useCallback((page: number) => {
    scrollRef.current
      ?.querySelector<HTMLElement>(`[data-page="${page}"]`)
      ?.scrollIntoView({ block: 'start' })
  }, [])

  useEffect(() => {
    return () => {
      if (peekTimer.current) window.clearTimeout(peekTimer.current)
      if (selectionRaf.current !== null) {
        window.cancelAnimationFrame(selectionRaf.current)
        selectionRaf.current = null
      }
    }
  }, [])

  // 图片还没加载完时容器高度是 0，先滚一次，再在目标页 onLoad 时补一次
  useEffect(() => {
    jumped.current = false
    const timer = window.setTimeout(() => {
      if (jumped.current) return
      jumped.current = true
      scrollToPage(initialPage)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [initialPage, paperId, scrollToPage])

  // 左侧面板点目录 / 重点 / 图表：滚到对应页
  useEffect(() => {
    if (!jump) return
    scrollToPage(jump.page)
    setVisible((prev) => {
      const next = new Set(prev)
      next.add(jump.page)
      return next
    })
  }, [jump, scrollToPage])

  // 备注 → 原文：点备注里的某条标注时，滚到它所在页并让对应矩形闪一下。
  // 左右两栏都收到同一个 focusAnnotation，只有真正含有该标注的一侧会响应。
  useEffect(() => {
    if (!focusAnnotation) return
    const found = (annotations ?? []).find(
      (item) =>
        item.id === focusAnnotation.id &&
        item.rects?.length &&
        annotationOnSide(item, pdfSide),
    )
    if (!found || !found.page) return
    const page = found.page
    setVisible((prev) => {
      if (prev.has(page)) return prev
      const next = new Set(prev)
      next.add(page)
      return next
    })
    const timer = window.setTimeout(() => {
      const frame = fitComparison ? frameRefs.current.get(page) : undefined
      const pane = scrollRef.current
      if (frame && pane) {
        const bounds = frame.getBoundingClientRect()
        const viewport = pane.getBoundingClientRect()
        // 从当前页点批注只是展开侧栏，选区已经在视口里时无需再跳到页首。
        const inView = found.rects?.some((rect) =>
          bounds.top + (rect.y + rect.h) * bounds.height > viewport.top &&
          bounds.top + rect.y * bounds.height < viewport.bottom,
        )
        if (inView) return
      }
      scrollToPage(page)
    }, 30)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusAnnotation, fitComparison, pdfSide, scrollToPage])

  // 当前页判定改用 IntersectionObserver：滚动时不再逐页 getBoundingClientRect
  // （那是强制同步布局，双栏两份叠加会拖垮主线程）。rootMargin 只保留视口中线附近一条带，
  // 命中的最小页即当前页；观察器由浏览器调度，不占用 scroll 回调。
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const targets = el.querySelectorAll<HTMLElement>('[data-page]')
    if (!targets.length) return
    const observer = new IntersectionObserver(
      (entries) => {
        let current = 0
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const page = Number((entry.target as HTMLElement).dataset.page)
          if (page && (!current || page < current)) current = page
        }
        if (current) onPageChange(current)
      },
      { root: el, rootMargin: '-45% 0px -50% 0px', threshold: 0 },
    )
    targets.forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [onPageChange, total, pdfReady])

  // 测量可用宽度：页宽不能超过阅读区，否则文本层会被裁掉。
  // 审阅模式下还要给右侧批注栏留出固定宽度（阅读区太窄时卡片改到页面下方）。
  useEffect(() => {
    if (fitComparison) return
    const el = scrollRef.current
    if (!el) return
    const measure = () => {
      const stacked = el.clientWidth < REVIEW_WIDTH + 536
      setStackedNotes(stacked)
      const notesWidth = reviewMode && !stacked ? REVIEW_WIDTH + REVIEW_GAP : 0
      // 下限必须低于双栏分栏后的实际宽度：若这里兜底到 320 而容器只有 260，
      // .pdf-page 会被 max-width 压窄、canvas/文本层却仍按 320 渲染，右侧会被裁掉。
      setAvailable(Math.max(160, el.clientWidth - (tabletMargin === null ? (compact ? 16 : 56) : 2*tabletMargin) - notesWidth))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [reviewMode, compact, fitComparison, tabletMargin])

  // 直接调整页列表宽度和已挂载画布的缩放，避免 React 重排和文字层继承样式重算。
  // 先记住视口顶部所在的页和页内位置，再恢复滚动，避免页高变化把读者带到其他页。
  useLayoutEffect(() => {
    const el = scrollRef.current
    const list = pagesRef.current
    if (!fitComparison || !el || !list) return
    let availableWidth = el.clientWidth
    const widthFor = (clientWidth: number) => {
      const fitWidth = Math.max(160, Math.min(marginWidthCap, clientWidth - (tabletMargin === null ? 16 : 2*tabletMargin)))
      return zoom > 1 ? Math.max(320, Math.round(fitWidth * zoom)) : fitWidth
    }
    let measureTimer = 0
    const applyWidth = (displayWidth: number, resized = false) => {
      if (mobileResolution) setAvailable(Math.max(160, availableWidth - (tabletMargin === null ? 16 : 2*tabletMargin)))
      if (desktopTranslated) {
        window.clearTimeout(measureTimer)
        const next = Math.max(160, availableWidth - 16)
        if (resized) measureTimer = window.setTimeout(() => setAvailable(next), 80)
        else setAvailable(next)
      }
      list.style.width = `${displayWidth}px`
      displayScaleRef.current = displayWidth / renderWidth
      list.querySelectorAll<HTMLDivElement>('.pdf-page-canvas').forEach(setComparisonCanvas)
    }
    applyWidth(widthFor(availableWidth))
    const observer = new ResizeObserver(() => {
      const nextWidth = el.clientWidth
      if (nextWidth === availableWidth) return
      const displayWidth = widthFor(nextWidth)
      const resized = displayWidth !== widthFor(availableWidth)
      availableWidth = nextWidth
      if (!resized) return
      const top = el.getBoundingClientRect().top
      const pages = list.querySelectorAll<HTMLElement>('.pdf-page-frame, .tablet-supplement-canvas')
      let first = 0
      let end = pages.length
      while (first < end) {
        const middle = (first + end) >>> 1
        if (pages[middle].getBoundingClientRect().bottom <= top) first = middle + 1
        else end = middle
      }
      const anchor = pages[first]
      const rect = anchor?.getBoundingClientRect()
      const delta = rect ? top - rect.top : 0
      const offset = rect && rect.height > 0 ? Math.max(0, delta) / rect.height : 0
      applyWidth(displayWidth, true)
      if (anchor && el.scrollTop !== 0) {
        const next = anchor.getBoundingClientRect()
        el.scrollTop += (next.top + next.height * offset + Math.min(0, delta) - top) / uiZoom()
      }
      el.dispatchEvent(new CustomEvent(PDF_VIEWPORT_RESIZED, { bubbles: true, detail: list }))
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.clearTimeout(measureTimer)
      list.style.removeProperty('width')
    }
  }, [fitComparison, width, zoom, renderWidth, tabletMargin, marginWidthCap, useTextLayer, pdfReady, setComparisonCanvas, mobileResolution, desktopTranslated])

  // 只渲染视口附近的页：整本几百页也不会一次性建 DOM。
  // 双栏对照下滚动中冻结可见页更新：否则左右两栏的观察器在滚动时不断切换页，
  // pdf.js 会同时栅格化新页（CJK 译文一页 20–50ms），产生长任务导致掉帧；
  // 停滚后再一次性补齐（与 pdf.js 官方 viewer 的滚动渲染队列同一思路）。
  useEffect(() => {
    if (desktopTranslated || (!useTextLayer && !mobileResolution)) return
    const root = scrollRef.current
    if (!root) return
    const targets = root.querySelectorAll<HTMLElement>('[data-page]')
    if (targets.length === 0) return
    let scrolling = false
    let scrollTimer = 0
    let pending: Set<number> | null = null
    const samePages = (prev: Set<number>, next: Set<number>) =>
      prev.size === next.size && [...next].every((page) => prev.has(page))
    const setRaster = (next: Set<number>) =>
      setRasterPages((prev) => (samePages(prev, next) ? prev : next))
    const applyPending = () => {
      const next = pending
      pending = null
      if (!next) return
      setVisible((prev) => (samePages(prev, next) ? prev : next))
    }
    const onScroll = () => {
      scrolling = true
      if (scrollTimer) window.clearTimeout(scrollTimer)
      scrollTimer = window.setTimeout(() => {
        scrolling = false
        applyPending()
      }, 120)
    }
    // 单页阅读保持原来的即时渲染；只有对照模式才冻结，避免滚动中看见空白。
    if (fitComparison) root.addEventListener('scroll', onScroll, { passive: true })
    const inViewport = new Set<number>()
    const observer = new IntersectionObserver(
      (entries) => {
        if (fitComparison) {
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.page)
            if (entry.isIntersecting) inViewport.add(page)
            else inViewport.delete(page)
          }
          if (!inViewport.size) return
          // 页图预载：上一页 + 视口内 + 下方两页；文本层只给真正在视口里的页，
          // 避免多建几页逐字符文本层把主线程堵住（每页 30–50ms）。
          const first = Math.min(...inViewport)
          const last = Math.min(total, Math.max(first + 2, ...inViewport))
          const rasterNext = new Set<number>()
          for (let page = Math.max(1, first - 1); page <= last; page += 1) rasterNext.add(page)
          const textNext = new Set<number>(inViewport)
          // 译文页图可以在滚动中立即出现（PNG 解码便宜），文本层仍冻结到停滚后再建，
          // 同时提前取邻页 PNG。
          setRaster(rasterNext)
          prefetchAround(rasterNext)
          // 滚动中只记下文本层目标集合，不挂载/卸载 Page；停滚 120ms 后再应用。
          if (scrolling) {
            pending = textNext
            return
          }
          pending = null
          setVisible((prev) => (samePages(prev, textNext) ? prev : textNext))
          return
        }
        let changed = false
        const next = new Set(visibleRef.current)
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page)
          if (!page) continue
          if (entry.isIntersecting) {
            if (!next.has(page)) {
              next.add(page)
              changed = true
            }
          } else if (next.delete(page)) {
            changed = true
          }
        }
        if (!changed) return
        setVisible(next)
        setRasterPages(next)
      },
      { root, rootMargin: fitComparison ? '0px' : pdfSide === 'zh' ? '320px 0px' : '900px 0px' },
    )
    targets.forEach((node) => observer.observe(node))
    return () => {
      observer.disconnect()
      if (fitComparison) root.removeEventListener('scroll', onScroll)
      if (scrollTimer) window.clearTimeout(scrollTimer)
    }
  }, [useTextLayer, total, pdfReady, pdfSide, fitComparison, prefetchAround, mobileResolution, desktopTranslated])

  // Desktop translated preview prioritizes pages actually intersecting the
  // pane. After scroll settles, pre-render one adjacent page in the direction
  // of travel. Do not queue a page raster network request or retain a document
  // worth of high-DPI canvases. Mobile/desktop source policy is unchanged.
  useEffect(() => {
    if (!desktopTranslated || !active) return
    const root = scrollRef.current
    if (!root) return
    const targets = root.querySelectorAll<HTMLElement>('[data-page]')
    if (!targets.length) return
    let timer = 0
    let lastTop = root.scrollTop
    let direction = 1
    const inView = new Set<number>()
    const equal = (a: Set<number>, b: Set<number>) =>
      a.size === b.size && [...a].every(n => b.has(n))
    const publish = (near: boolean) => {
      if (!inView.size) return
      const next = new Set(inView)
      if (near && (!desktopVector || openingReadyRef.current || !inView.has(openingPage.current))) {
        const n = direction > 0 ? Math.max(...next) + 1 : Math.min(...next) - 1
        if (n >= 1 && n <= total) next.add(n)
      }
      setVisible(prev => equal(prev, next) ? prev : next)
      setRasterPages(prev => equal(prev, next) ? prev : next)
    }
    const settle = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => publish(true), 180)
    }
    const onScroll = () => {
      if (Math.abs(root.scrollTop - lastTop) > 1) {
        direction = root.scrollTop > lastTop ? 1 : -1
        lastTop = root.scrollTop
      }
      settle()
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const n = Number((entry.target as HTMLElement).dataset.page)
        if (entry.isIntersecting) inView.add(n)
        else inView.delete(n)
      }
      publish(false)
      settle()
    }, {root, rootMargin: '0px', threshold: 0})
    root.addEventListener('scroll', onScroll, {passive: true})
    targets.forEach(node => observer.observe(node))
    return () => {
      observer.disconnect()
      root.removeEventListener('scroll', onScroll)
      window.clearTimeout(timer)
    }
  }, [desktopTranslated, active, total, pdfReady, useTextLayer, desktopVector, openingVectorReady])

  /**
   * 读取当前 window.getSelection()：选中文字 + 页码 + 每行归一化矩形。
   *
   * 阅读顺序与选区本身都交给浏览器（与 pdf.js 官方阅读器、Zotero 一致），这里只做
   * 两件事：把 Range 按页裁开（跨页时一页一条引文），以及把 client rects 归一化。
   */
  const readSelection = (frame: HTMLElement): PdfSelection | null => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    const scroller = scrollRef.current
    if (!scroller || !scroller.contains(range.commonAncestorContainer)) return null
    const pages: SelectedPdfPage[] = []
    for (const pageNode of scroller.querySelectorAll<HTMLElement>('[data-page]')) {
      const number = Number(pageNode.dataset.page || 0)
      const pageFrame = pageNode.querySelector<HTMLElement>('.pdf-page-frame')
      if (!number || !pageFrame) continue
      const part = clipRangeToFrame(range, pageFrame)
      if (!part) continue
      const quote = part.toString().replace(/\s+/g, ' ').trim()
      if (!quote) continue
      const bounds = pageFrame.getBoundingClientRect()
      // 有限阈值：栏内单词间距并成一条，但左右栏之间的大间隙不连，
      // 跨栏选中时荧光笔/下划线不会变成一条横贯两栏的长条。
      const rects = mergeLineRects(
        [...part.getClientRects()]
          .filter((rect) => rect.width > 1 && rect.height > 1)
          .map((rect) => normalizeRect(rect, bounds))
          .filter((rect) => rect.w > 0 && rect.h > 0),
        0.9,
      )
      if (rects.length) pages.push({ page: number, quote, rects })
    }
    if (!pages.length) return null
    const anchor = Number(frame.closest<HTMLElement>('[data-page]')?.dataset.page || 0)
    const host = pages.find((part) => part.page === anchor) ?? pages[0]
    return {
      page: host.page,
      quote: pages.map((part) => part.quote).join('\n\n'),
      rects: host.rects,
      pages,
      rect: range.getBoundingClientRect(),
    }
  }

  const createAnnotation = async (
    current: PdfSelection,
    color: AnnotationColor,
    kind: AnnotationKind,
    lineStyle: AnnotationLineStyle | null,
    openEditor: boolean,
  ) => {
    if (!annotationActions) return
    setSelection(null)
    window.getSelection()?.removeAllRanges()
    try {
      for (const part of current.pages ?? [current]) {
        const row = await annotationActions.create({
          block_id: '',
          source: 'en',
          start: 0,
          end: 0,
          quote: part.quote,
          color,
          kind,
          line_style: lineStyle,
          page: part.page,
          rects: part.rects,
          pdf_side: pdfSide,
        })
        if (row && openEditor && part.page === current.page) {
          setEditing({ annotation: row, rect: current.rect })
        }
      }
    } catch (err) {
      console.warn('PDF 标注失败：', err)
    }
  }

  /** 选区落地：右键标注模式下直接完成，普通模式才弹划词工具条 */
  const commitSelection = (frame: HTMLElement) => {
    const next = readSelection(frame)
    if (next) commitPdfSelection(next)
  }

  function commitPdfSelection(next: PdfSelection) {
    if (isPdfTextTool(activeTool) && !(isMobileShell() && navigator.maxTouchPoints > 0)) {
      const key = `${next.page}:${next.quote}:${(next.pages?.flatMap((part) => part.rects) ?? next.rects)
        .map((rect) => `${rect.x.toFixed(3)},${rect.y.toFixed(3)},${rect.w.toFixed(3)},${rect.h.toFixed(3)}`)
        .join(';')}`
      const last = lastMarkRef.current
      if (last && last.key === key && Date.now() - last.at < 600) return
      lastMarkRef.current = { key, at: Date.now() }
      const kind: AnnotationKind = activeTool === 'highlight' ? 'highlight' : 'comment'
      const lineStyle: AnnotationLineStyle | null =
        activeTool === 'highlight' ? null : activeTool
      void createAnnotation(next, penPrefs(activeTool).color, kind, lineStyle, false)
      return
    }
    setSelection(next)
  }

  /** 右键工具条选工具：交给顶栏统一状态；再点当前工具则退出到普通选择 */
  const pickTool = (next: PdfTool) => {
    setPalette(null)
    setSelection(null)
    onToolChange?.((tool ?? null) === next ? null : next)
    setEditing(null)
    window.getSelection()?.removeAllRanges()
  }

  const onFrameMouseUp = (event: ReactMouseEvent<HTMLDivElement>) => {
    // 手型工具下是拖拽平移，不弹划词工具条
    if (pan) return
    // 自由绘制工具自己处理落笔，不做文本选择
    if (drawingMode) return
    // 三击由 click 里的整行选区自己提交，这里不重复触发
    if (event.detail >= 3) return
    // 双击选词同样要弹工具条；双击命中已有批注时由双击处理逻辑清掉选区
    const frame = event.currentTarget
    window.setTimeout(() => commitSelection(frame), 0)
  }

  const mobileSelectionRef = useRef(readSelection)
  mobileSelectionRef.current=readSelection
  useEffect(()=>{
    if(!active || !isMobileShell() || !useTextLayer || pan || drawingMode)return
    let timer=0
    const changed=()=>{
      window.clearTimeout(timer)
      timer=window.setTimeout(()=>{
        const sel=window.getSelection(),node=sel?.anchorNode
        const host=node?.nodeType===Node.ELEMENT_NODE?node as Element:node?.parentElement
        const frame=host?.closest<HTMLElement>('.pdf-page-frame')
        if(frame && scrollRef.current?.contains(frame)){
          const selected=mobileSelectionRef.current(frame)
          if(selected)setSelection(selected)
        }
      },360)
    }
    document.addEventListener('selectionchange',changed)
    return ()=>{window.clearTimeout(timer);document.removeEventListener('selectionchange',changed)}
  },[active,useTextLayer,pan,activeTool])

  /**
   * 按页面归一化坐标找鼠标下面的标注；rect 用于把编辑框锚在点击的那一行旁边。
   */
  /** 在指定页框内按归一化坐标命中已有标注（单击/双击/右键共用）。 */
  const hitOnFrame = (frame: HTMLElement, clientX: number, clientY: number) => {
    const bounds = frame.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return null
    const page = Number(frame.closest<HTMLElement>('[data-page]')?.dataset.page || 0)
    if (!page) return null
    const x = (clientX - bounds.left) / bounds.width
    const y = (clientY - bounds.top) / bounds.height
    if (x < 0 || x > 1 || y < 0 || y > 1) return null
    const pad = 0.006
    const hits = annotations.filter(
      (item) =>
        !isDrawStrokeAnnotation(item) &&
        item.page === page &&
        annotationOnSide(item, pdfSide) &&
        (item.rects ?? []).some(
          (rect) =>
            x >= rect.x - pad &&
            x <= rect.x + rect.w + pad &&
            y >= rect.y - pad &&
            y <= rect.y + rect.h + pad,
        ),
    )
    if (!hits.length) return null
    // 后创建的标注画在上层，命中时优先返回它
    const hit = [...hits].sort((a, b) =>
      String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')),
    )[hits.length - 1]
    const rects = hit.rects ?? []
    const rect =
      rects.find(
        (item) =>
          x >= item.x - pad &&
          x <= item.x + item.w + pad &&
          y >= item.y - pad &&
          y <= item.y + item.h + pad,
      ) ?? rects[0]
    if (!rect) return null
    return {
      annotation: hit,
      rect: new DOMRect(
        bounds.left + rect.x * bounds.width,
        bounds.top + rect.y * bounds.height,
        Math.max(1, rect.w * bounds.width),
        Math.max(1, rect.h * bounds.height),
      ),
    }
  }

  const hitAnnotationAt = (event: ReactMouseEvent<HTMLDivElement>) =>
    hitOnFrame(event.currentTarget, event.clientX, event.clientY)

  /** 右键点在页面容器上（currentTarget 不是页框），用 elementFromPoint 找页框再命中。 */
  const hitAnnotationAtPoint = (clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null
    const frame = el?.closest<HTMLElement>('.pdf-page-frame')
    return frame ? hitOnFrame(frame, clientX, clientY) : null
  }

  /**
   * 单击已有的荧光笔/批注：弹出「翻译 / 复制 / 注释 / 样式 / 链接 / 删除」小组件。
   * 双击仍走原逻辑切到批注栏，所以这里延时后再弹，双击会被取消。
   */
  const onFrameClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (drawingMode) return
    if (event.detail > 1 && pdfSide === 'zh') {
      // 三击：把原生选区扩到整行。译文层合并后一行就是一个 span，左右栏各自独立。
      if (event.detail === 3) {
        selectLineAt(event.currentTarget, event.clientX, event.clientY)
        const frame = event.currentTarget
        window.setTimeout(() => commitSelection(frame), 0)
      }
      return
    }
    if (pan || activeTool || !annotationActions || event.button !== 0) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed && sel.toString().trim()) return
    const hit = hitAnnotationAt(event)
    if (!hit) {
      setAnnToolbar(null)
      return
    }
    if (peekTimer.current) window.clearTimeout(peekTimer.current)
    peekTimer.current = window.setTimeout(() => {
      peekTimer.current = null
      setSelection(null)
      // 对照模式：单击批注直接拉起右侧固定批注栏并定位，不再浮出小组件
      if ((tabletInput || clickOpensSidebar || reviewMode) && onOpenAnnotation) {
        onOpenAnnotation(hit.annotation)
        return
      }
      setEditing(null)
      setAnnToolbar({ annotation: hit.annotation, rect: hit.rect })
    }, 240)
  }

  /**
   * 双击页面上的荧光笔/批注：按坐标命中已有的标注矩形，交给左侧批注栏定位。
   *
   * 标注层本身是 `pointer-events: none`（否则会挡住文本选择），所以这里不改
   * 图层的事件，而是用归一化坐标反查——既能双击定位，也不影响正常划词。
   */
  const onFrameDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (pan || drawingMode) return
    if (peekTimer.current) {
      window.clearTimeout(peekTimer.current)
      peekTimer.current = null
    }
    // 双击语义是「去批注栏继续看」，不叠加行内小窗
    setEditing(null)
    setAnnToolbar(null)
    const hit = hitAnnotationAt(event)
    if (hit && onOpenAnnotation) {
      event.preventDefault()
      event.stopPropagation()
      window.getSelection()?.removeAllRanges()
      setSelection(null)
      onOpenAnnotation(hit.annotation)
      return
    }
    // 没命中用户标注时，再看是否点在自动阅读重点上：切到左侧「阅读重点」
    const frame = event.currentTarget
    const page = Number(frame.closest<HTMLElement>('.pdf-page')?.dataset.page ?? 0)
    const items = autoRects[page] ?? []
    if (!items.length || !openHighlightRef.current) return
    const bounds = frame.getBoundingClientRect()
    const x = (event.clientX - bounds.left) / Math.max(1, bounds.width)
    const y = (event.clientY - bounds.top) / Math.max(1, bounds.height)
    const target = items.find((item) =>
      item.rects.some(
        (rect) =>
          x >= rect.x &&
          x <= rect.x + rect.w &&
          y >= rect.y &&
          y <= rect.y + rect.h,
      ),
    )
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    window.getSelection()?.removeAllRanges()
    setSelection(null)
    openHighlightRef.current(target.highlight)
  }

  const applyAnnotation = async (
    color: AnnotationColor,
    kind: AnnotationKind,
    lineStyle: AnnotationLineStyle = 'underline',
  ) => {
    if (!selection) return
    const current = selection
    const line: AnnotationLineStyle | null =
      kind === 'comment' ? lineStyle : null
    await createAnnotation(current, color, kind, line, true)
  }

  // ── 自由绘制：采样与显示独立于 React，页面只在真正保存后更新 ──────────────
  const drawRef = useRef<DrawGesture | null>(null)
  const [inkSelection,setInkSelection]=useState<{page:number;ids:string[]}|null>(null)
  const [inkEditBox,setInkEditBox]=useState<PdfRect|null>(null)
  const [inkEditError,setInkEditError]=useState('')
  const editBusy=useRef(false)
  const editRaf=useRef<number|null>(null)
  const activeSelection=inkSelection?annotations.filter(a=>inkSelection.ids.includes(a.id)&&isDrawStrokeAnnotation(a)&&a.page===inkSelection.page&&annotationOnSide(a,pdfSide)&&a.strokes?.length):[]
  const selectionBounds=activeSelection.length?inkRect(activeSelection.flatMap(a=>a.strokes??[])):null
  useEffect(()=>{setInkSelection(null);setInkEditBox(null);setInkEditError('')},[active,activeTool,paperId,pdfSide])
  const clearLasso=(d:DrawGesture)=>{
    d.lasso?.layer?.remove()
    if(editRaf.current!==null){window.cancelAnimationFrame(editRaf.current);editRaf.current=null}
  }
  const selectionOverlay=(page:number)=> {
    const b=inkEditBox??selectionBounds
    if(activeTool!=='lasso'||!b||inkSelection?.page!==page)return null
    return <div className="pdf-ink-selection" data-ink-selection-count={activeSelection.length} style={{left:(b.x*100)+'%',top:(b.y*100)+'%',width:(b.w*100)+'%',height:(b.h*100)+'%'}} aria-label={activeSelection.length+' 条笔迹已选中'}>
      <i className="pdf-ink-selection-handle" title="拖动缩放"/>
    </div>
  }

  const lastPenSeen = useRef(0)
  // Draw mode suppresses native touch-action; track finger-only navigation
  // ourselves so every pen/marker/eraser remains selected during pan/pinch.
  const fingers=useRef(new Map<number,{x:number;y:number}>())
  const pinchDistance=useRef(0)
  const fingerPanRef=useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null)
  const distanceBetweenFingers=()=>{const a=[...fingers.current.values()];return a.length===2?Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y):0}
  const releaseFinger=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(!fingers.current.delete(event.pointerId))return false
    pinchDistance.current=distanceBetweenFingers()
    try{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)}catch{}
    return true
  }
  const cancelFingers=(view:HTMLDivElement)=>{const ids=[...fingers.current.keys()];fingers.current.clear();pinchDistance.current=0;for(const id of ids){try{if(view.hasPointerCapture(id))view.releasePointerCapture(id)}catch{}}}
  const beginFinger=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(drawRef.current || (lastPenSeen.current && performance.now()-lastPenSeen.current<250))return
    fingers.current.set(event.pointerId,{x:event.clientX,y:event.clientY})
    pinchDistance.current=distanceBetweenFingers()
    event.preventDefault();try{event.currentTarget.setPointerCapture(event.pointerId)}catch{}
  }
  const moveFinger=(event:ReactPointerEvent<HTMLDivElement>)=>{
    const prev=fingers.current.get(event.pointerId),view=scrollRef.current
    if(!prev||!view)return false
    event.preventDefault();fingers.current.set(event.pointerId,{x:event.clientX,y:event.clientY})
    if(fingers.current.size===1){view.scrollLeft+=prev.x-event.clientX;view.scrollTop+=prev.y-event.clientY;if(fitComparison)view.dispatchEvent(new CustomEvent(PDF_PANE_PANNED,{bubbles:true}))}
    else if(fingers.current.size===2){const next=distanceBetweenFingers(),base=pinchDistance.current,ratio=base?next/base:1;if(ratio>1.06||ratio<.94){zoomWheel.current?.(ratio>1?1:-1);pinchDistance.current=next}else if(!base)pinchDistance.current=next}
    return true
  }
  useEffect(()=>{const view=scrollRef.current;if(view)cancelFingers(view)},[drawingMode,active,activeTool])
  const [erasePreview, setErasePreview] = useState<Map<string, PdfStroke[]> | null>(null)
  const eraseRef = useRef<EraseSession | null>(null)
  const erasePaintRaf = useRef<number | null>(null)
  const eraserRingRef = useRef<HTMLDivElement | null>(null)
  const pendingInk = useRef(new Map<InkTrace, PendingInk>())
  const [failedInk, setFailedInk] = useState<Array<{ trace: InkTrace; retry: () => void }>>([])
  const laserInk = useRef(new Map<InkTrace, number>())
  const paintedIds = useRef(new Set<string>())

  const discardPending = (trace: InkTrace) => {
    const pending = pendingInk.current.get(trace)
    if (pending?.timeout !== null && pending?.timeout !== undefined) window.clearTimeout(pending.timeout)
    pendingInk.current.delete(trace)
    trace.dispose()
  }
  // React's stored stroke replaces the identical preview on the same paint:
  // no clear-then-wait-for-server gap and no double-opacity flash.
  useLayoutEffect(() => {
    paintedIds.current = new Set(annotations.map(item => item.id))
    for (const [trace, pending] of pendingInk.current) {
      if (pending.rowId && paintedIds.current.has(pending.rowId)) discardPending(trace)
    }
  }, [annotations])

  const releaseGesture = (gesture: DrawGesture) => {
    if(gesture.snapTimer!==undefined)window.clearTimeout(gesture.snapTimer)
    clearLasso(gesture)
    gesture.bounds.dispose()
    try {
      if (gesture.capture.hasPointerCapture(gesture.pointerId)) gesture.capture.releasePointerCapture(gesture.pointerId)
    } catch { /* pointer capture may already have been released */ }
  }
  const cancelErasePaint = () => {
    if (erasePaintRaf.current !== null) window.cancelAnimationFrame(erasePaintRaf.current)
    erasePaintRaf.current = null
  }
  useEffect(() => {
    const d = drawRef.current
    if (!d || (active && activeTool === d.tool)) return
    drawRef.current = null
    releaseGesture(d)
    d.trace?.dispose()
    cancelErasePaint()
    eraseRef.current = null
    setErasePreview(null)
    setInkEditBox(null)
  }, [active, activeTool])
  useEffect(() => () => {
    const d = drawRef.current
    drawRef.current = null
    if (d) { releaseGesture(d); d.trace?.dispose() }
    cancelErasePaint()
    for (const trace of pendingInk.current.keys()) discardPending(trace)
    for (const [trace, timer] of laserInk.current) {
      window.clearTimeout(timer)
      trace.dispose()
    }
    laserInk.current.clear()
  }, [])

  const isDrawTool = drawingMode

  const frameAtPoint = (clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null
    const frame = el?.closest<HTMLElement>('.pdf-page-frame') ?? null
    if (!frame || !scrollRef.current?.contains(frame)) return null
    const page = Number(frame.closest<HTMLElement>('[data-page]')?.dataset.page || 0)
    if (!page) return null
    const rect = frame.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 ? { frame, page, rect } : null
  }

  const scheduleErasePreview = () => {
    if (erasePaintRaf.current !== null) return
    erasePaintRaf.current = window.requestAnimationFrame(() => {
      erasePaintRaf.current = null
      if (eraseRef.current) setErasePreview(new Map(eraseRef.current.strokes))
    })
  }

  /**
   * 橡皮：把一处采样点当作圆形橡皮擦过去。
   *
   * 像素橡皮只去掉命中半径内的点，剩下的连续点各自成一条笔迹（相当于把一笔切断）；
   * 笔画橡皮只要碰到笔迹就整笔删除。
   */
  const eraseStrokesAt = (point: { x: number; y: number }, rect: DOMRect) => {
    const session = eraseRef.current
    if (!session) return
    const prefs = eraserPrefs()
    const radius = Math.max(2, prefs.size / 2)
    let changed = false
    for (const target of session.targets) {
      const strokes = session.strokes.get(target.id) ?? target.strokes ?? []
      if (!strokes.length) continue
      const kept: PdfStroke[] = []
      for (const stroke of strokes) {
        const pieces=eraseInkStroke(stroke,point,rect.width,rect.height,radius,prefs.mode)
        if(pieces.length!==1||pieces[0]!==stroke)changed=true
        kept.push(...pieces)
      }
      session.strokes.set(target.id, kept)
    }
    if (changed) scheduleErasePreview()
  }

  /** 橡皮移动采样：按半径插值补点，快速拖动也不会漏掉中间的笔迹 */
  const eraseAlong = (point: { x: number; y: number }, rect: DOMRect) => {
    const session = eraseRef.current
    if (!session) return
    const radius = Math.max(2, eraserPrefs().size / 2)
    const from = session.last
    const dist = Math.hypot((point.x - from.x) * rect.width, (point.y - from.y) * rect.height)
    const steps = Math.min(64, Math.max(1, Math.ceil(dist / Math.max(2, radius / 2))))
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps
      eraseStrokesAt(
        { x: from.x + (point.x - from.x) * t, y: from.y + (point.y - from.y) * t },
        rect,
      )
    }
    session.last = point
  }

  /** 松开鼠标：把擦过的标注按新笔迹重写（整条擦净则删除标注） */
  const commitErase = (session: EraseSession) => {
    if (!annotationActions) return
    for (const target of session.targets) {
      const strokes = session.strokes.get(target.id)
      if (!strokes || !target.page) continue
      if (sameStrokes(strokes, target.strokes ?? [])) continue
      const points = strokes.flatMap((stroke) => stroke.points)
      const rects = points.length ? [bboxOf(points.map(([x, y]) => ({ x, y })))] : []
      void (async () => {
        try {
          // A partial erase is one atomic edit on the existing annotation ID.
          // Never delete the whole annotation first: a failed create would lose ink.
          if (!strokes.length) await annotationActions.remove(target.id)
          else await annotationActions.update(target.id,{rects,strokes})
        } catch (err) {
          console.warn('橡皮擦除失败：', err)
        }
      })()
    }
  }

  /** 橡皮光标圆环：跟随鼠标，直径与当前橡皮大小一致 */
  const updateEraserRing = (clientX: number, clientY: number) => {
    const node = eraserRingRef.current
    if (!node) return
    const zoom = uiZoom()
    const size = eraserPrefs().size
    node.style.width = `${size / zoom}px`
    node.style.height = `${size / zoom}px`
    node.style.left = `${clientX / zoom}px`
    node.style.top = `${clientY / zoom}px`
    node.style.opacity = '1'
  }

  const writingPrefs = () => penPrefs(tabletInput ? activeTabletInkBrush() : 'pen')
  const beginDraw = (event: ReactPointerEvent<HTMLDivElement>) => {
    const isPen = event.pointerType === 'pen'
    if (isPen) lastPenSeen.current = performance.now()
    const penEraser = isPen && (event.button === 5 || Boolean(event.buttons & 32))
    if (!active || !isDrawTool || !annotationActions || editBusy.current || drawRef.current || (!penEraser && event.button !== 0) || !event.isPrimary) return false
    if (event.pointerType === 'touch' && lastPenSeen.current>0 && performance.now()-lastPenSeen.current<500) return false
    if (activeTool==='pen' && writingPrefs().stylusOnly && !isPen) return false
    if (tabletInput && event.pointerType==='touch' && (activeTool!=='pen'||writingPrefs().stylusOnly))return false
    const hit = frameAtPoint(event.clientX, event.clientY)
    if (!hit) return false
    event.preventDefault()
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* capture can be unavailable */ }
    const p = pointInRect(event.nativeEvent, hit.rect)
    const textMark = tabletMarkMode && isPdfTextTool(activeTool)?activeTool:undefined
    const drawTool = penEraser ? 'eraser' : textMark==='highlight'?'marker':(activeTool as DrawGesture['tool'])
    const bounds = new InkBounds(hit.frame, hit.rect)
    const d: DrawGesture = {
      page: hit.page, frame: hit.frame, capture: event.currentTarget, pointerId: event.pointerId,
      tool: drawTool, bounds, trace: null, annotationColor: 'blue', textMark:penEraser?undefined:textMark,
    }
    drawRef.current = d
    if (drawTool === 'lasso') {
      setInkEditError('')
      const selected=inkSelection?.page===hit.page?activeSelection:[]
      const box=selected.length?selectionBounds:null
      const handle=box&&Math.abs((p.x-box.x-box.w)*hit.rect.width)<=18&&Math.abs((p.y-box.y-box.h)*hit.rect.height)<=18
      const inside=box&&p.x>=box.x-5/hit.rect.width&&p.x<=box.x+box.w+5/hit.rect.width&&p.y>=box.y-5/hit.rect.height&&p.y<=box.y+box.h+5/hit.rect.height
      if(box&&(handle||inside)){
        d.lasso={mode:handle?'scale':'move',start:p,points:[p],targets:selected,from:box,to:box}
      }else{
        setInkSelection(null)
        const layer=document.createElementNS('http://www.w3.org/2000/svg','svg')
        layer.classList.add('pdf-draw-layer');layer.setAttribute('viewBox','0 0 1 1');layer.setAttribute('preserveAspectRatio','none')
        const path=document.createElementNS('http://www.w3.org/2000/svg','polyline')
        path.setAttribute('fill','rgba(43,108,172,.09)');path.setAttribute('stroke','#2b6cac');path.setAttribute('stroke-width','1.5');path.setAttribute('stroke-dasharray','5 4');path.setAttribute('vector-effect','non-scaling-stroke')
        layer.append(path);hit.frame.append(layer)
        d.lasso={mode:'select',start:p,points:[p],targets:annotations.filter(a=>a.page===hit.page&&isDrawStrokeAnnotation(a)&&annotationOnSide(a,pdfSide)&&a.strokes?.length),path,layer}
      }
      return true
    }
    if (drawTool === 'eraser') {
      eraseRef.current = {
        frame: hit.frame,
        targets: annotations.filter(
          item => item.page === hit.page && Boolean(item.strokes?.length) &&
            isDrawStrokeAnnotation(item) && annotationOnSide(item, pdfSide),
        ),
        strokes: new Map(),
        last: p,
      }
      eraseStrokesAt(p, hit.rect)
      return true
    }
    // Style and coordinate system are captured at pointerdown, not read during
    // movement. The final annotation therefore exactly matches its preview.
    const prefs = drawTool === 'pen' ? writingPrefs() : penPrefs(textMark??drawTool)
    const profile = tabletInput && drawTool==='pen'?TABLET_INK_PROFILES[activeTabletInkBrush()]:undefined
    d.annotationColor = prefs.color
    d.snapEnabled=drawTool==='pen'&&!prefs.straight&&prefs.snapShape===true
    d.trace = new InkTrace(hit.frame, drawTool, p, {
      color: prefs.inkHex ?? ANNOTATION_COLOR_HEX[prefs.color], width: textMark==='highlight'?16:prefs.width, opacity: textMark==='highlight'?.38:prefs.opacity,
    }, !!textMark||((drawTool === 'pen' || drawTool === 'marker') && prefs.straight), {width:hit.rect.width,height:hit.rect.height,pressure:prefs.pressure!==false,stylus:isPen,profile})
    return true
  }

  const sampleDraw = (event: ReactPointerEvent<HTMLDivElement>, final = false) => {
    const d = drawRef.current
    if (!d || event.pointerId !== d.pointerId) return
    if(event.pointerType==='pen')lastPenSeen.current=performance.now()
    const rect = d.bounds.get()
    if (!rect.width || !rect.height) return
    const samples = pointerSamples(event.nativeEvent)
    if(d.lasso){
      const l=d.lasso,p=pointInRect(samples[samples.length-1],rect)
      if(l.mode==='select'){
        const last=l.points[l.points.length-1]
        if(Math.hypot((p.x-last.x)*rect.width,(p.y-last.y)*rect.height)>1.5||final)l.points.push(p)
        if(l.points.length>1000)l.points=l.points.filter((_,i)=>i%2===0||i===l.points.length-1)
        if(l.path)l.path.setAttribute('points',l.points.map(q=>q.x+','+q.y).join(' '))
      }else if(l.from){
        l.to=l.mode==='move'?moveInk(l.from,p.x-l.start.x,p.y-l.start.y):scaleInk(l.from,p,l.start,rect.width,rect.height)
        const paint=()=>{
          if(!l.to||!l.from)return
          const preview=new Map<string,PdfStroke[]>()
          for(const a of l.targets)preview.set(a.id,transformInk(a.strokes??[],l.from,l.to))
          setInkEditBox(l.to);setErasePreview(preview)
        }
        if(final){if(editRaf.current!==null)window.cancelAnimationFrame(editRaf.current);editRaf.current=null;paint()}
        else if(editRaf.current===null)editRaf.current=window.requestAnimationFrame(()=>{editRaf.current=null;paint()})
      }
      return
    }
    let changed = false
    for (let i = 0; i < samples.length; i += 1) {
      const p = pointInRect(samples[i], rect)
      if (d.tool === 'eraser') eraseAlong(p, rect)
      else if (d.trace?.add(p, rect, final && i === samples.length - 1)) changed = true
    }
    if(d.snapEnabled&&d.trace){
      const last=d.trace.points[d.trace.points.length-1]
      const moved=!d.snapAnchor||Math.hypot((last.x-d.snapAnchor.x)*rect.width,(last.y-d.snapAnchor.y)*rect.height)>3
      if(moved){
        d.snapAnchor=last
        if(d.snapTimer!==undefined)window.clearTimeout(d.snapTimer)
        if(d.snapped){d.snapped=undefined;d.trace.showSnap(null)}
        if(!final)d.snapTimer=window.setTimeout(()=>{
          if(drawRef.current!==d||!d.trace)return
          const shape=snapInkShape(d.trace.points,rect.width,rect.height)
          if(shape){d.snapped=shape.points;d.trace.showSnap(shape.points)}
        },450)
      }
    }
    if (changed && !final) d.trace?.requestPaint()
  }

  const textInRect = (frame: HTMLElement, rect: PdfRect): string => {
    const root = frame.querySelector('.textLayer')
    if (!root) return ''
    const fb = frame.getBoundingClientRect()
    const left = fb.left + rect.x * fb.width
    const right = fb.left + (rect.x + rect.w) * fb.width
    const top = fb.top + rect.y * fb.height
    const bottom = fb.top + (rect.y + rect.h) * fb.height
    let out = ''
    root.querySelectorAll<HTMLElement>('span').forEach((span) => {
      const r = span.getBoundingClientRect()
      if (r.right < left || r.left > right || r.bottom < top || r.top > bottom) return
      out += (span.textContent || '') + ' '
    })
    return out.replace(/\s+/g, ' ').trim().slice(0, 300)
  }

  const bboxOf = (points: { x: number; y: number }[]): PdfRect => {
    let minX = 1
    let minY = 1
    let maxX = 0
    let maxY = 0
    for (const p of points) {
      minX = Math.min(minX, p.x)
      minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x)
      maxY = Math.max(maxY, p.y)
    }
    return {
      x: minX,
      y: minY,
      w: Math.max(0.004, maxX - minX),
      h: Math.max(0.004, maxY - minY),
    }
  }

  const saveInk = (d: DrawGesture, payload: Omit<Parameters<AnnotationActions['create']>[0], 'quote'>,
    rect: PdfRect, fallbackQuote: string) => {
    const trace = d.trace
    const create = annotationActions?.create
    if (!trace || !create) { trace?.dispose(); return }
    const entry: PendingInk = { rowId: null, timeout: null }
    pendingInk.current.set(trace, entry)
    // Text extraction and I/O aren't part of the input dispatch or RAF paint.
    // Keep the final local trace visible while the real annotation is saving.
    let quote: string | null = null
    const attempt = () => {
      if (pendingInk.current.get(trace) !== entry) return
      setFailedInk(items => items.some(item => item.trace === trace) ? items.filter(item => item.trace !== trace) : items)
      window.setTimeout(() => {
        void (async () => {
          try {
            quote ??= d.frame.isConnected ? textInRect(d.frame, rect) || fallbackQuote : fallbackQuote
            const row = await create({ ...payload, quote })
            if (pendingInk.current.get(trace) !== entry) return
            if (row) {
              entry.rowId = row.id
              if (paintedIds.current.has(row.id)) { discardPending(trace); return }
            }
            // Normally the layout effect already removed this layer. Some embedder
            // adapters return void; bound their retained preview after success.
            entry.timeout = window.setTimeout(() => discardPending(trace), 1200)
          } catch (error) {
            console.warn('PDF 笔迹保存失败：', error)
            // The exact unsaved trace stays visible. Retry only on explicit user
            // action; silently dropping the stroke would lose their handwritten work.
            if (pendingInk.current.get(trace) === entry) {
              setFailedInk(items => [...items.filter(item => item.trace !== trace), { trace, retry: attempt }])
            }
          }
        })()
      }, 0)
    }
    attempt()
  }

  const endDraw = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = drawRef.current
    if (!d || event.pointerId !== d.pointerId) return
    // Include the final pointerup sample; some stylus drivers send no move at
    // the very last position. Flush the exact geometry before the async save.
    if (commit) sampleDraw(event, true)
    drawRef.current = null
    releaseGesture(d)
    if(d.lasso){
      const l=d.lasso
      if(!commit){setErasePreview(null);setInkEditBox(null);return}
      if(l.mode==='select'){
        const rect=d.frame.getBoundingClientRect(),p=l.start
        let polygon=l.points
        const b=inkBox([{points:polygon.map(q=>[q.x,q.y]),color:'',width:1,opacity:1}])
        if(!b||Math.hypot(b.w*rect.width,b.h*rect.height)<10){
          const x=8/rect.width,y=8/rect.height
          polygon=[{x:p.x-x,y:p.y-y},{x:p.x+x,y:p.y-y},{x:p.x+x,y:p.y+y},{x:p.x-x,y:p.y+y}]
        }
        const ids=l.targets.filter(a=>lassoHits(a.strokes??[],polygon)).map(a=>a.id)
        setInkSelection(ids.length?{page:d.page,ids}:null)
      }else if(l.from&&l.to&&annotationActions){
        const from=l.from,to=l.to
        if(Math.abs(from.x-to.x)+Math.abs(from.y-to.y)+Math.abs(from.w-to.w)+Math.abs(from.h-to.h)<1e-5){setErasePreview(null);setInkEditBox(null);return}
        const patches=l.targets.map(a=>{const strokes=transformInk(a.strokes??[],from,to);return {id:a.id,strokes,rects:[inkRect(strokes)]}})
        editBusy.current=true
        void (async()=>{
          try{
            if(annotationActions.updateInkGroup)await annotationActions.updateInkGroup(patches)
            else for(const {id,...patch} of patches)await annotationActions.update(id,patch)
          }catch(err){console.warn('笔迹变换保存失败',err);setInkEditError('部分笔迹未能保存，请重试。已保存的笔迹可以撤销。')}
          finally{editBusy.current=false;setErasePreview(null);setInkEditBox(null)}
        })()
      }
      return
    }
    if (d.tool === 'eraser') {
      const session = eraseRef.current
      eraseRef.current = null
      cancelErasePaint()
      setErasePreview(null)
      if (commit && session) commitErase(session)
      return
    }
    const trace = d.trace
    if (!trace) return
    if (!commit) { trace.dispose(); return }
    // On release, align near text baselines without hiding an unsnapped mark
    // on a scanned PDF. No expensive glyph/layout reads during writing.
    if(d.textMark&&trace.points.length>1){
      const bounds=d.frame.getBoundingClientRect()
      const rows=Array.from(d.frame.querySelectorAll('.textLayer span')).map(node=>{const a=node.getBoundingClientRect();return {left:a.left-bounds.left,right:a.right-bounds.left,top:a.top-bounds.top,bottom:a.bottom-bounds.top}})
      const snapped=snapPenMark(trace.points[0],trace.points[trace.points.length-1],bounds.width,bounds.height,rows,d.textMark==='highlight')
      if(snapped)trace.setMarkEndpoints(...snapped)
    }
    trace.flush(true)
    if (d.tool === 'laser') {
      trace.finishLaser()
      const timer = window.setTimeout(() => {
        laserInk.current.delete(trace)
        trace.dispose()
      }, 1400)
      laserInk.current.set(trace, timer)
      return
    }
    if (!annotationActions) { trace.dispose(); return }
    const renderedPoints=trace.renderedPoints()
    const rect = bboxOf(d.snapped??renderedPoints)
    const base = {
      source: 'en' as const,
      start: 0, end: 0, color: d.annotationColor, line_style: null,
      page: d.page, rects: [rect], pdf_side: pdfSide,
    }
    const strokeOf = (points: InkPoint[]): PdfStroke => ({
      points: points.map(p => [p.x, p.y]),
      ...trace.style,
      ...(trace.ink?{ink:trace.metadata(points)}:{}),
    })
    if(d.snapped){
      const stroke:PdfStroke={points:d.snapped.map(p=>[p.x,p.y]),...trace.style}
      saveInk(d,{...base,block_id:DRAW_STROKE_BLOCK_ID,kind:'ink',strokes:[stroke]},rect,'形状标注')
      return
    }
    if (d.tool === 'rect') {
      if (rect.w < .01 || rect.h < .01) { trace.dispose(); return }
      const outline = rectangleOutline(trace.points[0], trace.points[1] ?? trace.points[0])
      saveInk(d, { ...base, block_id: tabletInput?DRAW_STROKE_BLOCK_ID:'', kind: 'ink', strokes: [strokeOf(outline)] }, rect, '矩形框选区域')
      return
    }
    // The server permits 20,000 points per stroke. Split unusually long
    // gestures without losing geometry; carry the shared endpoint across chunks.
    const strokes: PdfStroke[] = []
    for (let i = 0; i < renderedPoints.length; i += 19999) {
      const points = renderedPoints.slice(i, i + 20000)
      if (i && points.length < 2) break
      strokes.push(strokeOf(points))
    }
    // Tablet line marks keep their exact erasable strokes and use the existing
    // kind/line_style fields so that they also have a tappable comment card.
    const textLine=d.textMark === 'underline' || d.textMark === 'wavy' ? d.textMark : null
    saveInk(d, {
      ...base, block_id: DRAW_STROKE_BLOCK_ID, kind: textLine ? 'comment' : d.tool === 'marker' ? 'highlight' : 'ink',
      line_style: textLine, strokes,
    }, rect, d.tool === 'marker' ? '荧光标记' : d.tool==='wavy'?'波浪线':d.tool==='underline'?'下划线':'手写笔迹')
  }

  const supplement=useTabletSupplementPages({paperId,total,enabled:allowSupplements&&tabletInput&&pdfSide==='source',active,scrollRef,tool,displayWidth:fitComparison?undefined:pageWidth,viewportWidth:Math.max(160,available||fitWidth),onReturn:scrollToPage,onFocus:()=>{jumped.current=true}})
  const pages = Array.from({ length: total }, (_, index) => index + 1)

  return (
    <div
      className={`pdf-view ${useTextLayer ? 'pdf-view-text' : ''}${fitComparison ? ' pdf-view-comparison' : ''}${
        pan ? ' is-pan' : ''
      }${panning ? ' is-panning' : ''}${isPdfTextTool(activeTool)&&!tabletMarkMode ? ' is-marking' : ''}${
        isDrawTool ? ' is-inking' : ''
      }`}
      data-tool={activeTool ?? (pan ? 'hand' : 'select')}
      ref={scrollRef}
      tabIndex={pdfSide === 'zh' ? -1 : undefined}
      onContextMenu={(event) => {
        if (isMobileShell() && navigator.maxTouchPoints > 0) return
        // 右键：点在已有笔记上弹「颜色/批注/删除/翻译/手型」专用菜单；
        // 点空白处才弹标注工具条（两者互斥，不叠加）。
        event.preventDefault()
        event.stopPropagation()
        setSelection(null)
        window.getSelection()?.removeAllRanges()
        const hit = annotationActions ? hitAnnotationAtPoint(event.clientX, event.clientY) : null
        if (hit) {
          setPalette(null)
          setAnnToolbar(null)
          setEditing(null)
          setAnnotCtx({ annotation: hit.annotation, point: { x: event.clientX, y: event.clientY } })
          return
        }
        setAnnotCtx(null)
        setPalette({ x: event.clientX, y: event.clientY })
      }}
      onPointerDownCapture={event=>{if(tabletInput&&event.pointerType==='pen'&&event.target instanceof Element&&event.target.closest('.tablet-supplement-canvas'))cancelFingers(event.currentTarget)}}
      onPointerDown={(event) => {
        if (isDrawTool) {
          if(tabletInput&&event.pointerType==='pen')cancelFingers(event.currentTarget)
          if(tabletInput&&event.pointerType==='touch'&&(activeTool!=='pen'||writingPrefs().stylusOnly)){beginFinger(event);return}
          if(event.pointerType==='pen'&&fingerPanRef.current){
            const finger=fingerPanRef.current;fingerPanRef.current=null
            try{event.currentTarget.releasePointerCapture(finger.id)}catch{/* already released */}
          }
          // In pen-only mode a deliberate finger drag can navigate the page;
          // during/recently after pen contact, ignore the probable palm instead.
          if(activeTool==='pen'&&writingPrefs().stylusOnly&&event.pointerType==='touch'&&event.isPrimary&&!drawRef.current&&
             (!lastPenSeen.current||performance.now()-lastPenSeen.current>=500)){
            const view=scrollRef.current
            if(view){fingerPanRef.current={id:event.pointerId,x:event.clientX,y:event.clientY,left:view.scrollLeft,top:view.scrollTop};event.preventDefault();try{event.currentTarget.setPointerCapture(event.pointerId)}catch{/* unavailable */}}
            return
          }
          if (beginDraw(event)) {
            if (activeTool === 'eraser') updateEraserRing(event.clientX, event.clientY)
            hideAutoHighlightTip()
            window.getSelection()?.removeAllRanges()
            setSelection(null)
            setAnnToolbar(null)
          }
          return
        }
        onPanPointerDown(event)
        beginBlankSelection(event)
      }}
      onPointerMove={(event) => {
        if(moveFinger(event))return
        const finger=fingerPanRef.current
        if(finger?.id===event.pointerId&&scrollRef.current){event.preventDefault();scrollRef.current.scrollLeft=finger.left+finger.x-event.clientX;scrollRef.current.scrollTop=finger.top+finger.y-event.clientY;if(fitComparison)scrollRef.current.dispatchEvent(new CustomEvent(PDF_PANE_PANNED,{bubbles:true}));return}
        if (activeTool === 'eraser') updateEraserRing(event.clientX, event.clientY)
        if (drawRef.current) {
          if (event.pointerId === drawRef.current.pointerId) { event.preventDefault(); sampleDraw(event) }
          return
        }
        onPanPointerMove(event)
        continueBlankSelection(event)
      }}
      onPointerLeave={() => {
        if (eraserRingRef.current) eraserRingRef.current.style.opacity = '0'
      }}
      onPointerUp={(event) => {
        if(releaseFinger(event))return
        if(fingerPanRef.current?.id===event.pointerId){fingerPanRef.current=null;try{event.currentTarget.releasePointerCapture(event.pointerId)}catch{/* already released */}return}
        if (drawRef.current) {
          endDraw(event, true)
          return
        }
        endPan(event)
        endBlankSelection(event, true)
      }}
      onLostPointerCapture={(event) => {
        if(releaseFinger(event))return
        if(fingerPanRef.current?.id===event.pointerId)fingerPanRef.current=null
        if (drawRef.current?.pointerId === event.pointerId) endDraw(event, false)
      }}
      onPointerCancel={(event) => {
        if(releaseFinger(event))return
        if(fingerPanRef.current?.id===event.pointerId){fingerPanRef.current=null;try{event.currentTarget.releasePointerCapture(event.pointerId)}catch{/* already released */}return}
        if (drawRef.current) {
          endDraw(event, false)
          return
        }
        endPan(event)
        endBlankSelection(event, false)
      }}
    >

      {supplement.overlay}
      {supplement.error&&<div className="tablet-supplement-message" role="alert">{supplement.error}</div>}
      {active && inkEditError && <div className="pdf-ink-save-error" role="alert"><span>{inkEditError}</span><button onClick={()=>setInkEditError('')}>关闭</button></div>}
      {active && failedInk.length > 0 && (
        <div className="pdf-ink-save-error" role="alert">
          <span>{failedInk.length} 条笔迹尚未保存，已保留在页面上。</span>
          <button type="button" onClick={() => failedInk.forEach(item => item.retry())}>重试保存</button>
          <button type="button" onClick={() => {
            failedInk.forEach(item => discardPending(item.trace))
            setFailedInk([])
          }}>移除未保存笔迹</button>
        </div>
      )}
      {activeTool === 'eraser' && (
        <div ref={eraserRingRef} className="pdf-eraser-ring" aria-hidden />
      )}

      {useTextLayer ? (
        <Document
          file={effectivePdfUrl ?? undefined}
          options={desktopTranslated ? TRANSLATED_PDF_OPTIONS : undefined}
          loading={desktopVector && openingPreview && !openingVectorReady ? (
            <div className={pagesClass} style={{width: pageWidth}}>
              <figure className="pdf-page" data-opening-preview={openingPage.current} style={{width: '100%'}}>
                <div className="pdf-page-frame" style={{width:'100%', aspectRatio: (pageSizes?.[openingPage.current - 1]?.join(' / ') || '0.707')}}>
                  <img className="pdf-page-raster" src={openingPreview} alt="" draggable={false} />
                </div>
              </figure>
            </div>
          ) : null}
          onLoadStart={() => setPdfReady(false)}
          onLoadSuccess={doc => { setPdfReady(true); onDocumentLoaded?.(doc) }}
          onLoadError={() => {
            // 原文侧先退到后端直链（本机副本/blob 失效时常见），再不行才改用页图
            if (pdfSide === 'source' && !paperId.startsWith('localpdf-') && !apiPdfFallback && pdfUrl !== apiPdfUrl) {
              setApiPdfFallback(true)
              return
            }
            setPdfFailed(true)
          }}
        >
          <div className={pagesClass} ref={pagesRef}>
            {pages.map((page) => {
              const size = learnedSizes[page] ?? pageSizes?.[page - 1]
              // 拿不到页尺寸时退回 A4 比例，至少保证跳页时占位高度稳定
              const ratio = size && size[0] > 0 ? `${size[0]} / ${size[1]}` : '0.707'
              const aspect = size && size[0] > 0 ? size[0] / size[1] : 0.707
              return (
                <Fragment key={page}>
                {supplement.render(page,'before')}
                <div
                  className={`pdf-page-row${reviewMode ? ' is-review' : ''}${
                    reviewMode && stackedNotes ? ' is-stacked' : ''
                  }`}
                >
                  <figure
                    className="pdf-page"
                    data-page={page}
                    style={{ width: displayedWidth }}
                  >
                    <div
                      className="pdf-page-frame"
                      style={{ width: '100%', aspectRatio: ratio }}
                      ref={(el) => {
                        if (el) frameRefs.current.set(page, el)
                        else frameRefs.current.delete(page)
                      }}
                      onMouseUp={onFrameMouseUp}
                      onMouseMove={handleFrameMouseMove}
                      onMouseLeave={hideAutoHighlightTip}
                      onDoubleClick={onFrameDoubleClick}
                      onClick={onFrameClick}
                    >
                      {(() => {
                        // 译文页的视觉层用后端预渲染 PNG：CJK 页面由 pdf.js 光栅化
                        // 要 20–50ms/页，PyMuPDF 生成只要 6–20ms，解码也便宜。
                        // Page 只保留透明文本层（renderMode="none"），划词/批注不受影响。
                        const baseRaster = pdfSide === 'zh' ? pageUrls?.[page] : undefined
                        const sharpRaster = desktopTranslated && baseRaster ?
                          mobilePdfRasterUrl(baseRaster, renderWidth, aspect, window.devicePixelRatio || 1, uiZoom(), true) : baseRaster
                        const rasterSrc = sharpRaster && rasterFailed.has(sharpRaster) ? baseRaster : sharpRaster
                        const opening = desktopVector && page === openingPage.current && openingPreview && !openingVectorReady
                        const raster =
                          rasterSrc && !rasterFailed.has(rasterSrc) && rasterPages.has(page) &&
                          (!desktopVector || vectorFailed.has(page))
                        // At fit the server PNG remains a quick preview. After the
                        // mobile pinch settles, render the real PDF at the pane's
                        // actual zoom and device density instead of scaling PNG.
                        const vectorZoom = mobileResolution && settledZoom > 1.08
                        const firstText = desktopVector && page === openingPage.current && Boolean(openingPreviewSrc) && !openingTextReady
                        const rasterOnly = (raster && !vectorZoom) || firstText
                        return (
                          <>
                            {(opening || raster) && (opening ? openingPreview : rasterSrc) && (
                              <img
                                className="pdf-page-raster"
                                src={opening ? openingPreview : rasterSrc}
                                alt=""
                                draggable={false}
                                decoding="async"
                                onError={() => { if (opening) setOpeningPreview(''); else if (rasterSrc) markRasterFailed(rasterSrc) }}
                              />
                            )}
                            {visible.has(page) && (
                              <div
                                className="pdf-page-canvas"
                                ref={fitComparison ? setComparisonCanvas : undefined}
                                style={{
                                  width: `${renderWidth}px`,
                                  aspectRatio: ratio,
                                  transform: fitComparison ? undefined : `scale(${pageScale})`,
                                  transformOrigin: 'top left',
                                }}
                              >
                                <MemoPage
                                  className={raster || opening || firstText ? 'pdf-page-raster-host' : undefined}
                                  pageNumber={page}
                                  onLoadSuccess={learnPageSize}
                                  width={renderWidth}
                                  devicePixelRatio={mobileResolution || desktopVector ?
                                    mobilePdfPixelRatio(renderWidth, aspect, window.devicePixelRatio || 1, uiZoom(), desktopVector || tabletZoomBudget) : pdfPixelRatio()}
                                  onRenderError={desktopVector ? getVectorErrorCallback(page) : undefined}
                                  onLoadError={desktopVector ? getVectorErrorCallback(page) : undefined}
                                  onRenderSuccess={desktopVector && page === openingPage.current ? onOpeningVectorRendered : undefined}
                                  renderMode={rasterOnly ? 'none' : 'canvas'}
                                  canvasBackground={rasterOnly ? 'transparent' : undefined}
                                  renderTextLayer
                                  renderAnnotationLayer={false}
                                  onRenderTextLayerSuccess={desktopVector && page === openingPage.current ? onOpeningTextRendered : getTextLayerCallback(page)}
                                  onRenderTextLayerError={desktopVector && page === openingPage.current ? onOpeningTextRendered : undefined}
                                  loading={PAGE_LOADING_NODE}
                                  error={PAGE_ERROR_NODE}
                                />
                              </div>
                            )}
                          </>
                        )
                      })()}
                      {pdfSide === 'source' && (
                        <PdfAutoHighlightLayer rects={autoRects[page] ?? EMPTY_AUTO} />
                      )}
                      <PdfAnnotationLayer
                        page={page}
                        annotations={annotations}
                        pdfSide={pdfSide}
                        pageAspect={aspect}
                      />
                      <PdfInkLayer
                        page={page}
                        annotations={annotations}
                        pdfSide={pdfSide}
                        erasePreview={erasePreview}
                      />
                      {tabletInput && active && <TabletPdfAnnotationPins page={page} side={pdfSide} annotations={annotations} onOpen={onOpenAnnotation} erasing={activeTool === 'eraser'} writing={drawingMode} />}
                      {selectionOverlay(page)}
                      {(() => {
                        if (!focusAnnotation) return null
                        const focused = (annotations ?? []).find(
                          (item) =>
                            item.id === focusAnnotation.id &&
                            item.page === page &&
                            item.rects?.length &&
                            annotationOnSide(item, pdfSide),
                        )
                        if (!focused || !focused.rects?.length) return null
                        return (
                          <PdfFocusAnnotationLayer
                            key={`${focusAnnotation.id}-${focusAnnotation.at}`}
                            rects={mergeOverlaps(pdfSide === 'zh' ? focused.rects : mergeLineRects(focused.rects, 1.2))}
                          />
                        )
                      })()}
                      <PdfSelectionLayer
                        rects={selectionRects.find((item) => item.page === page)?.rects ?? EMPTY_RECTS}
                      />
                    </div>
                    <figcaption>第 {page} 页</figcaption>
                  </figure>
                  {reviewMode && (
                    <PdfMarginNotes
                      page={page}
                      annotations={annotations}
                      frameHeight={pageWidth / aspect}
                      stacked={stackedNotes}
                      actions={annotationActions}
                      focusAnnotation={focusAnnotation}
                      onLocate={onOpenAnnotation}
                      pdfSide={pdfSide}
                    />
                  )}
                </div>
                {supplement.render(page,'after')}
                </Fragment>
              )
            })}
          </div>
        </Document>
      ) : (
        <div className={pagesClass} ref={pagesRef}>
          {pages.map((page) => {
            const size = learnedSizes[page] ?? pageSizes?.[page - 1]
            const ratio = size && size[0] > 0 ? `${size[0]} / ${size[1]}` : '0.707'
            const aspect = size && size[0] > 0 ? size[0] / size[1] : 0.707
            const baseImage = pdfSide === 'zh' ? (pageUrls?.[page] || '') : (pageSrcFix[page] ?? pageUrls?.[page] ?? apiPageUrl(page))
            const sharper = (mobileResolution || desktopTranslated) && visible.has(page) && baseImage
              ? mobilePdfRasterUrl(baseImage, renderWidth, aspect, window.devicePixelRatio || 1, uiZoom(), tabletZoomBudget) : baseImage
            const image = rasterFailed.has(sharper) ? baseImage : sharper
            return (
              <Fragment key={page}>
              {supplement.render(page,'before')}
              <div
                className={`pdf-page-row${reviewMode ? ' is-review' : ''}${
                  reviewMode && stackedNotes ? ' is-stacked' : ''
                }`}
              >
                <figure
                  className="pdf-page"
                  data-page={page}
                  style={{ width: displayedWidth }}
                >
                  <div
                    className="pdf-page-frame"
                    style={{ width: '100%', aspectRatio: ratio }}
                    onDoubleClick={onFrameDoubleClick}
                    onClick={onFrameClick}
                  >
                    {image && !rasterFailed.has(image) && (!desktopTranslated || visible.has(page)) ? <img
                      src={image}
                      alt={`第 ${page} 页`}
                      loading={Math.abs(page - initialPage) <= 1 ? 'eager' : 'lazy'}
                      onError={() => {
                        if ((mobileResolution || desktopTranslated) && image !== baseImage) { markRasterFailed(image); return }
                        if (pdfSide === 'zh') { markRasterFailed(image); return } // never disguise source as translation
                        setPageSrcFix((prev) =>
                          prev[page] ? prev : { ...prev, [page]: apiPageUrl(page) },
                        )
                      }}
                      onLoad={() => {
                        if (page === initialPage && !jumped.current) {
                          jumped.current = true
                          scrollToPage(initialPage)
                        }
                      }}
                    /> : <span className="pdf-page-loading" />}
                    <PdfAnnotationLayer page={page} annotations={annotations} pdfSide={pdfSide} pageAspect={aspect} />
                    <PdfInkLayer
                      page={page}
                      annotations={annotations}
                      pdfSide={pdfSide}
                      erasePreview={erasePreview}
                    />
                    {tabletInput && active && <TabletPdfAnnotationPins page={page} side={pdfSide} annotations={annotations} onOpen={onOpenAnnotation} erasing={activeTool === 'eraser'} writing={drawingMode} />}
                    {selectionOverlay(page)}
                  </div>
                  <figcaption>第 {page} 页</figcaption>
                </figure>
                {reviewMode && (
                  <PdfMarginNotes
                    page={page}
                    annotations={annotations}
                    frameHeight={pageWidth / aspect}
                    stacked={stackedNotes}
                    actions={annotationActions}
                    focusAnnotation={focusAnnotation}
                    onLocate={onOpenAnnotation}
                    pdfSide={pdfSide}
                  />
                )}
              </div>
              {supplement.render(page,'after')}
              </Fragment>
            )
          })}
        </div>
      )}

      {selection && (
        <SelectionToolbar
          rect={selection.rect}
          text={selection.quote}
          pageZoom={zoom}
          onPick={(color) => void applyAnnotation(color, 'highlight')}
          onComment={(color, lineStyle) => void applyAnnotation(color, 'comment', lineStyle)}
          onCopy={selection.pages ? () => {
            if (navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(selection.quote).catch(() => document.execCommand('copy'))
            } else document.execCommand('copy')
          } : undefined}
          onPinCard={(card) =>
            setPinnedTranslations((prev) => [
              ...prev,
              { ...card, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
            ])
          }
          onAsk={
            onAskQuote
              ? () => {
                  const current = selection
                  setSelection(null)
                  window.getSelection()?.removeAllRanges()
                  onAskQuote({
                    text: current.quote,
                    page: current.page,
                    source: 'pdf',
                  })
                }
              : undefined
          }
          onClose={() => {
            setSelection(null)
            window.getSelection()?.removeAllRanges()
          }}
        />
      )}

      {pinnedTranslations.map((card) => (
        <TranslateCard
          key={card.id}
          anchor={{ left: card.left, top: card.top, width: card.width }}
          fixedPosition={{ left: card.left, top: card.top, width: card.width, height: card.height }}
          state={{ status: 'done', value: card.value }}
          target={card.target}
          resetKey={card.id}
          pinned
          pageZoom={zoom}
          onClose={() =>
            setPinnedTranslations((prev) => prev.filter((item) => item.id !== card.id))
          }
        />
      ))}

      {annotCtx && annotationActions && (
        <AnnotationContextMenu
          annotation={annotCtx.annotation}
          point={annotCtx.point}
          actions={annotationActions}
          onPickHand={() => pickTool('hand')}
          onClose={() => setAnnotCtx(null)}
        />
      )}

      {palette && (
        <PdfToolPalette
          point={palette}
          activeTool={activeTool ?? (pan ? 'hand' : null)}
          onPick={pickTool}
          onClose={() => setPalette(null)}
        />
      )}

      {editing && annotationActions && (
        <AnnotationPopover
          annotation={editing.annotation}
          rect={editing.rect}
          autoFocus={!editing.peek}
          onSave={async (patch) => {
            await annotationActions.update(editing.annotation.id, patch)
            setEditing(null)
          }}
          onDelete={async () => {
            await annotationActions.remove(editing.annotation.id)
            setEditing(null)
          }}
          onClose={() => setEditing(null)}
        />
      )}

      {annToolbar && annotationActions && (
        <AnnotationToolbar
          annotation={annToolbar.annotation}
          rect={annToolbar.rect}
          pageZoom={zoom}
          actions={annotationActions}
          onClose={() => setAnnToolbar(null)}
        />
      )}

      {active && typeof document !== 'undefined' &&
        createPortal(
          <div ref={autoTipRef} className="pdf-auto-tip" role="tooltip" />,
          document.body,
        )}
    </div>
  )
})
