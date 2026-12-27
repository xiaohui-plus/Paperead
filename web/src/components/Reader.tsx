import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { Paper, ReaderContextItem, ReaderQuoteDraft, ViewMode } from '../types'
import { isFlowBlock, prepareBlocks } from '../lib/blocks'
import type { Annotation, ReadingHighlight } from '../lib/library'
import type { AnnotationActions, PdfTool } from './Annotations'
import { BlockView } from './BlockView'
import { WordCommentMargin } from './WordCommentMargin'
import { ReaderMetadata } from './ReaderMetadata'

interface Props {
  paper: Paper
  compactMetadata?: boolean
  sourceNotice?: string
  onOpenOriginal?: () => void
  reviewMode?: boolean
  focusAnnotation?: { id: string; at: number } | null
  tool?: PdfTool | null
  mode: ViewMode
  scale: number
  scrollRef: RefObject<HTMLDivElement | null>
  /** 没有译文时顶部提示的文案 */
  hint?: string
  /** 是否配置了回答模型：没配置时不要显示"等待翻译"的骨架条 */
  canTranslate?: boolean
  translationFailures?: Record<string, number>
  onRetryTranslation?: (id: string) => void
  /** 是否开启自动翻译：关闭后没翻的段落不应继续显示骨架条 */
  autoTranslate?: boolean
  onOpenSettings?: () => void
  formulaActive?: boolean
  formulaConfigured?: boolean
  formulaRevision?: number
  onOpenVisionSettings?: () => void
  annotations?: Annotation[]
  annotationActions?: AnnotationActions
  highlights?: ReadingHighlight[]
  /** 已加入问答附录的块 */
  contextIds?: Set<string>
  onAttachContext?: (item: ReaderContextItem) => void
  /** 划词工具条点「提问」：把选中的文字带到左侧问答面板 */
  onAskQuote?: (quote: ReaderQuoteDraft) => void
  /** 双击正文里的高亮/批注：切到左侧批注栏并定位 */
  onOpenAnnotation?: (annotation: Annotation) => void
  /** 双击自动阅读重点：切到左侧「阅读重点」并定位 */
  onOpenHighlight?: (highlight: ReadingHighlight) => void
}

const EMPTY_TERMS: Record<string, string> = {}
const EMPTY_ANNOTATIONS: Annotation[] = []
const EMPTY_HIGHLIGHTS: ReadingHighlight[] = []

function byBlock<T extends { block_id: string }>(items: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const old = map.get(item.block_id)
    if (old) old.push(item)
    else map.set(item.block_id, [item])
  }
  return map
}

