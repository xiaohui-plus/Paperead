import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'

import type {
  Annotation,
  AnnotationColor,
  AnnotationKind,
  AnnotationLineStyle,
  AnnotationPair,
  HighlightCategory,
  PdfRect,
  PdfStroke,
  ReadingHighlight,
} from '../lib/library'

import type { InlineMath } from '../types'
import { mediaUrl } from '../lib/mobile'
import {
  ERASER_SIZE_MAX,
  ERASER_SIZE_MIN,
  eraserPrefs,
  lastAnnotationColor,
  rememberAnnotationColor,
  rememberEraserPrefs,
  type EraserMode,
} from '../lib/annotationPrefs'
import { CITE_RE, hasCitation } from '../lib/citationMark'
import { blankUnrenderable, stripDotLeaders, stripUnrenderable } from '../lib/text'
import { normalizeMath, renderMathHtml } from '../lib/math'
import { translateText } from '../lib/library'
import { readyModel, loadModelSettings, toPayload } from '../lib/settings'
import { langLabel, loadTargetLang } from '../lib/translation'
import { canRunLocally, serverReachable } from '../lib/connectivity'
import { streamLocalChat } from '../lib/localLlm'
import {
  IconChat,
  IconCheck,
  IconChevronDown,
  IconComment,
  IconCopy,
  IconEraser,

  IconExternalLink,
  IconHand,
  IconHighlightText,
  IconHighlighter,
  IconLaser,
  IconPen,
  IconPin,
  IconRect,
  IconTranslate,
  IconTrash,
  IconUnderline,
  IconWavy,
} from './icons'
import { MathText } from './MathText'

/** 自动重点的中文名，正文 tooltip 和「阅读重点」面板共用。 */
export const HIGHLIGHT_LABELS: Record<HighlightCategory, string> = {
  objective: '研究目标',
  method: '研究方法',
  conclusion: '主要结论',
}

export { CITE_RE, hasCitation }

export const HL_COLORS: { key: AnnotationColor; label: string }[] = [
  { key: 'yellow', label: '黄' },
  { key: 'green', label: '绿' },
  { key: 'blue', label: '蓝' },
  { key: 'pink', label: '粉' },
]

/** 阅读页传给段落的标注读写接口，统一由 ReaderView 持有状态。 */
export interface AnnotationActions {
  create: (input: {
    block_id?: string
    source: 'en' | 'zh'
    start?: number
    end?: number
    quote: string
    color: AnnotationColor
    kind: AnnotationKind
    /** 批注线型：下划线 / 波浪线；荧光笔为空 */
    line_style?: AnnotationLineStyle | null
    pair?: AnnotationPair | null
    /** 原版 PDF 标注：页码 + 页内归一化矩形 */
    page?: number
    rects?: PdfRect[]
    /** 自由绘制的笔迹（荧光笔 / 手写） */
    strokes?: PdfStroke[]
    /** PDF 标注所在侧：原文 PDF 为 source，译文 PDF 为 zh */
    pdf_side?: 'source' | 'zh'
  }) => Promise<Annotation | void>
  update: (
    id: string,
    patch: {
      color?: AnnotationColor
      note?: string
      pair?: AnnotationPair
      line_style?: AnnotationLineStyle | null
      url?: string | null
      link_page?: number | null
    },
  ) => Promise<void>
  remove: (id: string) => Promise<void>
}


interface Span {
  start: number
  end: number
  kind: 'cite' | 'hl' | 'auto' | 'term'
  marker?: string
  annotation?: Annotation
  /** 这条标注原本画在另一侧，这里是同步过来的对应片段 */
  mirror?: boolean
  term?: string
  highlight?: ReadingHighlight
}

/**
 * 把原文/译文切成互不重叠的片段：引用编号优先，其次用户高亮、自动重点，最后术语。
 * 同一条标注如果记录了另一侧片段，也会画在那一侧（原文高亮自动同步到译文）。
 * 重叠时保留优先级高的那个，避免嵌套 <mark> 造成布局错乱。
 */
function buildSpans(
  text: string,
  source: 'en' | 'zh',
  annotations: Annotation[],
  highlights: ReadingHighlight[],
  terms: Record<string, string>,
): Span[] {
  const spans: Span[] = []

  const citeRe = new RegExp(CITE_RE.source, 'g')
  for (const m of text.matchAll(citeRe)) {
    if (m.index == null) continue
    spans.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: 'cite',
      marker: m[0],
    })
  }

  // 同一条标注在每一侧只画一次：数据里若出现重复条目（旧数据合并、重复提交），
  // 会出现两个 <span class="cm"> 叠在同一段文字上，视觉上就是两层下划线。
  const seen = new Set<string>()

  for (const annotation of annotations) {
    let start: number
    let end: number
    let quote: string
    let mirror = false
    if (annotation.source === source) {
      start = annotation.start
      end = annotation.end
      quote = annotation.quote
    } else if (annotation.pair && annotation.pair.source === source) {
      start = annotation.pair.start
      end = annotation.pair.end
      quote = annotation.pair.quote
      mirror = true
    } else {
      continue
    }
    const sideKey = `${annotation.id}:${mirror ? 'pair' : 'own'}`
    if (seen.has(sideKey)) continue
    seen.add(sideKey)
    // 重新解析或重译后偏移可能失配：按原文片段重新定位，找不到就不画
    if (text.slice(start, end) !== quote) {
      const found = quote ? text.indexOf(quote) : -1
      if (found < 0) continue
      start = found
      end = found + quote.length
    }
    if (end > start) spans.push({ start, end, kind: 'hl', annotation, mirror })
  }

  for (const highlight of highlights) {
    const quote = source === 'en' ? highlight.quote_en : highlight.quote_zh
    let start = source === 'en' ? highlight.start : highlight.zh_start
    let end = source === 'en' ? highlight.end : highlight.zh_end
    if (text.slice(start, end) !== quote) {
      const found = quote ? text.indexOf(quote) : -1
      if (found < 0) continue
      start = found
      end = found + quote.length
    }
    if (end > start) spans.push({ start, end, kind: 'auto', highlight })
  }

  const entries = Object.entries(terms ?? {})
    .filter(([zh]) => zh.length >= 2)
    .sort((a, b) => b[0].length - a[0].length)
  for (const [zh, en] of entries) {
    let from = 0
    for (;;) {
      const at = text.indexOf(zh, from)
      if (at < 0) break
      spans.push({ start: at, end: at + zh.length, kind: 'term', term: en })
      from = at + zh.length
    }
  }

  const priority = { cite: 0, hl: 1, auto: 2, term: 3 } as const
  spans.sort((a, b) => a.start - b.start || priority[a.kind] - priority[b.kind])
  const kept: Span[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start < cursor) continue
    kept.push(span)
    cursor = span.end
  }
  return kept
}

