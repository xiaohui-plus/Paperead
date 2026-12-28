import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import type { Block, ReaderContextItem, ReaderQuoteDraft, ViewMode } from '../types'
import type { RenderBlock } from '../lib/blocks'
import {
  getProvenance,
  type Annotation,
  type AnnotationColor,
  type AnnotationKind,
  type AnnotationLineStyle,
  type ProvenanceCitation,
  type ProvenanceResult,
  type ReadingHighlight,
} from '../lib/library'
import {
  AnnotationPopover,
  AnnotationToolbar,
  RichText,
  SelectionToolbar,
  TranslateCard,
  hasCitation,
  layoutRect,
  uiZoom,
  type AnnotationActions,
  type PdfTool,
  isPdfTextTool,
  type PinnedTranslate,
} from './Annotations'
import { matchMarkers, markerMatches } from '../lib/citationMark'
import { OriginalMedia } from './OriginalMedia'
import { ReflowTable } from './ReflowTable'
import { mediaUrl } from '../lib/mobile'
import { isTabletWorkspace } from '../lib/tabletWorkspace'
import './reflow-media.css'
import { IconCheck, IconClose, IconCopy, IconPlus } from './icons'
import { configBody, visionModel } from '../lib/settings'
import { mapRangeToOther } from '../lib/align'
import { conservativeEquationTex, mapInlineMathToTranslation, renderMathHtml } from '../lib/math'
import { stripDotLeaders, stripUnrenderable } from '../lib/text'
import { penPrefs } from '../lib/annotationPrefs'
import { FormulaQueue } from '../lib/formulaQueue'

interface Props {
  rb: RenderBlock
  tool?: PdfTool | null
  mode: ViewMode
  terms: Record<string, string>
  /** 整篇是否有任何译文：没有的话不显示骨架条，避免整页都在转圈 */
  hasTranslation: boolean
  translationFailed?: boolean
  onRetryTranslation?: (id: string) => void
  paperId?: string
  annotations?: Annotation[]
  annotationActions?: AnnotationActions
  highlights?: ReadingHighlight[]
  /** 已加入左侧问答附录的 block id */
  attached?: boolean
  formulaActive?: boolean
  formulaConfigured?: boolean
  formulaRevision?: number
  onOpenVisionSettings?: () => void
  onAttachContext?: (item: ReaderContextItem) => void
  /** 划词工具条点「提问」：把选中的这段文字作为引用带到左侧问答面板 */
  onAskQuote?: (quote: ReaderQuoteDraft) => void
  /** 双击正文中的高亮/批注：切到左侧批注栏并定位到该条 */
  onOpenAnnotation?: (annotation: Annotation) => void
  /** 双击自动阅读重点：切到左侧「阅读重点」并定位 */
  onOpenHighlight?: (highlight: ReadingHighlight) => void
}

interface SelectionState {
  source: 'en' | 'zh'
  start: number
  end: number
  quote: string
  rect: DOMRect
}

