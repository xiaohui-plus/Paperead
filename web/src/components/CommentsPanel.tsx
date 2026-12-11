import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Paper } from '../types'
import type { Annotation, AnnotationColor } from '../lib/library'
import { IconChevron } from './icons'

interface Props {
  paper: Paper
  annotations: Annotation[]
  /** 跳到段落；PDF 标注传页码，切到原版 PDF 并滚到该页 */
  onJump: (blockId: string, page?: number) => void
  onUpdate: (id: string, patch: { color?: AnnotationColor; note?: string }) => Promise<void>
  onDelete: (id: string) => Promise<void>
  /** 双击正文标注后聚焦到这一条：滚动到卡片并短暂描边 */
  focusAnnotation?: { id: string; at: number } | null
  /** 点击备注卡片：在 PDF 上定位并高亮对应的标注（原文 ↔ 批注双向对应） */
  onFocus?: (item: Annotation) => void
  /**
   * 按标注所属侧过滤：'source' 只显示划在原文 PDF 上的标注、'zh' 只显示译文侧，
   * 'all' 或省略则两侧合并。对照/译文阅读用它在固定批注栏里把原文与译文批注分开。
   */
  sideFilter?: 'all' | 'source' | 'zh'
  /** 右侧固定批注栏用：卡片默认折叠成紧凑预览，点条目再展开完整引用与笔记 */
  collapsible?: boolean
}

/** 一条标注属于原文侧还是译文侧（PDF 标注看 pdf_side，重排标注看 source）。 */
function sideOfAnnotation(item: Annotation): 'source' | 'zh' {
  return item.pdf_side === 'zh' || item.source === 'zh' ? 'zh' : 'source'
}

const TYPE_LABEL: Record<Annotation['kind'], string> = {
  highlight: '荧光笔',
  comment: '批注',
  ink: '手写',
}

/** 标注所属页码：PDF 标注自带页码，重排段落标注按 block 反查。 */
function pageOfAnnotation(item: Annotation, pageOf: Map<string, number>): number {
  return item.page ?? pageOf.get(item.block_id) ?? 0
}

/** 同一页内的纵向位置，用于批注栏排序（PDF 用选区 y，段落用字符偏移）。 */
function positionOf(item: Annotation): number {
  if (item.page) return (item.rects?.[0]?.y ?? 0) * 100000
  return item.start
}

/** 一条标注在原文、译文两侧的引用文本（只有被划的那侧一定存在）。 */
function sidesOf(item: Annotation): { en: string; zh: string } {
  const pair = item.pair
  // PDF 标注用 pdf_side 区分原文/译文：source 字段对两侧恒为 'en'，不能用来判断侧别
  const side: 'en' | 'zh' =
    item.pdf_side === 'zh' || item.source === 'zh' ? 'zh' : 'en'
  if (side === 'zh') {
    return { zh: item.quote, en: pair?.source === 'en' ? pair.quote : '' }
  }
  return { en: item.quote, zh: pair?.source === 'zh' ? pair.quote : '' }
}