/** 正文行内公式：优先 KaTeX，规则无法重建时显示解析器裁的小图。 */
function InlineMathNode({ item }: { item: InlineMath }) {
  // 裁图缺失/404 时不能留破图或方框：退回公式原文（清洗掉无字形字符）。
  const [imgFailed, setImgFailed] = useState(false)
  const sourceText = stripUnrenderable(item.source ?? '')
  if (item.image_path && !imgFailed) {
    return (
      <img
        className="inline-math-img"
        src={mediaUrl(item.image_path)}
        alt={sourceText}
        loading="lazy"
        onError={() => setImgFailed(true)}
      />
    )
  }
  if (!item.latex) {
    return sourceText ? <span className="inline-math">{sourceText}</span> : null
  }
  const html = renderMathHtml(item.latex)
  if (!html) {
    return sourceText ? <span className="inline-math">{sourceText}</span> : null
  }
  return (
    <span
      className="inline-math"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

interface RichProps {
  text: string
  source: 'en' | 'zh'
  annotations: Annotation[]
  highlights?: ReadingHighlight[]
  terms?: Record<string, string>
  inlineMath?: InlineMath[]
  className: string
  onCite?: (marker: string, rect: DOMRect, el: HTMLElement) => void
  onAnnotationClick?: (annotation: Annotation, rect: DOMRect) => void
  /** 双击正文里的高亮/批注：切到左侧批注栏并定位到这一条 */
  onAnnotationOpen?: (annotation: Annotation) => void
  /** 双击自动阅读重点：切到左侧「阅读重点」并定位到该条 */
  onHighlightOpen?: (highlight: ReadingHighlight) => void
}

/** 正文段落：把引用编号、用户高亮、自动重点、术语标进同一段文本。 */
export function RichText({
  text: rawText,
  source,
  annotations,
  highlights = [],
  terms = {},
  inlineMath = [],
  className,
  onCite,
  onAnnotationClick,
  onAnnotationOpen,
  onHighlightOpen,
}: RichProps) {
  // 历史 blocks.json 的目录条目里残留点线引导符；行内公式按字符偏移渲染，
  // 只有没有公式时才能安全裁剪文本。
  // 私用区/替换符/方框占位没有字形（前端画成「□」），统一换成等长空格：
  // 既不再出现方框，又不会改动标注与公式的字符偏移。
  const text = blankUnrenderable(
    source === 'zh' || inlineMath.length === 0 ? stripDotLeaders(rawText) : rawText,
  )
  // 后端 inline_math 的 start/end 按 Unicode 码点计数；JS 的 slice 按
  // UTF-16 code unit 计数。𝐡/𝐮/𝑘/𝑙 这类数学字母是 surrogate pair（占 2 个
  // unit），不转换会把公式插进 respectively / concatenation 中间。
  // 译文侧（zh）的区间由 zhInlineMath 用 JS indexOf 生成，已是 UTF-16，不再转。
  const toUtf16 = (cp: number) => {
    let units = 0
    let points = 0
    for (const ch of rawText) {
      if (points >= cp) break
      units += ch.length
      points += 1
    }
    return units
  }
  const normalizedInlineMath =
    source === 'en'
      ? inlineMath.map((m) => ({
          ...m,
          start: toUtf16(m.start),
          end: toUtf16(m.end),
        }))
      : inlineMath
  const formulas = normalizedInlineMath
    .filter((m) => (m.latex || m.image_path) && m.start >= 0 && m.end > m.start)
    .sort((a, b) => a.start - b.start)
  const spans = buildSpans(text, source, annotations, highlights, terms).filter(
    (span) => !formulas.some((m) => span.start < m.end && span.end > m.start),
  )
  const nodes: ReactNode[] = []
  let cursor = 0

  // 输出一段普通文本，遇到行内公式时换成 KaTeX / 小图。
  // 与公式重叠的批注/高亮在上面已经过滤掉，所以这里不会切开一个公式。
  const renderWithMath = (from: number, to: number): ReactNode[] => {
    const out: ReactNode[] = []
    let pos = from
    for (const m of formulas) {
      if (m.end <= pos) continue
      if (m.start >= to) break
      if (m.start > pos) {
        out.push(<span key={`t${pos}`}>{text.slice(pos, m.start)}</span>)
      }
      const start = Math.max(m.start, from)
      const end = Math.min(m.end, to)
      if (start === m.start && end === m.end) {
        out.push(<InlineMathNode key={`m${m.start}`} item={m} />)
      } else if (end > start) {
        out.push(<span key={`t${start}`}>{text.slice(start, end)}</span>)
      }
      pos = end
    }
    if (pos < to) out.push(<span key={`t${pos}`}>{text.slice(pos, to)}</span>)
    return out
  }
  // 悬停稍等一下再开预览，划词或快速划过整段时不会频繁弹层
  const hoverTimer = useRef<number | undefined>(undefined)
  // 单击编辑框延迟打开：双击时由 onOpen 取消，避免切到批注栏后正文下方又弹一个编辑框
  const clickTimer = useRef<number | undefined>(undefined)
  const pendingClick = useRef<{ annotation: Annotation; rect: DOMRect } | null>(null)
  const cancelHover = () => {
    if (hoverTimer.current) {
      window.clearTimeout(hoverTimer.current)
      hoverTimer.current = undefined
    }
  }
  useEffect(() => {
    return () => {
      cancelHover()
      if (clickTimer.current) window.clearTimeout(clickTimer.current)
    }
  }, [])

  for (const span of spans) {
    if (span.start > cursor) {
      nodes.push(...renderWithMath(cursor, span.start))
    }
    if (span.kind === 'cite') {
      const marker = span.marker ?? ''
      nodes.push(
        <button
          key={`c${span.start}`}
          type="button"
          className="cite-mark"
          title="查看这条引用"
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={(e) => {
            if (!onCite) return
            const el = e.currentTarget
            cancelHover()
            hoverTimer.current = window.setTimeout(() => {
              hoverTimer.current = undefined
              onCite(marker, el.getBoundingClientRect(), el)
            }, 260)
          }}
          onMouseLeave={cancelHover}
          onClick={(e) => {
            e.stopPropagation()
            cancelHover()
            onCite?.(marker, e.currentTarget.getBoundingClientRect(), e.currentTarget)
          }}
        >
          {text.slice(span.start, span.end)}
        </button>,
      )
    } else if (span.kind === 'hl' && span.annotation) {
      const annotation = span.annotation
      const spanText = text.slice(span.start, span.end)
      const isComment = annotation.kind === 'comment'
      const isWavy = isComment && annotation.line_style === 'wavy'
      const isMirror = Boolean(span.mirror)
      const ownLabel = annotation.source === 'en' ? '原文' : '译文'
      const title = isMirror
        ? `${ownLabel}上的${isComment ? '批注' : '荧光笔'}，这里是同步对应内容`
        : annotation.note || (isComment ? '点击编辑这条批注' : '点击编辑这条高亮')
      const onPick = (e: ReactMouseEvent<HTMLElement>) => {
        e.stopPropagation()
        // 双击的第二下不再开编辑框，交给 onDoubleClick 切到批注栏
        if (e.detail > 1) return
        pendingClick.current = {
          annotation,
          rect: (e.target as HTMLElement).getBoundingClientRect(),
        }
        if (clickTimer.current) window.clearTimeout(clickTimer.current)
        clickTimer.current = window.setTimeout(() => {
          clickTimer.current = undefined
          const pending = pendingClick.current
          pendingClick.current = null
          if (pending) onAnnotationClick?.(pending.annotation, pending.rect)
        }, 200)
      }
      const onOpen = (e: ReactMouseEvent<HTMLElement>) => {
        e.stopPropagation()
        // 双击：取消待打开的编辑框，只让左侧批注栏定位到这一条
        if (clickTimer.current) {
          window.clearTimeout(clickTimer.current)
          clickTimer.current = undefined
        }
        pendingClick.current = null
        onAnnotationOpen?.(annotation)
      }
      nodes.push(
        isComment ? (
          <span
            key={`h${span.start}`}
            className={`cm cm-${annotation.color}${isWavy ? ' cm-wavy' : ''}${isMirror ? ' cm-pair' : ''}`}
            data-aid={annotation.id}
            data-pair={isMirror ? '1' : undefined}
            title={title}
            onClick={onPick}
            onDoubleClick={onOpen}
          >
            {spanText}
          </span>
        ) : (
          <mark
            key={`h${span.start}`}
            className={`hl hl-${annotation.color}${isMirror ? ' hl-pair' : ''}`}
            data-aid={annotation.id}
            data-pair={isMirror ? '1' : undefined}
            title={title}
            onClick={onPick}
            onDoubleClick={onOpen}
          >
            {spanText}
          </mark>
        ),
      )
    } else if (span.kind === 'auto' && span.highlight) {
      const highlight = span.highlight
      const category = highlight.category
      nodes.push(
        <mark
          key={`a${span.start}`}
          className={`auto-hl auto-${category}`}
          data-hid={highlight.id}
          title={`自动标记：${HIGHLIGHT_LABELS[category]}（双击查看阅读重点）`}
          onDoubleClick={(e) => {
            e.stopPropagation()
            onHighlightOpen?.(highlight)
          }}
        >
          {text.slice(span.start, span.end)}
        </mark>,
      )
    } else {
      nodes.push(
        <mark key={`m${span.start}`} className="term-hl" title={span.term}>
          {text.slice(span.start, span.end)}
        </mark>,
      )
    }
    cursor = span.end
  }
  if (cursor < text.length) nodes.push(...renderWithMath(cursor, text.length))

  return (
    <p className={className} data-text-source={source}>
      {nodes}
    </p>
  )
}

/**
 * 阅读页整体按 120% 缩放（`html { zoom }`）。
 *
 * `getBoundingClientRect()` 返回的是缩放后的视觉坐标，而 `position: fixed` 的
 * left/top 是布局坐标（渲染时还会乘一次 zoom）。两者直接混用会让浮层按缩放比
 * 向右下漂：1.2 缩放下选区中心偏 132px 是常态，越靠右下偏得越多。
 */
export function uiZoom(): number {
  if (typeof window === 'undefined') return 1
  const value = Number(getComputedStyle(document.documentElement).zoom)
  return Number.isFinite(value) && value > 0 ? value : 1
}

/** 视觉坐标（getBoundingClientRect）→ 布局坐标，供 fixed 浮层定位使用。 */
export function layoutRect(rect: DOMRect, zoom = uiZoom()): DOMRect {
  if (zoom === 1) return rect
  const left = rect.left / zoom
  const top = rect.top / zoom
  const width = rect.width / zoom
  const height = rect.height / zoom
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height }),
  } as DOMRect
}

function clampPosition(value: number, min: number, max: number): number {
  if (max < min) return Math.max(0, max)
  return Math.min(Math.max(value, min), max)
}

/** 可交互/可选中区域不参与拖动，避免抢掉点击、输入与复制译文。 */
const DRAG_IGNORE = 'button, a, input, textarea, select, .hl-translate-text, .hl-translate-resize'

/**
 * 浮层拖动：与划词工具条同一套规则（4px 阈值、zoom 换算、视口钳制、拖完抑制 click）。
 *
 * 翻译卡片与笔记编辑框默认贴在选区/工具条旁，只有用户真正按住拖动后才改用拖拽位置；
 * `resetKey` 变化（换选区、换标注）时回到自动定位，避免沿用上一次的位置。
 */