function BlockViewImpl({
  rb,
  tool = null,
  mode,
  terms,
  hasTranslation,
  translationFailed = false,
  onRetryTranslation,
  paperId,
  annotations = [],
  annotationActions,
  onOpenAnnotation,
  onOpenHighlight,
  highlights = [],
  attached = false,
  formulaActive = true,
  formulaConfigured = false,
  formulaRevision = 0,
  onOpenVisionSettings,
  onAttachContext,
  onAskQuote,
}: Props) {
  const b = rb.block
  const [copied, setCopied] = useState(false)
  const [provOpen, setProvOpen] = useState(false)
  const [prov, setProv] = useState<ProvenanceResult | null>(null)
  const [provBusy, setProvBusy] = useState(false)
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const pendingErase = useRef(new Set<string>())
  const lastMark = useRef<{ key: string; at: number } | null>(null)
  // 已固定的划词翻译卡片可多张并存；固定后脱离选区，继续选下一段不会把它收掉
  const [pinnedTranslations, setPinnedTranslations] = useState<PinnedTranslate[]>([])
  const [editing, setEditing] = useState<{ annotation: Annotation; rect: DOMRect } | null>(null)
  // 单击已有批注/荧光笔：弹出「翻译/复制/注释/样式/链接/删除」小组件
  const [annToolbar, setAnnToolbar] = useState<{
    annotation: Annotation
    rect: DOMRect
  } | null>(null)
  const [citePopup, setCitePopup] = useState<{
    marker: string
    rect: DOMRect
    el: HTMLElement
  } | null>(null)
  const [citeItems, setCiteItems] = useState<ProvenanceResult | null>(null)
  const [citeBusy, setCiteBusy] = useState(false)
  const hasCites = b.kind === 'para' && hasCitation(b.text)
  // 当前点击的引用：只在整段结果里挑这一条；找不到但后端明确标为未解析时给出准确提示
  const citeHits = citePopup && citeItems ? matchMarkers(citeItems.citations, citePopup.marker) : []
  const citeUnresolved = Boolean(
    citePopup &&
      citeItems &&
      citeHits.length === 0 &&
      citeItems.unresolved.some((m) => markerMatches(m, citePopup.marker)),
  )
  const blockAnnotations = annotations
  const blockHighlights = highlights

  const openProvenance = useCallback(async () => {
    setProvOpen(true)
    if (prov || !paperId || provBusy) return
    setProvBusy(true)
    try {
      setProv(await getProvenance(paperId, b.id))
    } catch {
      setProv({ citations: [], unresolved: [], truncated: false })
    } finally {
      setProvBusy(false)
    }
  }, [prov, paperId, provBusy, b.id])

  // 深链 ?prov=b0010 直接打开某段的出处
  useEffect(() => {
    const target = new URLSearchParams(window.location.search).get('prov')
    if (target && target === b.id && b.kind === 'para') void openProvenance()
  }, [b.id, b.kind, openProvenance])

  const openCite = useCallback(
    async (marker: string, rect: DOMRect, el: HTMLElement) => {
      setCitePopup({ marker, rect, el })
      if (prov) {
        setCiteItems(prov)
        return
      }
      if (!paperId) {
        setCiteItems({ citations: [], unresolved: [], truncated: false })
        return
      }
      setCiteBusy(true)
      try {
        const data = await getProvenance(paperId, b.id)
        setProv(data)
        setCiteItems(data)
      } catch {
        setCiteItems({ citations: [], unresolved: [], truncated: false })
      } finally {
        setCiteBusy(false)
      }
    },
    [prov, paperId, b.id],
  )

  useEffect(() => {
    if (isPdfTextTool(tool) || tool === 'eraser') {
      setSelection(null)
      setEditing(null)
      setAnnToolbar(null)
    }
  }, [tool])

  const onParagraphMouseUp = (event: ReactMouseEvent<HTMLDivElement>) => {
    // 双击的第二下用于「跳到批注」，不再触发划词工具条
    if (event.detail > 1 || !paperId) return
    // 点在高亮/引用按钮上时不进入划词流程
    const target = event.target as HTMLElement
    if (target.closest('.cite-mark') || (!isPdfTextTool(tool) && target.closest('[data-aid]'))) return
    if (tool === 'eraser') return
    const paragraph = event.currentTarget

    window.setTimeout(() => {
      if (!paragraph.isConnected || paragraph.closest('[inert]')) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      const startEl =
        range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as HTMLElement)
          : range.startContainer.parentElement
      const para = startEl?.closest<HTMLElement>('p[data-text-source]')
      if (!para || !para.contains(range.endContainer)) return
      if (!para.contains(range.startContainer)) return
      const rect = range.getBoundingClientRect()
      if (!rect.width && !rect.height) return
      const full = readerText(para)
      const start = offsetIn(para, range.startContainer, range.startOffset)
      const end = offsetIn(para, range.endContainer, range.endOffset)
      if (end <= start) return
      const current: SelectionState = {
        source: (para.dataset.textSource as 'en' | 'zh') ?? 'en',
        start,
        end,
        quote: full.slice(start, end),
        rect,
      }
      if (isPdfTextTool(tool) && annotationActions) {
        const key = [tool, current.source, start, end].join(':')
        if (lastMark.current?.key === key && Date.now() - lastMark.current.at < 500) return
        lastMark.current = { key, at: Date.now() }
        void applyHighlight(penPrefs(tool).color, tool === 'highlight' ? 'highlight' : 'comment', tool === 'wavy' ? 'wavy' : 'underline', current, false)
        return
      }
      setSelection(current)
    }, 0)
  }

  const applyHighlight = async (
    color: AnnotationColor,
    kind: AnnotationKind,
    lineStyle: AnnotationLineStyle = 'underline',
    current: SelectionState | null = selection,
    openEditor = true,
  ) => {
    if (!current || !annotationActions) return
    setSelection(null)
    window.getSelection()?.removeAllRanges()
    try {
      // 原文划线时顺手算出译文对应句子，之后译文翻好也能同步着色
      const pair =
        current.source === 'en'
          ? mapRangeToOther(b.text, b.translated ?? '', current.start, current.end, 'en')
          : mapRangeToOther(b.translated ?? '', b.text, current.start, current.end, 'zh')
      const row = await annotationActions.create({
        block_id: b.id,
        source: current.source,
        start: current.start,
        end: current.end,
        quote: current.quote,
        color,
        kind,
        line_style: kind === 'comment' ? lineStyle : null,
        pair,
      })
      // 荧光笔和批注建好后都打开编辑框：用户可以顺手写一句，也可以直接关掉
      if (row && openEditor) {
        setAnnToolbar(null)
        setEditing({ annotation: row, rect: current.rect })
      }
    } catch (err) {
      console.warn('添加标注失败：', err)
    }
  }

  const eraseAnnotation = (annotation: Annotation) => {
    if (!annotationActions || pendingErase.current.has(annotation.id)) return
    pendingErase.current.add(annotation.id)
    setEditing(null)
    setAnnToolbar(null)
    void annotationActions.remove(annotation.id)
      .catch(error => console.warn('擦除文本标注失败：', error))
      .finally(() => pendingErase.current.delete(annotation.id))
  }

  const handleAnnotationClick = (annotation: Annotation, rect: DOMRect) => {
    if (tool === 'eraser') { eraseAnnotation(annotation); return }
    setEditing(null)
    if (isTabletWorkspace() && onOpenAnnotation) { setAnnToolbar(null); onOpenAnnotation(annotation); return }
    setAnnToolbar({ annotation, rect })
  }
  const handleAnnotationOpen = (annotation: Annotation) => {
    if (tool === 'eraser') { eraseAnnotation(annotation); return }
    setEditing(null)
    setAnnToolbar(null)
    onOpenAnnotation?.(annotation)
  }

  const copy = () => {
    navigator.clipboard
      ?.writeText(stripUnrenderable(stripDotLeaders(b.translated || b.text)))
      .then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  if (b.kind === 'heading') {
    const Tag = b.level <= 1 ? 'h2' : b.level === 2 ? 'h3' : 'h4'
    const cls = b.level <= 1 ? 'h h-1' : b.level === 2 ? 'h h-2' : 'h h-3'
    // 目录条目的点线引导符对阅读没有意义，展示前统一去掉；无字形字符
    // （私用区/替换符/方框占位）直接删掉，标题里不会出现「□」。
    const enText = stripUnrenderable(stripDotLeaders(b.text))
    const zhText = stripUnrenderable(stripDotLeaders(b.translated ?? ''))
    if (!enText && !zhText) return null
    // 与正文一致：英文在上、中文在下
    const showEn = (mode !== 'zh' || !zhText) && Boolean(enText)
    const showZh = mode !== 'en' && Boolean(zhText)
    return (
      <Tag id={b.id} data-heading-id={b.id} className={cls}>
        {showEn && <span className="h-en">{enText}</span>}
        {showZh && <span className="h-zh">{zhText}</span>}
      </Tag>
    )
  }

  if (b.kind === 'equation') {
    return (
      <div className="block equation" id={b.id} data-block-id={b.id}>
        <EquationBody
          block={b}
          paperId={paperId}
          active={formulaActive}
          configured={formulaConfigured}
          revision={formulaRevision}
          onOpenSettings={onOpenVisionSettings}
          attached={attached}
          onAttach={onAttachContext}
        />
      </div>
    )
  }

  if (b.kind === 'figure') {
    return (
      <figure className="block figure" id={b.id} data-block-id={b.id}>
        <div className="float-body">
          {onAttachContext && (
            <AttachButton
              attached={attached}
              onClick={() =>
                onAttachContext({
                  id: b.id,
                  blockId: b.id,
                  kind: 'figure',
                  label: floatLabel(b),
                  page: b.page,
                  caption: rb.captionEn || b.caption,
                  imageUrl: mediaUrl(b.image_path) || undefined,
                })
              }
            />
          )}
          <div className="figure-frame">
            <OriginalMedia path={b.image_path} alt={rb.captionEn || "原文插图"} />
          </div>
        </div>
        <Caption zh={rb.captionZh} en={rb.captionEn} />
      </figure>
    )
  }

  // 表格：只当整图切片展示，不做结构提取（数字对齐、合并单元格交给原排版）
  if (b.kind === 'table') {
    return (
      <figure className="block figure" id={b.id} data-block-id={b.id}>
        <div className="float-body">
          {onAttachContext && (
            <AttachButton
              attached={attached}
              onClick={() =>
                onAttachContext({
                  id: b.id,
                  blockId: b.id,
                  kind: 'table',
                  label: floatLabel(b),
                  page: b.page,
                  caption: rb.captionEn || b.caption,
                  imageUrl: mediaUrl(b.image_path) || undefined,
                })
              }
            />
          )}
          <div className="table-frame">
            <ReflowTable html={b.table_html} path={b.image_path} caption={rb.captionEn || b.caption || "原文表格"} />
          </div>
        </div>
        <Caption zh={rb.captionZh} en={rb.captionEn} />
      </figure>
    )
  }

  if (b.kind === 'caption') {
    return (
      <div className="block" id={b.id} data-block-id={b.id}>
        <Caption zh={b.translated} en={b.text} />
      </div>
    )
  }

  if (b.kind === 'keywords') {
    const words = stripUnrenderable(
      b.text.replace(/^keywords?[:：]\s*/i, ''),
    )
      .split(/[;；,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    return (
      <div className="block" id={b.id} data-block-id={b.id}>
        <div className="keywords">
          {words.map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
      </div>
    )
  }

  if (b.kind === 'footnote') {
    return (
      <div className="block" id={b.id}>
        <Caption en={b.text} />
      </div>
    )
  }

  // 正文段落：英文原文在上，中文译文在下（术语 + 高亮 + 引用）
  // 没有译文时不显示骨架条——整篇未翻译时否则会全屏转圈
  const showZh = b.translatable && (Boolean(b.translated) || hasTranslation)
  // 译文里的公式默认只是纯文本；按原文公式片段在译文中的位置映射回来，
  // 用同一份 latex / 裁图渲染，中文里也能显示专业排版的公式。
  const zhInlineMath = mapInlineMathToTranslation(
    b.text,
    b.translated ?? '',
    b.inline_math,
  )
  return (
    <div className="block" id={b.id} data-block-id={b.id} data-block-kind={b.kind}>
      <div className="para" onMouseUp={onParagraphMouseUp}>
        <RichText
          text={b.text}
          source="en"
          annotations={blockAnnotations}
          highlights={blockHighlights}
          inlineMath={b.inline_math}
          className="para-en"
          onCite={openCite}
          onAnnotationClick={handleAnnotationClick}
          onAnnotationOpen={handleAnnotationOpen}
          onHighlightOpen={onOpenHighlight}
        />
        {showZh &&
          (b.translated ? (
            <RichText
              text={b.translated}
              source="zh"
              annotations={blockAnnotations}
              highlights={blockHighlights}
              terms={terms}
              inlineMath={zhInlineMath}
              className="para-zh"
              onCite={openCite}
              onAnnotationClick={handleAnnotationClick}
              onAnnotationOpen={handleAnnotationOpen}
              onHighlightOpen={onOpenHighlight}
            />
          ) : (
            <p className="para-zh">
              {translationFailed ? (
                <span>暂时无法翻译，正在重试。 <button type="button" onClick={() => onRetryTranslation?.(b.id)}>立即重试</button></span>
              ) : <span className="shimmer" />}
            </p>
          ))}
      </div>

      <div className="block-actions">
        <span className="page-chip">P{b.page}</span>
        {hasCites && (
          <button className="icon-btn cite-btn" onClick={openProvenance} title="这段话的出处">
            引
          </button>
        )}
        <button className="icon-btn" onClick={copy} title="复制这一段">
          {copied ? <IconCheck /> : <IconCopy />}
        </button>
      </div>

      {selection && (
        <SelectionToolbar
          rect={selection.rect}
          text={selection.quote}
          onPick={(color) => void applyHighlight(color, 'highlight')}
          onComment={(color, lineStyle) => void applyHighlight(color, 'comment', lineStyle)}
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
                    page: b.page,
                    blockId: b.id,
                    source: current.source,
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
          fixedPosition={{ left: card.left, top: card.top, width: card.width }}
          state={{ status: 'done', value: card.value }}
          target={card.target}
          resetKey={card.id}
          pinned
          onClose={() =>
            setPinnedTranslations((prev) => prev.filter((item) => item.id !== card.id))
          }
        />
      ))}

      {editing && annotationActions && (
        <AnnotationPopover
          annotation={editing.annotation}
          rect={editing.rect}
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
          actions={annotationActions}
          onClose={() => setAnnToolbar(null)}
        />
      )}

      {citePopup && (
        <CitePopover
          marker={citePopup.marker}
          anchor={citePopup.el}
          initialRect={citePopup.rect}
          loading={citeBusy}
          citations={citeHits}
          unresolved={citeUnresolved}
          onClose={() => setCitePopup(null)}
        />
      )}

      {provOpen && (
        <ProvenanceDialog
          loading={provBusy}
          citations={prov?.citations ?? null}
          unresolved={prov?.unresolved ?? []}
          onClose={() => setProvOpen(false)}
        />
      )}
    </div>
  )
}

/** 选区相对段落文本的字符偏移。 */
function readerText(root: ParentNode): string {
  // KaTeX has both MathML and visual glyphs. Count its underlying PDF text
  // exactly once, including the source of an inline crop.
  const copy = root.cloneNode(true) as ParentNode
  for (const formula of copy.querySelectorAll<HTMLElement>('[data-math-source]'))
    formula.replaceWith(document.createTextNode(formula.dataset.mathSource ?? ''))
  return copy.textContent ?? ''
}

function offsetIn(root: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange()
  range.selectNodeContents(root)
  const formula = (node.nodeType === Node.ELEMENT_NODE ? node as HTMLElement : node.parentElement)?.closest('[data-math-source]')
  if (formula && root.contains(formula)) range.setEndBefore(formula)
  else range.setEnd(node, offset)
  return readerText(range.cloneContents()).length
}


/** 同一时刻只允许一个引用浮层：打开新的会先关掉旧的。 */
let activeCiteCloser: (() => void) | null = null

/** 浮层与视口边缘的最小距离。 */
const CITE_VIEW_GAP = 12
/** 引用锚点随正文滚动超过这个距离就收起浮层。 */
const CITE_SCROLL_CLOSE = 180
/** 引用浮层的最大宽度（手机屏再窄就贴着屏幕两边）。 */
const CITE_WIDTH = 380

function citePosition(rect: DOMRect, height = 180) {
  // 与划词工具条同一套坐标口径：选区 rect 是视觉坐标，fixed 浮层用布局坐标
  const zoom = uiZoom()
  const anchor = layoutRect(rect, zoom)
  const vw = window.innerWidth / zoom
  const vh = window.innerHeight / zoom
  const width = Math.min(CITE_WIDTH, vw - (CITE_VIEW_GAP * 2) / zoom)
  // 手机端顶栏和底部工具条都是固定的，浮层躲开它们，别挡住/被挡住
  const compact = window.matchMedia('(max-width: 860px)').matches
  const topPad = (compact ? 84 : CITE_VIEW_GAP) / zoom
  const bottomPad = (compact ? 74 : CITE_VIEW_GAP) / zoom
  const edge = CITE_VIEW_GAP / zoom
  const left = Math.max(
    edge,
    Math.min(vw - width - edge, anchor.left + anchor.width / 2 - width / 2),
  )
  const gap = 8 / zoom
  const below = anchor.bottom + gap
  const above = anchor.top - height - gap
  // 优先放在引用下方；下方放不下、上方又更宽敞时翻到上方
  const top = below + height <= vh - bottomPad || above < topPad ? below : above
  return {
    left,
    top: Math.max(topPad, Math.min(vh - height - bottomPad, top)),
    width,
  }
}

/** 点行内引用编号后，只显示这一条（或这一组）引文。 */
function CitePopover({
  marker,
  anchor,
  initialRect,
  loading,
  citations,
  unresolved,
  onClose,
}: {
  marker: string
  anchor: HTMLElement
  initialRect: DOMRect
  loading: boolean
  citations: ProvenanceCitation[]
  /** 后端明确标记：这条在参考文献里没有对应条目 */
  unresolved: boolean
  onClose: () => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // 全局只保留一个：挂载时顺手关掉上一个
  useEffect(() => {
    const close = () => closeRef.current()
    if (activeCiteCloser && activeCiteCloser !== close) activeCiteCloser()
    activeCiteCloser = close
    return () => {
      if (activeCiteCloser === close) activeCiteCloser = null
    }
  }, [])

  // 跟着正文滚动走；滚远或引用离开视口就自动关闭
  useLayoutEffect(() => {
    const startTop = initialRect.top
    let frame = 0
    const place = () => {
      frame = 0
      const box = boxRef.current
      if (!box) return
      if (!anchor.isConnected) {
        closeRef.current()
        return
      }
      const rect = anchor.getBoundingClientRect()
      if (
        rect.bottom < 0 ||
        rect.top > window.innerHeight ||
        Math.abs(rect.top - startTop) > CITE_SCROLL_CLOSE
      ) {
        closeRef.current()
        return
      }
      const next = citePosition(rect, box.offsetHeight || 180)
      box.style.left = `${next.left}px`
      box.style.top = `${next.top}px`
      box.style.width = `${next.width}px`
    }
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(place)
    }

    place()
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    // 内容从「加载中」换成结果后高度会变，重新摆一次
    const observer = new ResizeObserver(schedule)
    if (boxRef.current) observer.observe(boxRef.current)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
    }
  }, [anchor, initialRect.top])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('.cite-popover') || target.closest('.cite-mark')) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return (
    <div className="cite-popover" ref={boxRef} style={citePosition(initialRect)}>
      <header className="cite-popover-head">
        <span className="prov-marker">{marker}</span>
        <button className="icon-btn" onClick={onClose} title="关闭">
          ×
        </button>
      </header>
      {loading ? (
        <div className="prov-empty">
          <div className="spinner" />
          正在找回这条引用…
        </div>
      ) : citations.length === 0 ? (
        <div className="prov-empty">
          {unresolved
            ? '这条引用在本文参考文献里没有找到对应条目：可能是 PDF 参考文献抽取缺条，或正文与参考文献的作者写法不一致。'
            : '没有解析到这条引用，可以在「引」面板里看整段出处。'}
        </div>
      ) : (
        citations.map((c, i) => (
          <div className="prov-item" key={`${c.ref.index}-${i}`}>
            <div className="prov-title">
              <span className="prov-marker">{c.marker}</span>
              <b>{c.ref.title}</b>
              {c.ref.year && <span className="prov-year">{c.ref.year}</span>}
            </div>
            {c.snippet ? (
              <p className="prov-snippet">“{c.snippet}”</p>
            ) : (
              <p className="prov-snippet muted">没有取到原文片段（外部索引不可用或未收录）</p>
            )}
            <div className="prov-foot">
              {c.url && (
                <a href={c.url} target="_blank" rel="noreferrer">
                  打开原文 ↗
                </a>
              )}
              {c.source && c.source !== 'none' && (
                <span className="prov-source">{c.source}</span>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  )
}

function ProvenanceDialog({
  loading,
  citations,
  unresolved,
  onClose,
}: {
  loading: boolean
  citations: ProvenanceCitation[] | null
  unresolved: string[]
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-mask" onMouseDown={onClose}>
      <div className="prov-modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="prov-head">
          <div>
            <h3>这段话的出处</h3>
            <p>引用来自本文参考文献；片段取自原文摘要，未改写。</p>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <IconClose />
          </button>
        </header>

        <div className="prov-body">
          {loading && (
            <div className="prov-empty">
              <div className="spinner" />
              正在找回原文…
            </div>
          )}

          {!loading && citations && citations.length === 0 && (
            <div className="prov-empty">
              {unresolved.length > 0
                ? `这一段有 ${unresolved.length} 条引用在参考文献里没有找到对应条目。`
                : '这一段没有可解析的引用。'}
            </div>
          )}

          {!loading && unresolved.length > 0 && Boolean(citations?.length) && (
            <p className="prov-snippet muted">
              另有 {unresolved.length} 条引用未在参考文献中找到对应条目。
            </p>
          )}

          {!loading &&
            citations?.map((c, i) => (
              <div className="prov-item" key={`${c.ref.index}-${i}`}>
                <div className="prov-title">
                  <span className="prov-marker">{c.marker}</span>
                  <b>{c.ref.title}</b>
                  {c.ref.year && <span className="prov-year">{c.ref.year}</span>}
                </div>
                {c.snippet ? (
                  <p className="prov-snippet">“{c.snippet}”</p>
                ) : (
                  <p className="prov-snippet muted">
                    没有取到原文片段（其余条目只展示标题与链接）
                  </p>
                )}
                <div className="prov-foot">
                  {c.url && (
                    <a href={c.url} target="_blank" rel="noreferrer">
                      打开原文 ↗
                    </a>
                  )}
                  {c.source && c.source !== 'none' && (
                    <span className="prov-source">{c.source}</span>
                  )}
                </div>
              </div>
            ))}
        </div>
      </div>
    </div>
  )
}

/** 图/表编号：Figure 3 / TABLE II / Table S1。 */
const FLOAT_LABEL_RE =
  /^(?:Supplementary\s+)?(?:Figure|Fig\.|FIGURE|Table|TABLE|Tab\.)\s*(?:\d+(?:\.\d+)*|[IVXLCDM]+|[A-Z]\d+)/i

function floatLabel(b: Block): string {
  const m = (b.caption || '').trim().match(FLOAT_LABEL_RE)
  if (m) return m[0].replace(/\s+/g, ' ')
  return b.kind === 'table' ? `表 P${b.page}` : `图 P${b.page}`
}

function AttachButton({ attached, onClick }: { attached: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="block-attach"
      data-on={attached}
      title={attached ? '已在问答附录中' : '加入问答附录'}
      aria-label={attached ? '已在问答附录中' : '加入问答附录'}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
    >
      {attached ? <IconCheck /> : <IconPlus />}
    </button>
  )
}

/** 一次会话内缓存识别结果：滚动来回不重复请求视觉模型。 */
const formulaQueue = new FormulaQueue(2)

const sameItems = <T,>(a: readonly T[] = [], b: readonly T[] = []) =>
  a === b || (a.length === b.length && a.every((item, index) => item === b[index]))

export const BlockView = memo(BlockViewImpl, (before, after) => {
  if (before.rb.block !== after.rb.block || before.rb.captionEn !== after.rb.captionEn ||
      before.rb.captionZh !== after.rb.captionZh ||
      !sameItems(before.annotations, after.annotations) || !sameItems(before.highlights, after.highlights)) return false
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Props>
  for (const key of keys) {
    if (key !== 'rb' && key !== 'annotations' && key !== 'highlights' && !Object.is(before[key], after[key])) return false
  }
  return true
})

/** 原图是可信来源。只在用户主动选择时调用视觉识别，保留原图切换。 */
function EquationBody({
  block,
  paperId,
  active,
  configured,
  revision,
  onOpenSettings,
  attached,
  onAttach,
}: {
  block: Block
  paperId?: string
  active: boolean
  configured: boolean
  revision: number
  onOpenSettings?: () => void
  attached: boolean
  onAttach?: (item: ReaderContextItem) => void
}) {
  const cacheKey = JSON.stringify([paperId, block.id, block.image_path?.length, block.image_path?.slice(-64)])
  const [tex, setTex] = useState(block.latex ?? '')
  const [imgMode, setImgMode] = useState(false)
  const [failed, setFailed] = useState(false)
  const [manualBusy, setManualBusy] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  const liveRef = useRef(true)
  const activeRef = useRef(active)
  activeRef.current = active

  useEffect(() => {
    liveRef.current = true
    return () => { liveRef.current = false }
  }, [])
  useEffect(() => {
    if (block.latex && block.latex !== tex) {
      setTex(block.latex)
      setImgMode(false)
      setFailed(false)
    }
    // tex is populated asynchronously; do not restart recognition for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.latex])

  const recognize = useCallback(async (manual: boolean, live: () => boolean) => {
    const cfg = visionModel()
    if (!cfg || !block.image_path || !live()) return
    const generation = JSON.stringify([cfg.id, cfg.updatedAt, revision])
    if (manual) setManualBusy(true)
    const result = await formulaQueue.request(cacheKey, generation, async () => {
      const res = await fetch(mediaUrl(block.image_path), { signal: AbortSignal.timeout(12000) })
      if (!res.ok) throw new Error('formula image unavailable')
      const blob = await res.blob()
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? '').split(',')[1] ?? '')
        reader.onerror = () => reject(reader.error)
        reader.onabort = () => reject(new Error('image read interrupted'))
        reader.readAsDataURL(blob)
      })
      if (!b64) throw new Error('empty image')
      const response = await fetch('/api/formula', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          image_base64: b64,
          config: configBody(cfg),
          paper_id: paperId ?? '',
          block_id: block.id,
        }),
      })
      if (!response.ok) throw new Error('formula recognition unavailable')
      const data = (await response.json()) as { latex?: string }
      return data.latex ?? ''
    }, live, manual)
    if (manual && liveRef.current) setManualBusy(false)
    if (!live()) return
    if (!result) { setFailed(true); return }
    setFailed(false)
    setTex(result)
    setImgMode(false)
  }, [cacheKey, block.id, block.image_path, paperId, revision])

  const usableTex = tex || (!block.image_path ? conservativeEquationTex(block.text) || '' : '')
  const html = !imgMode ? renderMathHtml(usableTex, true) : null
  const label = block.eq_number ? `公式 (${block.eq_number})` : '公式'
  const attach = onAttach ? (
    <AttachButton
      attached={attached}
      onClick={() =>
        onAttach({
          id: block.id,
          blockId: block.id,
          kind: 'equation',
          label,
          page: block.page,
          latex: usableTex || block.latex,
          imageUrl: mediaUrl(block.image_path) || undefined,
          caption: block.text.slice(0, 160),
        })
      }
    />
  ) : null

  const bbox = block.bbox
  const pts = bbox && bbox.length >= 4 ? bbox[2] - bbox[0] : 0
  // Render the source crop at a natural reading size, not its raster resolution.
  const width = Number.isFinite(pts) && pts > 0 ? Math.round(pts * 1.9) : 0
  return (
    <div className="equation-body reader-equation-body" ref={hostRef}>
      <div className={html ? 'equation-row' : 'equation-row is-image'}>
        <div className="reader-equation-content">
          {html ? <div className="reader-equation-tex" dangerouslySetInnerHTML={{ __html: html }} /> :
            block.image_path ? <OriginalMedia path={block.image_path}
              alt={stripUnrenderable(block.text) || '原文公式'}
              width={width || undefined} fallback={stripUnrenderable(block.text)} /> :
            <pre>{stripUnrenderable(block.text) || '公式未能提取，请查看原版 PDF'}</pre>}
        </div>
        {block.eq_number && (html || !block.image_path || !block.text.trimEnd().endsWith(`(${block.eq_number})`)) &&
          <span className="eq-number">({block.eq_number})</span>}
      </div>
      <div className="reader-equation-actions">
        {html && <button type="button" title="复制 LaTeX"
          onClick={() => navigator.clipboard?.writeText(usableTex)}>TeX</button>}
        {block.image_path && html && <button type="button" onClick={() => setImgMode(true)}>原图</button>}
        {block.image_path && imgMode && renderMathHtml(usableTex, true) &&
          <button type="button" onClick={() => setImgMode(false)}>排版公式</button>}
        {block.image_path && !html && !renderMathHtml(usableTex, true) && (
          <button type="button" title="可选的公式识别，结果需与原图核对" disabled={manualBusy}
            onClick={() => {
              if (!configured) { onOpenSettings?.(); return }
              void recognize(true, () => liveRef.current && activeRef.current)
            }}>{manualBusy ? '识别中…' : failed ? '重试识别' : '尝试识别'}</button>
        )}
      </div>
      {attach}
    </div>
  )

}

function Caption({ zh, en }: { zh?: string; en?: string }) {
  if (!zh && !en) return null
  // 标签单独渲染，正文里再出现的 "Table 1:" 要去掉，否则会出现 "Table 1 Table 1: ..."
  const label = (en ?? '').trim().match(FLOAT_LABEL_RE)?.[0]
  const prefix = label
    ? new RegExp(`^${label.split(/\s+/).join('\\s*')}\\s*[:：.]?\\s*`, 'i')
    : null
  // 中文译文可能把编号译成「图 1：」「表 II：」，也一并去掉
  const CN_PREFIX_RE =
    /^(?:Supplementary\s+)?(?:Figure|Fig\.?|Table|Tab\.?|图|表)\s*(?:\d+(?:\.\d+)*|[IVXLCDM]+|[A-Z]\d+)\s*[:：.]?\s*/i
  const strip = (s: string) =>
    stripUnrenderable(
      stripDotLeaders((prefix ? s.replace(prefix, '') : s).replace(CN_PREFIX_RE, '')),
    )
  return (
    <figcaption className="caption">
      {zh ? (
        <span>
          {label && <b className="cap-label">{label}</b>}
          {strip(zh)}
        </span>
      ) : (
        <span className="cap-en">{strip(en ?? '')}</span>
      )}
      {zh && <span className="cap-en">{strip(en ?? '')}</span>}
    </figcaption>
  )
}