/** 把批注和荧光笔导出为 Markdown，方便粘进综述或 Zotero 笔记。 */
export function downloadNotes(paper: Paper, annotations: Annotation[]): void {
  const pageOf = new Map(paper.blocks.map((b) => [b.id, b.page]))
  const lines: string[] = [`# ${paper.title || '论文'} · 标注`, '']
  const ordered = [...annotations].sort(
    (a, b) =>
      pageOfAnnotation(a, pageOf) - pageOfAnnotation(b, pageOf) ||
      positionOf(a) - positionOf(b),
  )
  for (const item of ordered) {
    const page = pageOfAnnotation(item, pageOf) || '?'
    const sides = sidesOf(item)
    lines.push(`- P${page} · ${TYPE_LABEL[item.kind]} · ${item.color}`)
    if (sides.en) lines.push(`  > 原文：${sides.en.replace(/\n+/g, ' ')}`)
    if (sides.zh) lines.push(`  > 译文：${sides.zh.replace(/\n+/g, ' ')}`)
    if (item.note.trim()) lines.push(`  ${item.note.trim().replace(/\n+/g, '\n  ')}`)
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${(paper.title || 'paper').slice(0, 40)}-notes.md`
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * 批注栏：正文里划词产生的荧光笔（填色）和下划线批注都收在这里，按页码排序。
 * 在原文上划的标注会在译文出现后自动补上对应片段，卡片同时展示原文与译文。
 */
export const CommentsPanel = memo(function CommentsPanel({
  paper,
  annotations,
  onJump,
  onUpdate,
  onDelete,
  focusAnnotation,
  onFocus,
  sideFilter = 'all',
  collapsible = false,
}: Props) {
  // 删除二次确认：客户端 WebView 下原生 window.confirm 返回值不可靠，
  // 这里用组件内状态做「确认 / 取消」，取消绝不触发删除。
  const [confirmId, setConfirmId] = useState<string | null>(null)
  // 折叠态：默认全部收起，只预览页码/引用首行/笔记首行，点击条目展开
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const notesRef = useRef<HTMLDivElement>(null)
  const lastFocus = useRef<Props['focusAnnotation']>(null)

  const isExpanded = (id: string) => !collapsible || Boolean(expandedIds[id])
  const toggleExpanded = (id: string) =>
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))

  useEffect(() => {
    if (!focusAnnotation || focusAnnotation === lastFocus.current) return
    const el = notesRef.current?.querySelector<HTMLElement>(
      `.note-card[data-annotation-id="${CSS.escape(focusAnnotation.id)}"]`,
    )
    if (!el) return
    lastFocus.current = focusAnnotation
    // 双击定位到折叠中的条目时先展开，再滚到展开后的位置
    if (collapsible) {
      setExpandedIds((prev) =>
        prev[focusAnnotation.id] ? prev : { ...prev, [focusAnnotation.id]: true },
      )
    }
    let timer = 0
    const raf = window.requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('is-flash')
      timer = window.setTimeout(() => {
        el.classList.remove('is-flash')
      }, 1500)
    })
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      el.classList.remove('is-flash')
    }
  }, [focusAnnotation, sideFilter, collapsible])

  const pageOf = useMemo(
    () => new Map(paper.blocks.map((b) => [b.id, b.page])),
    [paper.blocks],
  )
  const items = useMemo(
    () =>
      [...annotations]
        .filter((item) => sideFilter === 'all' || sideOfAnnotation(item) === sideFilter)
        .sort(
          (a, b) =>
            pageOfAnnotation(a, pageOf) - pageOfAnnotation(b, pageOf) ||
            positionOf(a) - positionOf(b),
        ),
    [annotations, pageOf, sideFilter],
  )
  const comments = items.filter((item) => item.kind === 'comment').length
  const highlights = items.length - comments

  if (!items.length) {
    return (
      <div className="tab-body">
        <div className="notes-empty">
          <p>在正文里选中一句话：点颜色是荧光笔填色，点「批注」是彩色下划线。</p>
          <p>原版 PDF 也能直接划词批注；原文上的标注会自动同步到译文对应句子，并都收进这里。</p>
        </div>
      </div>
    )
  }

  return (
    <div className="tab-body notes-panel" ref={notesRef}>
      <div className="notes-head">
        <span>
          {items.length} 条标注
          {comments > 0 && highlights > 0 ? ` · 批注 ${comments} · 荧光笔 ${highlights}` : ''}
        </span>
        <button className="link-btn" onClick={() => downloadNotes(paper, items)}>
          导出 Markdown
        </button>
      </div>
      <p className="notes-intro">
        原版 PDF 与重排正文都能划词；原文标注会同步标到译文同一句（PDF 页暂不映射译文）。
      </p>

      {items.map((item) => {
        const sides = sidesOf(item)
        const page = pageOfAnnotation(item, pageOf)
        const isPdf = Boolean(item.page)
        const expanded = isExpanded(item.id)
        return (
          <article
            className={`note-card${onFocus ? ' is-linked' : ''}${
              collapsible && !expanded ? ' is-collapsed' : ''
            }`}
            data-annotation-id={item.id}
            key={`${item.id}-${item.updated_at}`}
            onClick={(event) => {
              const el = event.target as HTMLElement
              // 输入框、按钮等交互控件不触发折叠/定位
              if (el.closest('textarea, input, button, a, select')) return
              if (collapsible && !expanded) {
                toggleExpanded(item.id)
                return
              }
              if (!onFocus) return
              onFocus(item)
            }}
          >
            <div className="note-meta">
              {collapsible && (
                <button
                  type="button"
                  className="note-fold"
                  title={expanded ? '收起这条批注' : '展开这条批注'}
                  aria-label={expanded ? '收起这条批注' : '展开这条批注'}
                  aria-expanded={expanded}
                  onClick={() => toggleExpanded(item.id)}
                >
                  <IconChevron />
                </button>
              )}
              <span
                className={`note-swatch note-${item.kind} note-${item.kind}-${item.color}`}
                aria-hidden
              />
              <span>P{page || '?'}</span>
              <span className="note-type">{TYPE_LABEL[item.kind]}</span>
              {isPdf && <span className="note-type note-type-quiet">PDF</span>}
              <button
                className="link-btn note-jump"
                onClick={() =>
                  onFocus ? onFocus(item) : onJump(item.block_id, item.page ?? undefined)
                }
              >
                跳到原文
              </button>
            </div>
            <div className="note-quotes">
              {sides.en && (
                <p className="note-quote">
                  <span className="note-side">原文</span>
                  {sides.en}
                </p>
              )}
              {sides.zh && (
                <p className="note-quote note-quote-zh">
                  <span className="note-side">译文</span>
                  {sides.zh}
                </p>
              )}
            </div>
            {collapsible && !expanded && item.note.trim() && (
              <p className="note-preview" title={item.note.trim()}>
                {item.note.trim()}
              </p>
            )}
            <textarea
              className="note-input"
              defaultValue={item.note}
              placeholder={item.kind === 'comment' ? '写下你的批注…' : '给这处荧光笔补一句笔记…'}
              rows={2}
              onBlur={(event) => {
                const next = event.target.value
                if (next !== item.note) void onUpdate(item.id, { note: next })
              }}
            />
            <div className="note-actions">
              {confirmId === item.id ? (
                <>
                  <span className="note-confirm-hint">确认删除？</span>
                  <button
                    className="link-btn danger"
                    onClick={() => {
                      setConfirmId(null)
                      void onDelete(item.id)
                    }}
                  >
                    删除
                  </button>
                  <button className="link-btn" onClick={() => setConfirmId(null)}>
                    取消
                  </button>
                </>
              ) : (
                <button className="link-btn danger" onClick={() => setConfirmId(item.id)}>
                  删除
                </button>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
})