function useFloatDrag(
  base: { left: number; top: number; width: number },
  resetKey?: string,
  options?: {
    /** 固定到 PDF 内容时：left/top 是文档坐标，随页面滚动，不钳制在视口内 */
    documentMode?: boolean
    onDragEnd?: (pos: { left: number; top: number }) => void
  },
) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: base.width, height: 0 })
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const documentMode = Boolean(options?.documentMode)

  // 卡片高度会随内容变化（骨架 → 译文、译文长短、textarea 拉伸），用实测值做边界钳制
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const next = { width: el.offsetWidth, height: el.offsetHeight }
    setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next))
  })

  useEffect(() => {
    setDragPos(null)
    setDragging(false)
  }, [resetKey])

  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    baseLeft: number
    baseTop: number
    moved: boolean
  } | null>(null)
  const posRef = useRef<{ left: number; top: number } | null>(null)
  const suppressClick = useRef(false)

  const zoom = uiZoom()
  const pad = VIEWPORT_PAD / zoom
  const width = size.width || base.width
  const height = size.height
  const left = dragPos?.left ?? base.left
  const top = dragPos?.top ?? base.top
  posRef.current = { left, top }
  // 钉在内容上时卡片属于文档流，不应被视口边界钳制；拖动范围交给页面本身
  const maxLeft = documentMode
    ? Number.MAX_SAFE_INTEGER
    : Math.max(pad, window.innerWidth / zoom - width - pad)
  const maxTop = documentMode
    ? Number.MAX_SAFE_INTEGER
    : Math.max(pad, window.innerHeight / zoom - height - pad)

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest(DRAG_IGNORE)) return
    // 非交互区按下时阻止文本选区；点击仍会正常补发，不受影响
    event.preventDefault()
    suppressClick.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseLeft: left,
      baseTop: top,
      moved: false,
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = (event.clientX - drag.startX) / zoom
    const dy = (event.clientY - drag.startY) / zoom
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    if (!drag.moved) {
      drag.moved = true
      suppressClick.current = true
      setDragging(true)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 指针已失效时忽略，下一次 move 会继续拖动
      }
    }
    setDragPos({
      left: clampPosition(drag.baseLeft + dx, pad, maxLeft),
      top: clampPosition(drag.baseTop + dy, pad, maxTop),
    })
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const final = posRef.current
    if (final) options?.onDragEnd?.(final)
  }

  // 拖拽结束浏览器会补发 click，不能让它落到「复制译文 / 保存」等按钮上
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  return {
    ref,
    dragging,
    left,
    top,
    setDragPos,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onClickCapture,
    },
  }
}

interface TranslateState {
  status: 'idle' | 'loading' | 'done' | 'error'
  /** 本机流式翻译时已到达的部分译文 */
  partial?: string
  value?: string
  message?: string
}

/** 固定后的划词翻译卡片：由阅读视图持有，脱离选区/工具条生命周期，可多张并存。 */
export interface PinnedTranslate {
  id: string
  value: string
  target: string
  /** 固定时的卡片位置与宽度（布局坐标，视口基准；宽度为缩放前基准值） */
  left: number
  top: number
  width: number
  /** 用户调整过高度时的基准高度（缩放前） */
  height?: number
}

const TOOLBAR_HEIGHT = 38
const FLOAT_GAP = 10
const VIEWPORT_PAD = 12

/** 阅读页的真实滚动容器：PDF 模式是 `.pdf-view`，重排视图是 `.main-scroll`。
 *  划词浮层与它们在 DOM 上不同层，只向上找 parentElement 会漏掉。
 *  双栏时 `document.querySelector` 只能拿到第一栏，须按选区位置定位到所属那一栏。 */
function findScrollContainer(
  node: HTMLElement | null,
  point?: { x: number; y: number },
): HTMLElement | null {
  const scrollable = (el: HTMLElement | null) => {
    if (!el) return false
    const style = window.getComputedStyle(el)
    return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight
  }
  if (point) {
    const under = document.elementFromPoint(point.x, point.y)
    const pane = under?.closest<HTMLElement>('.pdf-view, .main-scroll') ?? null
    if (scrollable(pane)) return pane
  }
  for (const selector of ['.pdf-view', '.main-scroll']) {
    const candidate = document.querySelector<HTMLElement>(selector)
    if (scrollable(candidate)) return candidate
  }
  let current = node?.parentElement ?? null
  while (current) {
    const style = window.getComputedStyle(current)
    if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) {
      return current
    }
    current = current.parentElement
  }
  return null
}

/** 划词后浮在选区上方的工具条：荧光笔 / 划线 / 波浪线 / 翻译，有提问入口时再多一个「提问」。
 *  划线与波浪线都属于批注（kind = comment），只是线型不同。 */
export function SelectionToolbar({
  rect,
  text,
  onPick,
  onComment,
  onCopy,
  onAsk,
  onPinCard,
  pageZoom = 1,
  onClose,
}: {
  rect: DOMRect
  /** 选中的原文；有值时提供划词翻译 */
  text?: string
  onPick: (color: AnnotationColor) => void
  onComment: (color: AnnotationColor, lineStyle: AnnotationLineStyle) => void
  onCopy?: () => void
  /** 把选中的文字作为引用带到左侧问答面板 */
  onAsk?: () => void
  /** 固定翻译卡片：卡片交给视图层保存，工具条随即收起，可继续选下一段 */
  onPinCard?: (card: Omit<PinnedTranslate, 'id'>) => void
  /** 当前 PDF 页面放大倍率：翻译卡片整体尺寸随之缩放 */
  pageZoom?: number
  onClose: () => void
}) {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      // 翻译卡片属于同一个浮层，点它内部不关闭
      if (!target.closest('.hl-toolbar, .hl-translate')) onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [onClose])

  const [hlColor, setHlColor] = useState(() => lastAnnotationColor('highlight'))
  const [cmColor, setCmColor] = useState(() => lastAnnotationColor('comment'))
  const [translation, setTranslation] = useState<TranslateState>({ status: 'idle' })
  const targetName = langLabel(loadTargetLang())

  useEffect(() => {
    if (translation.status === 'idle') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTranslation({ status: 'idle' })
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [translation.status, onClose])

  const apply = (
    kind: 'highlight' | 'comment',
    color: AnnotationColor,
    lineStyle: AnnotationLineStyle = 'underline',
  ) => {
    rememberAnnotationColor(kind, color)
    if (kind === 'highlight') {
      setHlColor(color)
      onPick(color)
    } else {
      setCmColor(color)
      onComment(color, lineStyle)
    }
  }

  /** 本机模型通道：手机壳/离线时逐段回填，交互与整篇翻译一致。 */
  const translateLocally = async (source: string, lang: string) => {
    const cfg = readyModel(loadModelSettings(), 'answer')
    if (!cfg) throw new Error('还没有配置回答模型。请到「设置 → 模型」填写模型与 API Key 后再试。')
    let acc = ''
    const full = await streamLocalChat({
      config: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model },
      messages: [
        {
          role: 'system' as const,
          content:
            `你是学术论文翻译专家，把用户选中的文字翻译成${langLabel(lang)}。` +
            '只输出译文正文，不要解释、不要加引号或 Markdown 代码块。' +
            '数学公式、引用编号与 URL 请原样保留，不要改写。',
        },
        { role: 'user' as const, content: stripDotLeaders(source) },
      ],
      temperature: 0.2,
      maxTokens: 1200,
      onDelta: (delta) => {
        acc += delta
        setTranslation({ status: 'loading', partial: acc })
      },
    })
    const value = stripDotLeaders(full).trim()
    if (!value) throw new Error('模型没有返回译文')
    setTranslation({ status: 'done', value })
  }

  const translate = async () => {
    const source = text?.trim()
    if (!source) return
    setTranslation({ status: 'loading' })
    const cfg = readyModel(loadModelSettings(), 'answer')
    if (!cfg) {
      setTranslation({
        status: 'error',
        message: '还没有配置回答模型。请到「设置 → 模型」填写模型与 API Key 后再试。',
      })
      return
    }
    const lang = loadTargetLang()
    try {
      const online = await serverReachable()
      if (online) {
        try {
          const result = await translateText(source, toPayload(cfg), lang)
          setTranslation({ status: 'done', value: result.translation })
          return
        } catch (err) {
          // 服务端翻译失败但本机通道可用时再兜底一次
          if (!canRunLocally()) throw err
        }
      } else if (!canRunLocally()) {
        throw new Error('连不上本地服务，请确认服务已启动后重试。')
      }
      await translateLocally(source, lang)
    } catch (err) {
      const message = err instanceof Error ? err.message : '翻译失败，请稍后重试'
      setTranslation({ status: 'error', message })
    }
  }

  const toolbarRef = useRef<HTMLDivElement>(null)
  const [toolbarWidth, setToolbarWidth] = useState(0)
  // 按钮数量会随选区变化（翻译/提问按需出现），宽度必须量实际元素，
  // 用常量估算会让工具条偏离选区中心。
  useLayoutEffect(() => {
    const el = toolbarRef.current
    if (!el) return
    const next = el.offsetWidth
    setToolbarWidth((prev) => (prev === next ? prev : next))
  })
  const width = toolbarWidth
  const zoom = uiZoom()
  // 选区 rect 是视觉坐标，先换算回布局坐标，否则 fixed 浮层会按 zoom 偏向右下
  const anchorRect = layoutRect(rect, zoom)

  const pad = VIEWPORT_PAD / zoom

  const baseLeft = clampPosition(
    anchorRect.left + anchorRect.width / 2 - width / 2,
    pad,
    window.innerWidth / zoom - width - pad,
  )
  const below = anchorRect.bottom + FLOAT_GAP / zoom
  const maxTop = window.innerHeight / zoom - TOOLBAR_HEIGHT - pad
  const baseTop =
    below <= maxTop
      ? below
      : clampPosition(
          anchorRect.top - TOOLBAR_HEIGHT - FLOAT_GAP / zoom,
          pad,
          maxTop,
        )

  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  // 同一段落里连续划词时组件不会卸载：上一次拖到别处的位置必须跟着新选区失效，
  // 否则新工具条仍停在上次的右下角，看起来像「每次都飘到很远的地方」。
  const rectKey = `${rect.left}:${rect.top}:${rect.width}:${rect.height}`
  useEffect(() => {
    setDragPos(null)
    setDragging(false)
    // 同一实例复用到新选区时，旧译文不能跟着新选区继续显示
    setTranslation({ status: 'idle' })
  }, [rectKey, text])

  // 选区浮层只属于当前视口：页面一开始滚动就收起工具条，
  // 已固定的卡片由视图层单独保留，不随这一下消失。
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const scroller = findScrollContainer(toolbarRef.current, {
      x: rect.left + 4,
      y: rect.top + 4,
    })
    if (!scroller) return
    const start = scroller.scrollTop
    const onScroll = () => {
      if (Math.abs(scroller.scrollTop - start) > 24) closeRef.current()
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [])
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    baseLeft: number
    baseTop: number
    moved: boolean
  } | null>(null)
  const suppressClick = useRef(false)
  const left = dragPos?.left ?? baseLeft
  const top = dragPos?.top ?? baseTop

  const onDragStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    // 色板里点颜色不进入拖拽
    if (target.closest('.hl-tool-palette, .hl-dot')) return
    suppressClick.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseLeft: left,
      baseTop: top,
      moved: false,
    }
    // 这里不能立刻 setPointerCapture：捕获会把后续 click 重定向到工具条容器，
    // 按钮就收不到点击。等真正拖动（超过阈值）时再捕获。
  }

  const onDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    // 鼠标位移是视觉像素，换算回 zoom 前的布局像素
    const dx = (event.clientX - drag.startX) / zoom
    const dy = (event.clientY - drag.startY) / zoom
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    if (!drag.moved) {
      drag.moved = true
      suppressClick.current = true
      setDragging(true)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 指针已失效时忽略，拖动仍会随下一次 move 继续
      }
    }
    setDragPos({
      left: clampPosition(
        drag.baseLeft + dx,
        pad,
        window.innerWidth / zoom - width - pad,
      ),
      top: clampPosition(drag.baseTop + dy, pad, maxTop),
    })
  }

  const onDragEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  // 拖拽结束会补发一次 click，不能让它落到某个按钮上误建标注
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <>
      {(
      <div
        ref={toolbarRef}
        className={`hl-toolbar${dragging ? ' is-dragging' : ''}`}
        style={{ left, top }}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
        onClickCapture={onClickCapture}
      >
        <ToolAction
          icon={<IconHighlighter />}
          label="荧光笔"
          color={hlColor}
          onUse={() => apply('highlight', hlColor)}
          onChoose={(color) => apply('highlight', color)}
        />
        <ToolAction
          icon={<IconUnderline />}
          label="划线批注"
          color={cmColor}
          onUse={() => apply('comment', cmColor, 'underline')}
          onChoose={(color) => apply('comment', color, 'underline')}
        />
        <ToolAction
          icon={<IconWavy />}
          label="波浪线批注"
          color={cmColor}
          onUse={() => apply('comment', cmColor, 'wavy')}
          onChoose={(color) => apply('comment', color, 'wavy')}
        />
        {onCopy && (
          <button type="button" className="hl-tool-btn" title="复制选中的文字" aria-label="复制选中的文字" onClick={onCopy}>
            <IconCopy />
          </button>
        )}
        {text && (
          <button
            type="button"
            className="hl-tool-btn hl-translate-btn"
            title="翻译选中的文字"
            aria-label="翻译选中的文字"
            onClick={() => void translate()}
          >
            <IconTranslate />
          </button>
        )}
        {onAsk && (
          <button
            type="button"
            className="hl-tool-btn hl-ask-btn"
            title="就选中的这段文字提问"
            aria-label="就选中的这段文字提问"
            onClick={onAsk}
          >
            <IconChat />
          </button>
        )}
      </div>
      )}
      {translation.status !== 'idle' && (
        <TranslateCard
          anchor={{ left, top, width }}
          state={translation}
          target={targetName}
          resetKey={rectKey}
          pinned={false}
          pageZoom={pageZoom}
          onPin={
            onPinCard
              ? (pos) => {
                  onPinCard({
                    value: translation.value ?? '',
                    target: targetName,
                    left: pos.left,
                    top: pos.top,
                    width: pos.width,
                    height: pos.height,
                  })
                  // 固定即把卡片交给视图层：当前工具条收起，可直接划下一段
                  setTranslation({ status: 'idle' })
                  onClose()
                }
              : undefined
          }
          onClose={() => {
            setTranslation({ status: 'idle' })
            onClose()
          }}
          onRetry={() => void translate()}
        />
      )}
    </>
  )
}