export const Reader = memo(function Reader({
  paper,
  compactMetadata = false,
  sourceNotice,
  onOpenOriginal,
  reviewMode = false,
  focusAnnotation,
  tool = null,
  mode,
  scale,
  scrollRef,
  hint,
  canTranslate = true,
  translationFailures = {},
  onRetryTranslation,
  autoTranslate = true,
  onOpenSettings,
  formulaActive = true,
  formulaConfigured = false,
  formulaRevision = 0,
  onOpenVisionSettings,
  annotations = EMPTY_ANNOTATIONS,
  annotationActions,
  highlights = EMPTY_HIGHLIGHTS,
  contextIds,
  onAttachContext,
  onAskQuote,
  onOpenAnnotation,
  onOpenHighlight,
}: Props) {
  const prepared = useMemo(() => prepareBlocks(paper.blocks), [paper.blocks])
  const flow = useMemo(() => prepared.filter((r) => isFlowBlock(r.block)), [prepared])
  const { refs, tailNotes, paragraphs, translated, blockAuthors } = useMemo(() => ({
    refs: paper.blocks.filter(b => b.kind === 'reference'),
    tailNotes: paper.blocks.filter(b => b.kind === 'footnote' && b.text.trim()),
    paragraphs: paper.blocks.filter(b => b.kind === 'para').length,
    translated: paper.blocks.filter(b => b.translated).length,
    blockAuthors: paper.blocks.filter(b => b.kind === 'author').map(b => b.text.trim()).filter(Boolean).join(' '),
  }), [paper.blocks])
  const hasTranslation = translated > 0
  const terms = paper.glossary ?? EMPTY_TERMS
  const effectiveMode: ViewMode = hasTranslation ? mode : 'en'
  const annotationsByBlock = useMemo(() => byBlock(annotations), [annotations])
  const highlightsByBlock = useMemo(() => byBlock(highlights), [highlights])
  const authors = paper.authors || blockAuthors
  const sourceRef = useRef<HTMLElement>(null)
  const [stacked, setStacked] = useState(false)
  const marginItems = useMemo(() => {
    const blockIds = new Set(flow.map(r => r.block.id))
    const order = new Map(paper.blocks.map((block, index) => [block.id, index]))
    return annotations.filter(item => !item.page && blockIds.has(item.block_id) &&
      (effectiveMode === 'bilingual' || item.source === effectiveMode || item.pair?.source === effectiveMode))
      .sort((a,b)=> ((order.get(a.block_id) ?? 0) - (order.get(b.block_id) ?? 0)) || a.start-b.start)
  }, [annotations, flow, effectiveMode, paper.blocks])
  const pageOf = useMemo(() => new Map(paper.blocks.map(b=>[b.id,b.page])), [paper.blocks])
  useLayoutEffect(() => {
    if (!reviewMode || !scrollRef.current) return
    const el = scrollRef.current
    const measure = () => setStacked(el.clientWidth < 680)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  },[reviewMode,scrollRef])
  const locate = (item: Annotation) => {
    const target = sourceRef.current?.querySelector<HTMLElement>('[data-aid="' + CSS.escape(item.id) + '"]:not([data-pair])') ??
      sourceRef.current?.querySelector<HTMLElement>('[data-aid="' + CSS.escape(item.id) + '"]')
    if (target) {
      target.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
      target.classList.add('word-comment-anchor-flash')
      window.setTimeout(()=>target.classList.remove('word-comment-anchor-flash'),900)
    }
    onOpenAnnotation?.(item)
  }
  const document = (
      <article
        ref={sourceRef}
        className={`reader mode-${effectiveMode}`}
        style={{ '--read-scale': String(scale) } as CSSProperties}
      >
        {compactMetadata ? <ReaderMetadata paper={paper} mode={effectiveMode} /> : <header className="hero">
          <h1>{paper.title}</h1>
          {paper.title_zh && <p className="hero-title-zh">{paper.title_zh}</p>}

          <details className="hero-author">
            <summary>作者与单位</summary>
            {authors && <p className="hero-authors">{authors}</p>}
            {paper.affiliation && <p className="hero-affil">{paper.affiliation}</p>}
          </details>

          <div className="hero-meta">
            <span>
              <b>{paper.page_count}</b> 页
            </span>
            <span>
              <b>{paper.columns}</b> 栏
            </span>
            <span>
              <b>{paragraphs}</b> 正文段落
            </span>
            <span>
              <b>{translated}</b> 已翻译
            </span>
            <span>
              <b>{Object.keys(terms).length}</b> 术语
            </span>
          </div>
        </header>}
        {sourceNotice && <aside className="reader-source-notice" role="note">
          <span>{sourceNotice}，原版 PDF 保持完整。</span>
          {onOpenOriginal && <button type="button" onClick={onOpenOriginal}>查看原文</button>}
        </aside>}

        {(!hasTranslation || !canTranslate || !autoTranslate) && hint && (
          <div className="reader-banner">
            <span>{hint}</span>
            {!canTranslate && onOpenSettings && (
              <button className="banner-action" onClick={onOpenSettings}>
                去设置
              </button>
            )}
          </div>
        )}

        {flow.map((rb) => (
          <BlockView
            key={rb.block.id}
            rb={rb}
            tool={tool}
            mode={effectiveMode}
            terms={terms}
            hasTranslation={hasTranslation && canTranslate && autoTranslate}
            translationFailed={autoTranslate && canTranslate && (translationFailures[rb.block.id] ?? 0) >= 2}
            onRetryTranslation={onRetryTranslation}
            paperId={paper.paper_id}
            annotations={annotationsByBlock.get(rb.block.id) ?? EMPTY_ANNOTATIONS}
            annotationActions={annotationActions}
            highlights={highlightsByBlock.get(rb.block.id) ?? EMPTY_HIGHLIGHTS}
            attached={Boolean(contextIds?.has(rb.block.id))}
            formulaActive={rb.block.kind === 'equation' && formulaActive}
            formulaConfigured={rb.block.kind === 'equation' && formulaConfigured}
            formulaRevision={rb.block.kind === 'equation' ? formulaRevision : 0}
            onOpenVisionSettings={onOpenVisionSettings}
            onAttachContext={onAttachContext}
            onAskQuote={onAskQuote}
            onOpenAnnotation={onOpenAnnotation}
            onOpenHighlight={onOpenHighlight}
          />
        ))}

        {refs.length > 0 && (
          <details className="refs">
            <summary>参考文献 · {refs.length} 条（不翻译）</summary>
            {refs.map((r, i) => (
              <p className="ref-item" key={r.id}>
                <b>{i + 1}</b>
                {r.text}
              </p>
            ))}
          </details>
        )}

        {tailNotes.length > 0 && (
          <details className="tail-notes">
            <summary>作者信息与声明 · {tailNotes.length} 条（不翻译）</summary>
            {tailNotes.map((n) => (
              <p className="tail-note" key={n.id}>
                {n.text}
              </p>
            ))}
          </details>
        )}
      </article>
  )
  return (
    <div className={'main-scroll' + (reviewMode ? ' is-comment-review' : '')} ref={scrollRef} data-annot-tool={tool ?? "select"}>
      {reviewMode ? <div className={'reader-review-layout' + (stacked ? ' is-stacked' : '')}>
        {document}
        <WordCommentMargin items={marginItems} stacked={stacked} sourceRef={sourceRef} actions={annotationActions}
          focusAnnotation={focusAnnotation} pageOf={item=>pageOf.get(item.block_id)} onLocate={locate}/>
      </div> : document}
    </div>
  )
})
