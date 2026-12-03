import { useEffect, useMemo, useState } from 'react'
import type { Paper } from '../types'
import type { Annotation, AnnotationColor } from '../lib/library'
import { CommentsPanel } from './CommentsPanel'
import { IconClose, IconComment } from './icons'

interface Props {
  open: boolean
  count: number
  paper: Paper
  annotations: Annotation[]
  onOpen: () => void
  onClose: () => void
  onJump: (blockId: string, page?: number) => void
  onUpdate: (id: string, patch: { color?: AnnotationColor; note?: string }) => Promise<void>
  onDelete: (id: string) => Promise<void>
  focusAnnotation?: { id: string; at: number } | null
  /** 点备注卡片：在 PDF 上定位并高亮对应标注（原文 ↔ 批注双向对应） */
  onFocus?: (item: Annotation) => void
  /** 初始显示的侧别：对照模式默认原文侧，译文阅读默认译文侧 */
  defaultSide?: 'source' | 'zh'
}

type Side = 'source' | 'zh'

function sideOf(item: Annotation): Side {
  return item.pdf_side === 'zh' || item.source === 'zh' ? 'zh' : 'source'
}

/**
 * 对照阅读右侧的「批注」栏，类似 Word 审阅：从阅读区右侧切出一条固定宽度的批注栏，
 * 挤压正文而不覆盖它。原文、译文两侧批注各自独立，可用顶部「原文 / 译文」切换查看。
 *
 * 与旧版浮动面板的区别：不再浮在页面上、也不再靠贴边小图标唤醒——点正文里的批注
 * 就会自动展开这一栏并定位到对应条目。收起后缩成贴边的窄条（同样占位，不遮挡正文）。
 */
export function NotesDock({
  open,
  count,
  paper,
  annotations,

  onClose,
  onJump,
  onUpdate,
  onDelete,
  focusAnnotation,
  onFocus,
  defaultSide = 'source',
}: Props) {
  const [side, setSide] = useState<Side>(defaultSide)

  useEffect(() => {
    setSide(defaultSide)
  }, [defaultSide])

  // 点正文里的批注时自动切到该批注所属侧，避免定位到当前 tab 里看不见的条目
  useEffect(() => {
    if (!focusAnnotation) return
    const target = annotations.find((item) => item.id === focusAnnotation.id)
    if (target) setSide(sideOf(target))
  }, [focusAnnotation, annotations])

  const counts = useMemo(() => {
    let source = 0
    let zh = 0
    for (const item of annotations) {
      if (sideOf(item) === 'zh') zh += 1
      else source += 1
    }
    return { source, zh }
  }, [annotations])

  if (!open) return null

  return (
    <aside className="notes-sidebar" aria-label="批注">
      <header className="notes-sidebar-head">
        <span className="notes-sidebar-title">
          <IconComment />
          批注{count > 0 ? ` (${count})` : ''}
        </span>
        <button
          type="button"
          className="notes-sidebar-close"
          onClick={onClose}
          title="收起批注栏"
          aria-label="收起批注栏"
        >
          <IconClose />
        </button>
      </header>
      <div className="notes-sidebar-tabs" role="tablist" aria-label="批注所属侧">
        <button
          type="button"
          role="tab"
          aria-selected={side === 'source'}
          className={`notes-sidebar-tab${side === 'source' ? ' is-active' : ''}`}
          onClick={() => setSide('source')}
        >
          原文
          {counts.source > 0 && <span className="notes-sidebar-tab-count">{counts.source}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={side === 'zh'}
          className={`notes-sidebar-tab${side === 'zh' ? ' is-active' : ''}`}
          onClick={() => setSide('zh')}
        >
          译文
          {counts.zh > 0 && <span className="notes-sidebar-tab-count">{counts.zh}</span>}
        </button>
      </div>
      <div className="notes-sidebar-scroll">
        <CommentsPanel
          paper={paper}
          annotations={annotations}
          onJump={onJump}
          onUpdate={onUpdate}
          onDelete={onDelete}
          focusAnnotation={focusAnnotation}
          onFocus={onFocus}
          sideFilter={side}
        />
      </div>
    </aside>
  )
}