export type PdfMarkTool = 'highlight' | 'underline' | 'wavy'
/** 自由绘制类工具：矩形框选、荧光笔涂抹、激光笔、手写笔、橡皮。 */
export type PdfDrawTool = 'rect' | 'marker' | 'laser' | 'pen' | 'eraser'
/** 划词标注工具（非手型）。 */
export type PdfAnnotTool = PdfMarkTool | PdfDrawTool
export type PdfTool = 'hand' | PdfAnnotTool

export function isPdfDrawTool(tool: PdfTool | null | undefined): tool is PdfDrawTool {
  return (
    tool === 'rect' ||
    tool === 'marker' ||
    tool === 'laser' ||
    tool === 'pen' ||
    tool === 'eraser'
  )
}

/**
 * 荧光笔 / 手写笔这类「画笔」产生的笔迹统一用该 block_id 存。
 * 笔迹照常持久化并渲染在页面上，但不进入批注栏 / 审阅列表、不参与文本配对；
 * 激光笔则完全不落数据。用于区分「画笔涂鸦」与真正的划词批注。
 */
export const DRAW_STROKE_BLOCK_ID = '__draw_stroke__'

export function isDrawStrokeAnnotation(a: { block_id?: string | null }): boolean {
  return a.block_id === DRAW_STROKE_BLOCK_ID
}

export function isPdfTextTool(tool: PdfTool | null | undefined): tool is PdfMarkTool {
  return tool === 'highlight' || tool === 'underline' || tool === 'wavy'
}

/** 工具对应的图标（顶栏工具条与右键浮层共用）。 */
export function PdfToolIcon({ tool }: { tool: PdfTool }) {
  if (tool === 'hand') return <IconHand />
  if (tool === 'highlight') return <IconHighlightText />
  if (tool === 'underline') return <IconUnderline />
  if (tool === 'wavy') return <IconWavy />
  if (tool === 'rect') return <IconRect />
  if (tool === 'marker') return <IconHighlighter />
  if (tool === 'laser') return <IconLaser />
  if (tool === 'eraser') return <IconEraser />
  return <IconPen />
}

const PDF_TOOLS: { key: PdfTool; label: string }[] = [
  { key: 'hand', label: '浏览：按住页面拖动平移' },
  { key: 'highlight', label: '高亮：选中文字直接完成高亮' },
  { key: 'underline', label: '下划线批注：选中文字直接添加下划线' },
  { key: 'wavy', label: '波浪线批注：选中文字直接添加波浪线' },
  { key: 'rect', label: '矩形选中：拖出矩形区域高亮' },
  { key: 'marker', label: '荧光笔：按住鼠标或数位笔圈点勾画（半透明荧光）' },
  { key: 'laser', label: '激光笔：按住鼠标或数位笔临时指示（随后淡出）' },
  { key: 'pen', label: '手写笔：按住鼠标或数位笔自由勾画' },
  { key: 'eraser', label: '橡皮：擦掉荧光笔涂抹与手写笔迹' },
]

/**
 * PDF 页右键工具条（类似常见 PDF 阅读器）。
 *
 * 只负责选工具：手型工具交给外层切换平移；高亮 / 下划线 / 波浪线进入
 * 「标注模式」，之后在页面上选中文字就直接落标注，不再弹划词浮层。
 */
export function PdfToolPalette({
  point,
  activeTool,
  onPick,
  onClose,
}: {
  /** 右键时的视口坐标（getBoundingClientRect 坐标系） */
  point: { x: number; y: number }
  activeTool: PdfTool | null
  onPick: (tool: PdfTool) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const next = el.offsetWidth
    setWidth((prev) => (prev === next ? prev : next))
  })

  const zoom = uiZoom()
  const pad = VIEWPORT_PAD / zoom
  const left = clampPosition(
    point.x / zoom - width / 2,
    pad,
    Math.max(pad, window.innerWidth / zoom - width - pad),
  )
  const below = point.y / zoom + 8 / zoom
  const maxTop = window.innerHeight / zoom - TOOLBAR_HEIGHT - pad
  const top =
    below <= maxTop
      ? below
      : clampPosition(
          point.y / zoom - TOOLBAR_HEIGHT - 8 / zoom,
          pad,
          Math.max(pad, maxTop),
        )

  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (!target.closest('.pdf-tool-palette')) closeRef.current()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    const scroller = findScrollContainer(ref.current, { x: point.x, y: point.y })
    if (!scroller) return
    const start = scroller.scrollTop
    const onScroll = () => {
      if (Math.abs(scroller.scrollTop - start) > 24) closeRef.current()
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [point.x, point.y])

  const hlColor = lastAnnotationColor('highlight')
  const cmColor = lastAnnotationColor('comment')

  return (
    <div
      ref={ref}
      className="hl-toolbar pdf-tool-palette"
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {PDF_TOOLS.map((tool) => {
        const active = activeTool === tool.key
        const color =
          tool.key === 'highlight' || tool.key === 'rect' || tool.key === 'marker'
            ? hlColor
            : tool.key === 'hand' || tool.key === 'laser' || tool.key === 'eraser'
              ? null
              : cmColor
        return (
          <button
            key={tool.key}
            type="button"
            className="hl-tool-btn pdf-tool-btn"
            data-active={active}
            aria-pressed={active}
            title={tool.label}
            aria-label={tool.label}
            onClick={() => onPick(tool.key)}
          >
            <PdfToolIcon tool={tool.key} />
            {color && <span className={`hl-tool-current hl-${color}`} aria-hidden />}
          </button>
        )
      })}
    </div>
  )
}

