import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

/** Render outside the scroll viewport so menus are never clipped by a narrow toolbar. */
export function ReaderPopover({ anchor, children, className, id, align = 'end', role, label }: {
  anchor: RefObject<HTMLElement | null>
  children: ReactNode
  className: string
  id?: string
  align?: 'start' | 'end'
  role?: string
  label?: string
}) {
  const panel = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const trigger = anchor.current
    setHost(trigger?.closest<HTMLElement>('.topbar') ?? trigger?.closest('.app')?.querySelector<HTMLElement>('.topbar') ?? null)
  }, [anchor])
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !host) return
    const place = () => {
      const trigger = anchor.current
      if (!trigger) return
      const a = trigger.getBoundingClientRect()
      const viewport = trigger.closest('.reader-strip-scroll')?.getBoundingClientRect()
      el.style.visibility = viewport && (a.right <= viewport.left || a.left >= viewport.right || a.bottom <= viewport.top || a.top >= viewport.bottom) ? 'hidden' : 'visible'
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
      const w = el.offsetWidth * zoom, h = el.offsetHeight * zoom
      const dock = trigger.closest('.reader-main-dock')?.getAttribute('data-dock') || 'top'
      const gap = 8 * zoom
      const appTop = host.closest('.app')?.getBoundingClientRect().top ?? 0
      let x = align === 'end' ? a.right - w : a.left
      let y = a.bottom + gap
      if (dock === 'bottom') y = a.top - h - gap
      else if (dock === 'left' || dock === 'right') {
        x = dock === 'left' ? a.right + gap : a.left - w - gap
        y = a.top + a.height / 2 - h / 2
      }
      el.style.position = 'fixed'
      el.style.left = Math.max(gap, Math.min(x, window.innerWidth - w - gap)) / zoom + 'px'
      el.style.top = Math.max(appTop + gap, Math.min(y, window.innerHeight - h - gap)) / zoom + 'px'
    }
    const observer = new ResizeObserver(place)
    observer.observe(host)
    observer.observe(el)
    if (anchor.current) observer.observe(anchor.current)
    window.addEventListener('resize', place)
    host.addEventListener('scroll', place, true)
    place()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      host.removeEventListener('scroll', place, true)
    }
  }, [anchor, align, host])
  return host ? createPortal(
    <div ref={panel} className={`${className} reader-popover`} id={id} role={role} aria-label={label}>{children}</div>,
    host,
  ) : null
}
