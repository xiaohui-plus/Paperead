import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react'

/** A one-line tray: native touch/trackpad scrolling, wheel and mouse dragging. */
export function ReaderScrollStrip({ children, className = '', axis = 'x', label, active }: {
  children: ReactNode
  className?: string
  axis?: 'x' | 'y'
  label?: string
  active?: string | null
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ start: false, end: false })
  const gesture = useRef<{ id: number; start: number; offset: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const horizontal = axis === 'x'

  useLayoutEffect(() => {
    const el = viewport.current!, inner = content.current!
    const measure = () => {
      const offset = horizontal ? el.scrollLeft : el.scrollTop
      const max = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight
      const next = { start: offset > 2, end: offset < max - 2 }
      setEdges(prev => prev.start === next.start && prev.end === next.end ? prev : next)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(inner)
    el.addEventListener('scroll', measure, { passive: true })
    measure()
    const wheel = (event: WheelEvent) => {
      if (!horizontal || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      if (el.scrollWidth <= el.clientWidth) return
      event.preventDefault()
      el.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', measure)
      el.removeEventListener('wheel', wheel)
    }
  }, [horizontal])

  // Bring a tool selected from a shortcut/context menu into view without moving the document.
  useEffect(() => {
    const el = viewport.current
    const selected = el?.querySelector<HTMLElement>('.pdf-annot-tool-btn[aria-pressed="true"]')
    if (!el || !selected || !active) return
    const box = el.getBoundingClientRect(), item = selected.getBoundingClientRect()
    const delta = horizontal
      ? item.left < box.left ? item.left - box.left - 6 : item.right > box.right ? item.right - box.right + 6 : 0
      : item.top < box.top ? item.top - box.top - 6 : item.bottom > box.bottom ? item.bottom - box.bottom + 6 : 0
    if (delta) el.scrollBy({
      [horizontal ? 'left' : 'top']: delta,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }, [active, horizontal])

  const position = (event: ReactPointerEvent) => horizontal ? event.clientX : event.clientY
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    if (!current || current.id !== event.pointerId) return
    gesture.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    event.currentTarget.removeAttribute('data-dragging')
    // A click following an actual drag must not activate the button beneath the pointer.
    suppressClick.current = current.moved
    if (current.moved) window.setTimeout(() => { suppressClick.current = false }, 0)
  }
  return (
    <div className={`reader-strip ${className}`} data-axis={axis}
      data-start={edges.start} data-end={edges.end}>
      <div ref={viewport} className="reader-strip-scroll" role={label ? 'region' : undefined} aria-label={label}
        onPointerDown={event => {
          suppressClick.current = false
          if (event.pointerType !== 'mouse' || event.button !== 0) return
          if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
          const el = event.currentTarget
          if (horizontal ? el.scrollWidth <= el.clientWidth : el.scrollHeight <= el.clientHeight) return
          gesture.current = { id: event.pointerId, start: position(event), offset: horizontal ? el.scrollLeft : el.scrollTop, moved: false }
        }}
        onPointerMove={event => {
          const current = gesture.current
          if (!current || current.id !== event.pointerId) return
          if (!(event.buttons & 1)) { finish(event); return }
          const delta = position(event) - current.start
          if (!current.moved && Math.abs(delta) < 5) return
          if (!current.moved) {
            current.moved = true
            event.currentTarget.setPointerCapture(event.pointerId)
            event.currentTarget.setAttribute('data-dragging', 'true')
          }
          if (horizontal) event.currentTarget.scrollLeft = current.offset - delta
          else event.currentTarget.scrollTop = current.offset - delta
          event.preventDefault()
        }}
        onPointerUp={finish} onPointerCancel={finish}
        onPointerLeave={event => { if (!gesture.current?.moved) finish(event) }}
        onClickCapture={event => {
          if (!suppressClick.current) return
          suppressClick.current = false
          event.preventDefault()
          event.stopPropagation()
        }}>
        <div ref={content} className="reader-strip-content">{children}</div>
      </div>
    </div>
  )
}