/**
 * PDF 阅读顶部的标注工具条：图标切换鼠标状态。
 *
 * 顺序对齐用户习惯：浏览（手型）/ 下划线 / 波浪线 / 矩形 / 高亮 / 荧光笔 / 激光笔 / 手写笔 / 橡皮。
 * 点已激活的工具再次点击可退出标注模式，回到普通文本选择；橡皮右侧的小箭头展开
 * 「像素橡皮 / 笔画橡皮」与橡皮大小设置。
 */
export function PdfAnnotToolbar({
  activeTool,
  pan,
  onPick,
}: {
  /** 当前标注工具（不含手型） */
  activeTool: PdfAnnotTool | null
  /** 手型工具（浏览/平移）是否激活 */
  pan: boolean
  onPick: (tool: PdfTool) => void
}) {
  const ORDER: PdfTool[] = [
    'hand',
    'underline',
    'wavy',
    'rect',
    'highlight',
    'marker',
    'laser',
    'pen',
    'eraser',
  ]
  const LABEL: Record<PdfTool, string> = {
    hand: '浏览：按住页面拖动平移',
    underline: '下划线',
    wavy: '波浪线',
    rect: '矩形选中',
    highlight: '高亮',
    marker: '荧光笔',
    laser: '激光笔',
    pen: '手写笔',
    eraser: '橡皮：擦掉荧光笔涂抹与手写笔迹',
  }
  const [eraserOpen, setEraserOpen] = useState(false)
  const [eraser, setEraser] = useState(eraserPrefs)
  // 窄屏时把整条标注工具收进「标注」按钮的浮层里（宽屏 CSS 会忽略此状态直接平铺）
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])
  const updateEraser = (next: { mode?: EraserMode; size?: number }) => {
    const merged = {
      mode: next.mode ?? eraser.mode,
      size: next.size ?? eraser.size,
    }
    setEraser(merged)
    rememberEraserPrefs(merged)
  }
  // 展开设置面板时顺带激活橡皮，减少一次点击
  const toggleEraserPanel = () => {
    if (activeTool !== 'eraser') onPick('eraser')
    setEraserOpen((prev) => !prev)
  }
  const currentTool: PdfTool = pan ? 'hand' : (activeTool ?? 'hand')
  return (
    <div
      ref={rootRef}
      className="pdf-annot-toolbar"
      data-open={open}
      role="toolbar"
      aria-label="标注工具"
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <button
        type="button"
        className="pdf-annot-trigger"
        data-active={open}
        aria-expanded={open}
        title="标注工具"
        aria-label="标注工具"
        onClick={() => setOpen((v) => !v)}
      >
        <PdfToolIcon tool={currentTool} />
        <IconChevronDown />
      </button>
      <div className="pdf-annot-items">
      {ORDER.map((tool) => {
        const active = tool === 'hand' ? pan : activeTool === tool
        if (tool !== 'eraser') {
          return (
            <button
              key={tool}
              type="button"
              className="pdf-annot-tool-btn"
              data-active={active}
              aria-pressed={active}
              title={LABEL[tool]}
              aria-label={LABEL[tool]}
              onClick={() => { onPick(tool); setOpen(false) }}
            >
              <PdfToolIcon tool={tool} />
            </button>
          )
        }
        return (
          <span key={tool} className="pdf-eraser-tool">
            <button
              type="button"
              className="pdf-annot-tool-btn"
              data-active={active}
              aria-pressed={active}
              title={LABEL[tool]}
              aria-label={LABEL[tool]}
              onClick={() => { onPick(tool); setOpen(false) }}
            >
              <PdfToolIcon tool={tool} />
            </button>
            <button
              type="button"
              className="pdf-annot-tool-btn pdf-eraser-caret"
              data-active={eraserOpen}
              aria-expanded={eraserOpen}
              title="橡皮设置：像素/笔画与大小"
              aria-label="橡皮设置"
              onClick={toggleEraserPanel}
            >
              <IconChevronDown />
            </button>
            {eraserOpen && (
              <div className="pdf-eraser-panel" role="dialog" aria-label="橡皮设置">
                <div className="pdf-eraser-row">
                  <span className="pdf-eraser-label">模式</span>
                  <div className="pdf-eraser-seg" role="group" aria-label="橡皮模式">
                    <button
                      type="button"
                      data-active={eraser.mode === 'pixel'}
                      onClick={() => updateEraser({ mode: 'pixel' })}
                    >
                      像素橡皮
                    </button>
                    <button
                      type="button"
                      data-active={eraser.mode === 'stroke'}
                      onClick={() => updateEraser({ mode: 'stroke' })}
                    >
                      笔画橡皮
                    </button>
                  </div>
                </div>
                <div className="pdf-eraser-row">
                  <span className="pdf-eraser-label">大小</span>
                  <input
                    type="range"
                    min={ERASER_SIZE_MIN}
                    max={ERASER_SIZE_MAX}
                    step={1}
                    value={eraser.size}
                    aria-label="橡皮大小"
                    onChange={(event) => updateEraser({ size: Number(event.target.value) })}
                  />
                  <span className="pdf-eraser-size">{eraser.size}px</span>
                </div>
              </div>
            )}
          </span>
        )
      })}
      </div>
    </div>
  )
}

