import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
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
}

type DockSide = 'left' | 'right'
interface DockPos {
  side: DockSide
  top: number | null
}

const POS_KEY = 'paperead.notesDock.pos'

function loadPos(): DockPos | null {
  try {
    const raw = localStorage.getItem(POS_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<DockPos>
    if (
      (value.side === 'left' || value.side === 'right') &&
      (typeof value.top === 'number' || value.top === null)
    ) {
      return { side: value.side, top: value.top ?? null }
    }
  } catch {
    // 读不到就用默认位置
  }
  return null
}

/**
 * 对照模式下面向右侧浮出的「备注」面板。
 *
 * 对照模式下左侧阅读助手会被收起，批注没有常驻入口；这里把批注栏以浮动卡片
 * 的形式贴在阅读区一侧，与正文里的荧光笔/批注实时同源，可编辑、可定位、可删除。
 * 收起后缩成贴边的小按钮，可上下拖动、松手吸附到最近的左/右边缘，并记住位置。
 */
export function NotesDock({
  open,
  count,
  paper,
  annotations,
  onOpen,
  onClose,
  onJump,
  onUpdate,
  onDelete,
  focusAnnotation,
  onFocus,
}: Props) {
  const tabRef = useRef<HTMLButtonElement | null>(null)
  const [pos, setPos] = useState<DockPos>(() => loadPos() ?? { side: 'right', top: null })
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null)
  const dragRef = useRef<{
    startX: number
    startY: number
    baseLeft: number
    baseTop: number
    moved: boolean
    wsLeft: number
    wsTop: number
    wsW: number
    wsH: number
    tabW: number
    tabH: number
    /** 有效缩放（阅读页 html{zoom:1.2}）：getBoundingClientRect 是视觉像素，写入 left/top 前须除以它 */
    zoom: number
  } | null>(null)
  const livePos = useRef<{ left: number; top: number } | null>(null)

  // 窗口/容器尺寸变化时，把已吸附的位置夹回可视范围
  useEffect(() => {
    const onResize = () => {
      setPos((prev) => {
        if (prev.top == null) return prev
        const el = tabRef.current
        const parent = el?.offsetParent as HTMLElement | null
        if (!el || !parent) return prev
        const max = Math.max(0, parent.clientHeight - el.offsetHeight)
        return { ...prev, top: Math.max(0, Math.min(max, prev.top)) }
      })
    }
    window.addEventListener('resize', onResize)
    // 挂载时也夹取一次：兼容历史可能按视觉坐标存下的旧位置
    onResize()
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    const el = tabRef.current
    const parent = el?.offsetParent as HTMLElement | null
    if (!el || !parent) return
    const rect = el.getBoundingClientRect()
    // 基准用 offsetLeft/offsetTop（布局像素，不受阅读页 html{zoom:1.2} 影响）；
    // 指针位移按有效缩放折算回布局像素。否则把 getBoundingClientRect 的视觉像素直接当
    // 布局坐标写进 left/top，拖动时会被再放大 1.2 倍往右下飞、拖出屏幕（图标像“消失”）。
    const zoom = (rect.width / (el.offsetWidth || rect.width || 1)) || 1
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseLeft: el.offsetLeft,
      baseTop: el.offsetTop,
      moved: false,
      wsLeft: 0,
      wsTop: 0,
      wsW: parent.clientWidth,
      wsH: parent.clientHeight,
      tabW: el.offsetWidth,
      tabH: el.offsetHeight,
      zoom,
    }
    livePos.current = { left: el.offsetLeft, top: el.offsetTop }
    try {
      el.setPointerCapture(event.pointerId)
    } catch {
      // 指针已失效时忽略
    }
    event.preventDefault()
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const zoom = drag.zoom || 1
    const dx = (event.clientX - drag.startX) / zoom
    const dy = (event.clientY - drag.startY) / zoom
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    drag.moved = true
    const left = Math.max(0, Math.min(drag.wsW - drag.tabW, drag.baseLeft + dx))
    const top = Math.max(0, Math.min(drag.wsH - drag.tabH, drag.baseTop + dy))
    livePos.current = { left, top }
    setDragPos({ left, top })
  }

  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>, openIfTap: boolean) => {
    const el = tabRef.current
    const drag = dragRef.current
    if (!el || !drag) return
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
    dragRef.current = null
    if (!drag.moved) {
      setDragPos(null)
      // 没拖动＝点击：展开备注面板
      if (openIfTap) onOpen()
      return
    }
    const live = livePos.current ?? { left: drag.baseLeft, top: drag.baseTop }
    const side: DockSide = live.left + drag.tabW / 2 < drag.wsW / 2 ? 'left' : 'right'
    const top = Math.max(0, Math.min(drag.wsH - drag.tabH, live.top))
    const next: DockPos = { side, top }
    setDragPos(null)
    setPos(next)
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(next))
    } catch {
      // 存不下就只在本次会话生效
    }
  }

  let tabStyle: CSSProperties | undefined
  if (dragPos) {
    tabStyle = { left: dragPos.left, top: dragPos.top, right: 'auto', transform: 'none' }
  } else if (pos.top != null) {
    tabStyle =
      pos.side === 'right'
        ? { right: 0, left: 'auto', top: pos.top, transform: 'none' }
        : { left: 0, right: 'auto', top: pos.top, transform: 'none' }
  }

  const tabClass =
    'notes-dock-tab' +
    (pos.side === 'left' && !dragPos ? ' is-left' : '') +
    (dragPos ? ' is-dragging' : '')

  if (!open) {
    return (
      <button
        ref={tabRef}
        type="button"
        className={tabClass}
        style={tabStyle}
        title="备注（可上下拖动，松手吸附到边缘）"
        aria-label={`备注${count > 0 ? `（${count} 条）` : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => finishDrag(event, true)}
        onPointerCancel={(event) => finishDrag(event, false)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpen()
          }
        }}
      >
        <IconComment />
        <span className="notes-dock-tab-label">备注</span>
        {count > 0 && <span className="notes-dock-badge">{count > 99 ? '99+' : count}</span>}
      </button>
    )
  }

  return (
    <aside className={`notes-dock${pos.side === 'left' ? ' is-left' : ''}`} aria-label="备注">
      <header className="notes-dock-head">
        <span className="notes-dock-title">
          <IconComment />
          备注{count > 0 ? ` (${count})` : ''}
        </span>
        <button
          type="button"
          className="notes-dock-close"
          onClick={onClose}
          title="收起备注"
          aria-label="收起备注"
        >
          <IconClose />
        </button>
      </header>
      <div className="notes-dock-scroll">
        <CommentsPanel
          paper={paper}
          annotations={annotations}
          onJump={onJump}
          onUpdate={onUpdate}
          onDelete={onDelete}
          focusAnnotation={focusAnnotation}
          onFocus={onFocus}
        />
      </div>
    </aside>
  )
}