/** 划词翻译结果卡片：统一浅底 + 细线；可折叠成小告示牌、可调整大小，并随 PDF 缩放。 */
export function TranslateCard({
  anchor,
  fixedPosition,
  state,
  target,
  resetKey,
  pinned,
  pageZoom = 1,
  onPin,
  onTogglePin,
  onClose,
  onRetry,
}: {
  /** 工具条当前所在位置：卡片默认贴在工具条下方，工具条拖动后跟随 */
  anchor: { left: number; top: number; width: number }
  /** 已固定卡片由视图层指定位置（固定瞬间的卡片基准坐标） */
  fixedPosition?: { left: number; top: number; width: number; height?: number }
  state: TranslateState
  target: string
  /** 选区变化时丢弃手动拖到的位置 */
  resetKey?: string
  /** 固定到 PDF 内容：卡片停在此处，随页面滚动上移；不再自动消失 */
  pinned: boolean
  /** 当前 PDF 页面放大倍率：卡片整体尺寸随之缩放 */
  pageZoom?: number
  /** 非固定卡片：点击图钉交给视图层保存（宽度/高度为缩放前基准值） */
  onPin?: (pos: { left: number; top: number; width: number; height?: number }) => void
  /** 已固定卡片取消固定 */
  onTogglePin?: (next: boolean) => void
  onClose: () => void
  onRetry?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  // 用户拖右下角调整过的尺寸；存的是「缩放前」的基准值，论文放大缩小时按比例跟随
  const [customSize, setCustomSize] = useState<{ width: number; height?: number } | null>(null)
  const [resizing, setResizing] = useState(false)
  const resizeRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startWidth: number
    startHeight: number
  } | null>(null)

  const zoom = uiZoom()
  const pageScale = Number.isFinite(pageZoom)
    ? Math.min(2.2, Math.max(1, pageZoom))
    : 1
  const pad = VIEWPORT_PAD / zoom
  const viewportWidth = window.innerWidth / zoom
  const viewportHeight = window.innerHeight / zoom
  const maxWidth = Math.max(208, viewportWidth - pad * 2)
  const baseWidth =
    customSize?.width ?? fixedPosition?.width ?? Math.min(328, maxWidth)
  const width = collapsed
    ? Math.min(46 * pageScale, maxWidth)
    : Math.max(208, Math.min(baseWidth * pageScale, maxWidth))
  const baseHeight = customSize?.height ?? fixedPosition?.height
  const height =
    collapsed || !baseHeight
      ? undefined
      : Math.max(120, Math.min(baseHeight * pageScale, viewportHeight - pad * 2))
  // 标题/操作区约占 96px，其余留给译文；高度不定时沿用旧的最大高度口径
  const textMaxHeight = height
    ? Math.max(56, height - 96)
    : Math.max(120, 220 * pageScale)

  const left = clampPosition(
    anchor.left + (anchor.width - width) / 2,
    pad,
    Math.max(pad, viewportWidth - width - pad),
  )
  // 成果卡片高度随内容变化，这里用保守估计决定放下方还是翻到上方
  const estimated = collapsed
    ? 46 * pageScale
    : (state.status === 'done' ? 240 : 140) * pageScale
  const below = anchor.top + TOOLBAR_HEIGHT + FLOAT_GAP / zoom
  const maxTop = viewportHeight - estimated - pad
  const top =
    below <= maxTop
      ? below
      : clampPosition(
          anchor.top - estimated - FLOAT_GAP / zoom,
          pad,
          Math.max(pad, maxTop),
        )

  const [pinBase, setPinBase] = useState<{ left: number; top: number } | null>(null)
  const [scrollShift, setScrollShift] = useState(0)
  const pinRef = useRef<{ top: number; scroll: number; scroller: HTMLElement | null } | null>(null)

  const base = fixedPosition
    ? { left: fixedPosition.left, top: fixedPosition.top, width }
    : pinned && pinBase
      ? { ...pinBase, width }
      : { left, top, width }
  const drag = useFloatDrag(base, pinned ? `pinned:${resetKey ?? ''}` : resetKey, {
    onDragEnd: (pos) => {
      if (!pinned) return
      setPinBase({ left: pos.left, top: pos.top })
      const scroller = pinRef.current?.scroller ?? null
      if (scroller) pinRef.current = { top: pos.top, scroll: scroller.scrollTop, scroller }
      setScrollShift(0)
    },
  })

  // 换新选区时回到展开态；用户调过的尺寸继续沿用，避免每段译文都要重调
  useEffect(() => {
    setCollapsed(false)
  }, [resetKey])

  // 阅读页的滚动发生在 `.main-scroll` 内部，不是 window。固定后监听真实
  // 滚动容器，按滚动量把卡片往上推，视觉上就与 PDF 正文一起滑动。
  useEffect(() => {
    if (!pinned) {
      setScrollShift(0)
      return
    }
    const scroller = pinRef.current?.scroller ?? findScrollContainer(drag.ref.current)
    if (!scroller) return
    if (!pinRef.current) {
      pinRef.current = { top: drag.top, scroll: scroller.scrollTop, scroller }
    }
    const onScroll = () => {
      const baseInfo = pinRef.current
      if (!baseInfo) return
      setScrollShift(scroller.scrollTop - baseInfo.scroll)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [pinned, zoom, drag.ref, drag.top])

  const togglePin = () => {
    if (pinned) {
      setPinBase(null)
      pinRef.current = null
      setScrollShift(0)
      onTogglePin?.(false)
      return
    }
    // 未固定卡片：把当前位置交给视图层，由那边重新挂载固定卡片，
    // 当前工具条随即收起，新选区可以继续翻译。宽度/高度传缩放前基准值。
    onPin?.({ left: drag.left, top: drag.top, width: baseWidth, height: baseHeight })
  }

  /** 右下角拖拽调整大小：存基准值，论文缩放时按同一比例跟随 */
  const onResizeStart = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || collapsed) return
    event.preventDefault()
    event.stopPropagation()
    const el = drag.ref.current
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: customSize?.width ?? baseWidth,
      startHeight: customSize?.height ?? (el ? el.offsetHeight / pageScale : 180),
    }
    setResizing(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 指针已失效时忽略，仍可继续用 move 调整
    }
  }

  const onResizeMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const current = resizeRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = (event.clientX - current.startX) / zoom / pageScale
    const dy = (event.clientY - current.startY) / zoom / pageScale
    const nextWidth = clampPosition(
      current.startWidth + dx,
      208 / pageScale,
      maxWidth / pageScale,
    )
    const nextHeight = clampPosition(
      current.startHeight + dy,
      120 / pageScale,
      (viewportHeight - pad * 2) / pageScale,
    )
    setCustomSize({ width: nextWidth, height: nextHeight })
  }

  const onResizeEnd = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (resizeRef.current?.pointerId !== event.pointerId) return
    resizeRef.current = null
    setResizing(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const copy = async () => {
    const value = state.value
    if (state.status !== 'done' || !value) return
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value)
      } else {
        const area = document.createElement('textarea')
        area.value = value
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    } catch {
      // 复制失败不打断阅读，用户仍可手动选中译文
    }
  }

  const renderedTop = drag.top - (pinned ? scrollShift : 0)
  // 折叠或随缩放变宽后，非固定卡片的左边界要重新收进视口
  const shownLeft = pinned
    ? drag.left
    : clampPosition(drag.left, pad, Math.max(pad, viewportWidth - width - pad))
  const cardStyle = {
    left: shownLeft,
    top: renderedTop,
    width,
    height,
    fontSize: `${13 * pageScale}px`,
    '--hl-zoom': pageScale,
    '--hl-text-max': `${textMaxHeight}px`,
  } as CSSProperties

  if (collapsed) {
    return (
      <div
        ref={drag.ref}
        className={`hl-translate is-collapsed${pinned ? ' is-pinned' : ''}`}
        style={cardStyle}
        onMouseDown={(e) => e.stopPropagation()}
        {...drag.handlers}
      >
        <span
          className="hl-translate-badge"
          role="button"
          tabIndex={0}
          title={`展开翻译（${target}）`}
          aria-label="展开翻译"
          onClick={() => setCollapsed(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            setCollapsed(false)
          }}
        >
          <IconTranslate />
        </span>
      </div>
    )
  }

  return (
    <div
      ref={drag.ref}
      className={`hl-translate${drag.dragging ? ' is-dragging' : ''}${
        resizing ? ' is-resizing' : ''
      }${pinned ? ' is-pinned' : ''}`}
      style={cardStyle}
      onMouseDown={(e) => e.stopPropagation()}
      {...drag.handlers}
    >
      <div className="hl-translate-head">
        <span className="hl-translate-lang">EN → {target}</span>
        <span className="hl-translate-head-actions">
          <button
            type="button"
            className="icon-btn hl-translate-collapse"
            title="收起为小告示牌"
            aria-label="收起翻译卡片"
            onClick={() => setCollapsed(true)}
          >
            <IconChevronDown />
          </button>
          {!pinned && onPin && state.status === 'done' && (
            <button
              type="button"
              className="icon-btn hl-translate-pin"
              title="固定到 PDF 内容（随页面滚动）"
              aria-label="固定翻译卡片"
              aria-pressed={false}
              onClick={togglePin}
            >
              <IconPin />
            </button>
          )}
          <button type="button" className="icon-btn" title="关闭翻译" onClick={onClose}>
            ×
          </button>
        </span>
      </div>

      {state.status === 'loading' && !state.partial && (
        <div className="hl-translate-skeleton" aria-label="正在翻译">
          <span />
          <span />
          <span />
        </div>
      )}
      {state.status === 'loading' && state.partial && (
        <p className="hl-translate-text">
          {state.partial}
          <span className="hl-translate-caret" aria-hidden />
        </p>
      )}
      {state.status === 'done' && (
        <p className="hl-translate-text hl-translate-math">
          <MathText
            text={normalizeMath(state.value ?? '')}
            renderText={(text) => <span className="hl-translate-plain">{text}</span>}
          />
        </p>
      )}
      {state.status === 'error' && (
        <p className="hl-translate-error">
          {state.message}
          <button type="button" className="link-btn" onClick={onRetry}>
            重试
          </button>
        </p>
      )}

      {state.status === 'done' && (
        <div className="hl-translate-actions">
          <span className="hl-translate-note">划词翻译</span>
          <button type="button" className="link-btn" onClick={() => void copy()}>
            {copied ? '已复制' : '复制译文'}
          </button>
        </div>
      )}

      <span
        className={`hl-translate-resize${resizing ? ' is-resizing' : ''}`}
        role="separator"
        aria-label="调整翻译卡片大小"
        title="拖动调整卡片大小"
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        onPointerCancel={onResizeEnd}
      />
    </div>
  )
}

/** 单个工具：图标按钮直接使用上次颜色，悬停/聚焦时下方展开四个色点。 */
function ToolAction({
  icon,
  label,
  color,
  onUse,
  onChoose,
}: {
  icon: ReactNode
  label: string
  color: AnnotationColor
  onUse: () => void
  onChoose: (color: AnnotationColor) => void
}) {
  const colorLabel = HL_COLORS.find((c) => c.key === color)?.label ?? ''
  return (
    <div className="hl-tool">
      <button
        type="button"
        className="hl-tool-btn"
        title={`${label}：直接点击用上次颜色（${colorLabel}），悬停可选色`}
        aria-label={label}
        onClick={onUse}
      >
        {icon}
        <span className={`hl-tool-current hl-${color}`} aria-hidden />
      </button>
      <div className="hl-tool-palette" role="menu" aria-label={`${label}颜色`}>
        {HL_COLORS.map((c) => (
          <button
            key={c.key}
            type="button"
            className={`hl-dot hl-${c.key}`}
            data-active={c.key === color}
            title={c.label}
            aria-label={`${label} ${c.label}`}
            onClick={() => onChoose(c.key)}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * 点击已有批注 / 荧光笔时弹出的操作小组件：
 * 翻译 / 复制 / 注释 / 样式 / 链接或网址 / 删除。
 *
 * 与划词工具条同一套浮层定位与拖拽；翻译卡片、备注编辑、链接输入都在工具条旁展开。
 */
export function AnnotationToolbar({
  annotation,
  rect,
  pageZoom = 1,
  actions,
  onClose,
}: {
  annotation: Annotation
  rect: DOMRect
  pageZoom?: number
  actions: AnnotationActions
  onClose: () => void
}) {
  const isComment = annotation.kind === 'comment'
  const [translation, setTranslation] = useState<TranslateState>({ status: 'idle' })
  const [noteOpen, setNoteOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const [linkTab, setLinkTab] = useState<'url' | 'page'>('url')
  const [linkUrl, setLinkUrl] = useState(annotation.url ?? '')
  const [linkPage, setLinkPage] = useState(
    annotation.link_page ? String(annotation.link_page) : '',
  )
  const [note, setNote] = useState(annotation.note)
  const [color, setColor] = useState<AnnotationColor>(annotation.color)
  const [lineStyle, setLineStyle] = useState<AnnotationLineStyle>(
    annotation.line_style ?? 'underline',
  )
  const [copied, setCopied] = useState(false)
  const targetName = langLabel(loadTargetLang())

  const barRef = useRef<HTMLDivElement>(null)
  const [barWidth, setBarWidth] = useState(0)
  useLayoutEffect(() => {
    const el = barRef.current
    if (!el) return
    const next = el.offsetWidth
    setBarWidth((prev) => (prev === next ? prev : next))
  })

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('.hl-ann-toolbar, .hl-ann-note, .hl-link-panel, .hl-translate')) {
        return
      }
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [onClose])

  const zoom = uiZoom()
  const anchorRect = layoutRect(rect, zoom)
  const pad = VIEWPORT_PAD / zoom
  const width = barWidth || 210
  const baseLeft = clampPosition(
    anchorRect.left + anchorRect.width / 2 - width / 2,
    pad,
    window.innerWidth / zoom - width - pad,
  )
  const below = anchorRect.bottom + FLOAT_GAP / zoom
  const maxTop = window.innerHeight / zoom - TOOLBAR_HEIGHT - pad
  const baseTop =
    below <= maxTop
      ? below
      : clampPosition(anchorRect.top - TOOLBAR_HEIGHT - FLOAT_GAP / zoom, pad, maxTop)
  const drag = useFloatDrag(
    { left: baseLeft, top: baseTop, width },
    `${annotation.id}:${rect.left}:${rect.top}`,
  )
  const panelTop = clampPosition(
    drag.top + TOOLBAR_HEIGHT + 8 / zoom,
    pad,
    window.innerHeight / zoom - 40,
  )
  const panelLeft = clampPosition(
    drag.left,
    pad,
    window.innerWidth / zoom - Math.min(320, window.innerWidth / zoom - pad * 2) - pad,
  )

  const chooseColor = async (next: AnnotationColor) => {
    if (next === color) return
    setColor(next)
    rememberAnnotationColor(annotation.kind === 'ink' ? 'comment' : annotation.kind, next)
    await actions.update(annotation.id, { color: next })
    setStyleOpen(false)
  }

  const chooseLine = async (next: AnnotationLineStyle) => {
    if (next === lineStyle) return
    setLineStyle(next)
    await actions.update(annotation.id, { line_style: next })
  }

  const saveNote = async () => {
    await actions.update(annotation.id, { note })
    setNoteOpen(false)
  }

  const saveLink = async () => {
    if (linkTab === 'url') {
      const value = linkUrl.trim()
      await actions.update(annotation.id, { url: value || null, link_page: null })
    } else {
      const page = Number(linkPage)
      if (!Number.isFinite(page) || page < 1) return
      await actions.update(annotation.id, { link_page: Math.floor(page), url: null })
    }
    setLinkOpen(false)
  }

  const remove = async () => {
    await actions.remove(annotation.id)
    onClose()
  }

  const copyQuote = async () => {
    try {
      await navigator.clipboard.writeText(annotation.quote)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // 剪贴板不可用时静默忽略
    }
  }

  /** 本机模型通道：手机壳 / 离线时逐段回填。 */
  const translateLocally = async (source: string, lang: string) => {
    const cfg = readyModel(loadModelSettings(), 'answer')
    if (!cfg) throw new Error('还没有配置回答模型。请到「设置 → 模型」填写模型与 API Key 后再试。')
    let acc = ''
    const full = await streamLocalChat({
      config: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model },
      messages: [
        {
          role: 'system' as const,
          content:
            `你是学术论文翻译专家，把用户选中的文字翻译成${langLabel(lang)}。` +
            '只输出译文正文，不要解释、不要加引号或 Markdown 代码块。' +
            '数学公式、引用编号与 URL 请原样保留，不要改写。',
        },
        { role: 'user' as const, content: stripDotLeaders(source) },
      ],
      temperature: 0.2,
      maxTokens: 1200,
      onDelta: (delta) => {
        acc += delta
        setTranslation({ status: 'loading', partial: acc })
      },
    })
    const value = stripDotLeaders(full).trim()
    if (!value) throw new Error('模型没有返回译文')
    setTranslation({ status: 'done', value })
  }

  const translate = async () => {
    const source = annotation.quote?.trim()
    if (!source) return
    setTranslation({ status: 'loading' })
    const cfg = readyModel(loadModelSettings(), 'answer')
    if (!cfg) {
      setTranslation({
        status: 'error',
        message: '还没有配置回答模型。请到「设置 → 模型」填写模型与 API Key 后再试。',
      })
      return
    }
    const lang = loadTargetLang()
    try {
      const online = await serverReachable()
      if (online) {
        try {
          const result = await translateText(source, toPayload(cfg), lang)
          setTranslation({ status: 'done', value: result.translation })
          return
        } catch (err) {
          if (!canRunLocally()) throw err
        }
      } else if (!canRunLocally()) {
        throw new Error('连不上本地服务，请确认服务已启动后重试。')
      }
      await translateLocally(source, lang)
    } catch (err) {
      const message = err instanceof Error ? err.message : '翻译失败，请稍后重试'
      setTranslation({ status: 'error', message })
    }
  }

  return (
    <>
      <div
        ref={barRef}
        className={`hl-toolbar hl-ann-toolbar${drag.dragging ? ' is-dragging' : ''}`}
        style={{ left: drag.left, top: drag.top }}
        {...drag.handlers}
      >
        <button
          type="button"
          className="hl-tool-btn hl-translate-btn"
          title="翻译此批注"
          aria-label="翻译"
          onClick={() => void translate()}
        >
          <IconTranslate />
        </button>
        <button
          type="button"
          className="hl-tool-btn"
          title="复制原文"
          aria-label="复制"
          onClick={() => void copyQuote()}
        >
          {copied ? <IconCheck /> : <IconCopy />}
        </button>
        <button
          type="button"
          className="hl-tool-btn"
          data-active={noteOpen}
          title="注释"
          aria-label="注释"
          onClick={() => {
            setLinkOpen(false)
            setNoteOpen((v) => !v)
          }}
        >
          <IconComment />
        </button>
        <div className="hl-tool">
          <button
            type="button"
            className="hl-tool-btn"
            data-active={styleOpen}
            title="样式：颜色"
            aria-label="样式"
            onClick={() => {
              setNoteOpen(false)
              setLinkOpen(false)
              setStyleOpen((v) => !v)
            }}
          >
            <IconHighlighter />
            <span className={`hl-tool-current hl-${color}`} aria-hidden />
          </button>
          <div
            className="hl-tool-palette"
            data-open={styleOpen || undefined}
            role="menu"
            aria-label="标注颜色"
          >
            {HL_COLORS.map((c) => (
              <button
                key={c.key}
                type="button"
                className={`hl-dot hl-${c.key}`}
                data-active={c.key === color}
                title={c.label}
                aria-label={`颜色 ${c.label}`}
                onClick={() => void chooseColor(c.key)}
              />
            ))}
          </div>
        </div>
        <button
          type="button"
          className="hl-tool-btn"
          data-active={linkOpen}
          title="链接或网址"
          aria-label="链接或网址"
          onClick={() => {
            setNoteOpen(false)
            setLinkOpen((v) => !v)
          }}
        >
          <IconExternalLink />
        </button>
        <button
          type="button"
          className="hl-tool-btn hl-ann-danger"
          title="删除"
          aria-label="删除"
          onClick={() => void remove()}
        >
          <IconTrash />
        </button>
      </div>

      {noteOpen && (
        <div
          className="hl-editor hl-ann-note"
          style={{ left: panelLeft, top: panelTop }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="hl-editor-head">
            <span className="hl-editor-kind">{isComment ? '批注' : '荧光笔'}</span>
            <span className="hl-editor-quote" title={annotation.quote}>
              “{annotation.quote}”
            </span>
          </div>
          {isComment && (
            <div className="hl-editor-lines" role="group" aria-label="批注线型">
              <button
                type="button"
                className="hl-line-option"
                data-active={lineStyle === 'underline'}
                title="下划线批注"
                onClick={() => void chooseLine('underline')}
              >
                <IconUnderline />
                <span>划线</span>
              </button>
              <button
                type="button"
                className="hl-line-option"
                data-active={lineStyle === 'wavy'}
                title="波浪线批注"
                onClick={() => void chooseLine('wavy')}
              >
                <IconWavy />
                <span>波浪线</span>
              </button>
            </div>
          )}
          <textarea
            className="hl-editor-note"
            value={note}
            autoFocus
            placeholder={isComment ? '写下你的批注…' : '写点笔记…（可不填）'}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
          />
          <div className="hl-editor-actions">
            <button type="button" className="link-btn danger" onClick={() => void remove()}>
              删除
            </button>
            <button
              type="button"
              className="btn small primary"
              onClick={() => void saveNote()}
            >
              保存
            </button>
          </div>
        </div>
      )}

      {linkOpen && (
        <div className="hl-link-panel" style={{ left: panelLeft, top: panelTop }}>
          <div className="hl-link-tabs">
            <button type="button" data-active={linkTab === 'url'} onClick={() => setLinkTab('url')}>
              网址
            </button>
            <button type="button" data-active={linkTab === 'page'} onClick={() => setLinkTab('page')}>
              页
            </button>
          </div>
          {linkTab === 'url' ? (
            <div className="hl-link-row">
              <input
                value={linkUrl}
                placeholder="输入您想要链接的URL"
                onChange={(e) => setLinkUrl(e.target.value)}
              />
              <button type="button" className="btn small primary" onClick={() => void saveLink()}>
                链接
              </button>
            </div>
          ) : (
            <div className="hl-link-row">
              <input
                type="number"
                min={1}
                value={linkPage}
                placeholder="输入页码"
                onChange={(e) => setLinkPage(e.target.value)}
              />
              <button type="button" className="btn small primary" onClick={() => void saveLink()}>
                链接
              </button>
            </div>
          )}
        </div>
      )}

      {translation.status !== 'idle' && (
        <TranslateCard
          anchor={{ left: drag.left, top: drag.top, width }}
          state={translation}
          target={targetName}
          resetKey={annotation.id}
          pinned={false}
          pageZoom={pageZoom}
          onClose={() => setTranslation({ status: 'idle' })}
          onRetry={() => void translate()}
        />
      )}
    </>
  )
}

/**
 * 右键命中已有笔记/批注时的专用菜单（不再弹工具条）。
 *
 * 只提供：颜色选择、批注、删除、翻译、手型。位置跟随右键点并做视口避让。
 */
export function AnnotationContextMenu({
  annotation,
  point,
  actions,
  onPickHand,
  onClose,
}: {
  annotation: Annotation
  /** 右键时的视口坐标（clientX / clientY） */
  point: { x: number; y: number }
  actions: AnnotationActions
  onPickHand: () => void
  onClose: () => void
}) {
  const [color, setColor] = useState<AnnotationColor>(annotation.color)
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState(annotation.note)
  const [translation, setTranslation] = useState<TranslateState>({ status: 'idle' })

  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const width = el.offsetWidth
    const height = el.offsetHeight
    setSize((prev) =>
      prev.width === width && prev.height === height ? prev : { width, height },
    )
  })

  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('.pdf-annot-ctx')) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const zoom = uiZoom()
  const pad = VIEWPORT_PAD / zoom
  const width = size.width || 236
  const height = size.height || 190
  const left = clampPosition(
    point.x / zoom,
    pad,
    Math.max(pad, window.innerWidth / zoom - width - pad),
  )
  const top = clampPosition(
    point.y / zoom,
    pad,
    Math.max(pad, window.innerHeight / zoom - height - pad),
  )

  const kindLabel =
    annotation.kind === 'comment' ? '批注' : annotation.kind === 'ink' ? '手写' : '荧光笔'

  const chooseColor = async (next: AnnotationColor) => {
    if (next === color) return
    setColor(next)
    await actions.update(annotation.id, { color: next })
  }

  const saveNote = async () => {
    await actions.update(annotation.id, { note })
    setNoteOpen(false)
  }

  const remove = async () => {
    await actions.remove(annotation.id)
    onClose()
  }

  const translateLocally = async (source: string, lang: string) => {
    const cfg = readyModel(loadModelSettings(), 'answer')
    if (!cfg) throw new Error('还没有配置回答模型。请到「设置 → 模型」填写模型与 API Key 后再试。')
    let acc = ''
    const full = await streamLocalChat({
      config: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model },
      messages: [
        {
          role: 'system' as const,
          content:
            `你是学术论文翻译专家，把用户选中的文字翻译成${langLabel(lang)}。` +
            '只输出译文正文，不要解释、不要加引号或 Markdown 代码块。' +
            '数学公式、引用编号与 URL 请原样保留，不要改写。',
        },
        { role: 'user' as const, content: stripDotLeaders(source) },
      ],
      temperature: 0.2,
      maxTokens: 1200,
      onDelta: (delta) => {
        acc += delta
        setTranslation({ status: 'loading', partial: acc })
      },
    })
    const value = stripDotLeaders(full).trim()
    if (!value) throw new Error('模型没有返回译文')
    setTranslation({ status: 'done', value })
  }

  const translate = async () => {
    const source = annotation.quote?.trim()
    if (!source) {
      setTranslation({ status: 'error', message: '这条笔记没有可翻译的文字' })
      return
    }
    setTranslation({ status: 'loading' })
    const cfg = readyModel(loadModelSettings(), 'answer')
    if (!cfg) {
      setTranslation({
        status: 'error',
        message: '还没有配置回答模型。请到「设置 → 模型」填写模型与 API Key 后再试。',
      })
      return
    }
    const lang = loadTargetLang()
    try {
      const online = await serverReachable()
      if (online) {
        try {
          const result = await translateText(source, toPayload(cfg), lang)
          setTranslation({ status: 'done', value: result.translation })
          return
        } catch (err) {
          if (!canRunLocally()) throw err
        }
      } else if (!canRunLocally()) {
        throw new Error('连不上本地服务，请确认服务已启动后重试。')
      }
      await translateLocally(source, lang)
    } catch (err) {
      const message = err instanceof Error ? err.message : '翻译失败，请稍后重试'
      setTranslation({ status: 'error', message })
    }
  }

  return (
    <div
      ref={ref}
      className="pdf-annot-ctx"
      role="menu"
      aria-label="笔记操作"
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <div className="pdf-annot-ctx-head">
        <span className={`hl-dot hl-${color}`} aria-hidden />
        <span className="pdf-annot-ctx-kind">{kindLabel}</span>
        <span className="pdf-annot-ctx-quote" title={annotation.quote}>
          “{annotation.quote}”
        </span>
      </div>

      {noteOpen ? (
        <div className="pdf-annot-ctx-note">
          <textarea
            value={note}
            autoFocus
            rows={3}
            placeholder="写下你的批注…"
            onChange={(event) => setNote(event.target.value)}
            onClick={(event) => event.stopPropagation()}
          />
          <div className="pdf-annot-ctx-note-actions">
            <button type="button" className="link-btn" onClick={() => setNoteOpen(false)}>
              取消
            </button>
            <button type="button" className="btn small primary" onClick={() => void saveNote()}>
              保存
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pdf-annot-ctx-colors" role="group" aria-label="颜色选择">
            {HL_COLORS.map((c) => (
              <button
                key={c.key}
                type="button"
                className={`hl-dot hl-${c.key}`}
                data-active={c.key === color}
                title={`颜色 ${c.label}`}
                aria-label={`颜色 ${c.label}`}
                onClick={() => void chooseColor(c.key)}
              />
            ))}
          </div>
          <div className="pdf-annot-ctx-items">
            <button type="button" className="pdf-annot-ctx-item" onClick={() => setNoteOpen(true)}>
              <IconComment />
              <span>批注</span>
            </button>
            <button type="button" className="pdf-annot-ctx-item" onClick={() => void translate()}>
              <IconTranslate />
              <span>翻译</span>
            </button>
            <button
              type="button"
              className="pdf-annot-ctx-item"
              onClick={() => {
                onPickHand()
                onClose()
              }}
            >
              <IconHand />
              <span>手型</span>
            </button>
            <button
              type="button"
              className="pdf-annot-ctx-item is-danger"
              onClick={() => void remove()}
            >
              <IconTrash />
              <span>删除</span>
            </button>
          </div>
        </>
      )}

      {translation.status !== 'idle' && (
        <div className={`pdf-annot-ctx-translation is-${translation.status}`}>
          {translation.status === 'loading' && (translation.partial || '翻译中…')}
          {translation.status === 'done' && translation.value}
          {translation.status === 'error' && translation.message}
        </div>
      )}
    </div>
  )
}

/** 点击已有高亮/批注：改颜色、写内容或删除。 */
export function AnnotationPopover({
  annotation,
  rect,
  autoFocus = true,
  onSave,
  onDelete,
  onClose,
}: {
  annotation: Annotation
  rect: DOMRect
  /** 新建标注时自动聚焦输入；单击已有标注查看时不抢焦点 */
  autoFocus?: boolean
  onSave: (patch: {
    color: AnnotationColor
    note: string
    line_style?: AnnotationLineStyle | null
  }) => void
  onDelete: () => void
  onClose: () => void
}) {
  const [color, setColor] = useState<AnnotationColor>(annotation.color)
  const [note, setNote] = useState(annotation.note)
  const [lineStyle, setLineStyle] = useState<AnnotationLineStyle>(
    annotation.line_style ?? 'underline',
  )
  const isComment = annotation.kind === 'comment'

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('.hl-editor')) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [onClose])

  const zoom = uiZoom()
  const anchorRect = layoutRect(rect, zoom)
  const width = Math.min(300, window.innerWidth / zoom - (VIEWPORT_PAD * 2) / zoom)
  const pad = VIEWPORT_PAD / zoom
  const left = clampPosition(
    anchorRect.left + anchorRect.width / 2 - width / 2,
    pad,
    window.innerWidth / zoom - width - pad,
  )
  const top = clampPosition(
    anchorRect.bottom + 8 / zoom,
    pad,
    window.innerHeight / zoom - 220 - pad,
  )

  const drag = useFloatDrag(
    { left, top, width },
    `${annotation.id}:${rect.left}:${rect.top}:${rect.width}:${rect.height}`,
  )

  return (
    <div
      ref={drag.ref}
      className={`hl-editor${drag.dragging ? ' is-dragging' : ''}`}
      style={{ left: drag.left, top: drag.top, width }}
      onMouseDown={(e) => e.stopPropagation()}
      {...drag.handlers}
    >
      <div className="hl-editor-head">
        <span className="hl-editor-kind">{isComment ? '批注' : '荧光笔'}</span>
        <span className="hl-editor-quote" title={annotation.quote}>
          “{annotation.quote}”
        </span>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          title={isComment ? '关闭' : '关闭（荧光笔保留）'}
        >
          ×
        </button>
      </div>
      <div className="hl-editor-colors">
        {HL_COLORS.map((c) => (
          <button
            key={c.key}
            type="button"
            className={`hl-dot hl-${c.key}`}
            data-active={color === c.key}
            title={c.label}
            onClick={() => setColor(c.key)}
          />
        ))}
      </div>
      {isComment && (
        <div className="hl-editor-lines" role="group" aria-label="批注线型">
          <button
            type="button"
            className="hl-line-option"
            data-active={lineStyle === 'underline'}
            title="下划线批注"
            onClick={() => setLineStyle('underline')}
          >
            <IconUnderline />
            <span>划线</span>
          </button>
          <button
            type="button"
            className="hl-line-option"
            data-active={lineStyle === 'wavy'}
            title="波浪线批注"
            onClick={() => setLineStyle('wavy')}
          >
            <IconWavy />
            <span>波浪线</span>
          </button>
        </div>
      )}
      <textarea
        className="hl-editor-note"
        value={note}
        autoFocus={autoFocus}
        placeholder={
          isComment ? '写下你的批注…' : '写点笔记…（可不填，直接关闭也保留荧光笔）'
        }
        onChange={(e) => setNote(e.target.value)}
        rows={3}
      />
      <div className="hl-editor-actions">
        <button type="button" className="link-btn danger" onClick={onDelete}>
          删除
        </button>
        <button
          type="button"
          className="btn small primary"
          onClick={() => onSave({ color, note, line_style: isComment ? lineStyle : null })}
        >
          保存
        </button>
      </div>
    </div>
  )
}
