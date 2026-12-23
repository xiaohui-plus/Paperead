import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { ReaderScrollStrip } from './ReaderScrollStrip'

type Dock = 'top' | 'left' | 'right' | 'bottom'
type Placement = { dock: Dock; position: number; collapsed: boolean }
type Bounds = { left: number; right: number; top: number; bottom: number }
const PREF = 'paperead.readerControlDock.v1'
const DEFAULT: Placement = { dock: 'top', position: .5, collapsed: false }
let cached: Placement | null = null
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const uiZoom = () => Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1

function readPlacement(): Placement {
  if (cached) return cached
  try {
    const value = JSON.parse(localStorage.getItem(PREF) || 'null')
    if (value && ['top', 'left', 'right', 'bottom'].includes(value.dock)) {
      cached = { dock: value.dock, position: Number.isFinite(value.position) ? clamp(value.position, 0, 1) : .5, collapsed: value.collapsed === true }
      return cached
    }
  } catch { /* private windows can still use the dock */ }
  return DEFAULT
}

/** Independent reader-controls lens. The persistent icon is a click target and drag handle. */
export function ReaderControlDock({ children, active, onMove }: {
  children: ReactNode
  active: boolean
  onMove?: () => void
}) {
  const [placement, setPlacement] = useState(readPlacement)
  const [dragging, setDragging] = useState(false)
  const [bounds, setBounds] = useState<Bounds>({ left: 0, right: 0, top: 66, bottom: 0 })
  const root = useRef<HTMLDivElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; x: number; y: number; moved: boolean } | null>(null)
  const before = useRef<DOMRect | null>(null)
  const animation = useRef<Animation | null>(null)
  const suppressClick = useRef(false)
  const id = useId()
  const vertical = placement.dock === 'left' || placement.dock === 'right'

  useEffect(() => {
    if (active) setPlacement(readPlacement())
  }, [active])

  useLayoutEffect(() => {
    if (!active) return
    const host = root.current?.closest<HTMLElement>('.topbar')
    const app = root.current?.closest<HTMLElement>('.app')
    if (!host || !app) return
    function measure() {
      if (!host || !app) return
      const box = host.getBoundingClientRect(), container = app.getBoundingClientRect()
      const zoom = uiZoom()
      setBounds({
        left: Math.max(0, box.left / zoom),
        right: Math.max(0, (window.innerWidth - box.right) / zoom),
        top: Math.max(0, box.bottom / zoom),
        bottom: Math.max(0, (window.innerHeight - container.bottom) / zoom),
      })
    }
    const ro = new ResizeObserver(measure)
    ro.observe(host)
    ro.observe(app)
    window.addEventListener('resize', measure)
    measure()
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [active])

  const update = (next: Placement) => {
    before.current = shell.current?.getBoundingClientRect() ?? null
    cached = next
    try { localStorage.setItem(PREF, JSON.stringify(next)) } catch { /* session preference */ }
    setPlacement(next)
    onMove?.()
  }

  useLayoutEffect(() => {
    const el = shell.current
    const prev = before.current
    before.current = null
    animation.current?.cancel()
    if (!el) return
    el.style.transform = ''
    if (!prev || !active || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const now = el.getBoundingClientRect()
    if (!now.width || !now.height) return
    const zoom = uiZoom()
    const dx = (prev.left + prev.width / 2 - now.left - now.width / 2) / zoom
    const dy = (prev.top + prev.height / 2 - now.top - now.height / 2) / zoom
    animation.current = el.animate([
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.94)', opacity: .85 },
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
    ], { duration: 300, easing: 'cubic-bezier(.18,.82,.26,1)' })
  }, [placement, active])
  useEffect(() => () => animation.current?.cancel(), [])

  const begin = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !shell.current) return
    animation.current?.cancel()
    suppressClick.current = false
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId || !shell.current) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 5) return
    if (!d.moved) { d.moved = true; setDragging(true); onMove?.() }
    shell.current.style.transform = 'translate(' + dx / uiZoom() + 'px,' + dy / uiZoom() + 'px)'
  }
  const end = (e: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    setDragging(false)
    if (!d.moved) return
    suppressClick.current = true
    if (!commit) { if (shell.current) shell.current.style.transform = ''; return }
    const z = uiZoom(), l = bounds.left * z, r = window.innerWidth - bounds.right * z
    const t = bounds.top * z, b = window.innerHeight - bounds.bottom * z
    const x = clamp(e.clientX, l, r), y = clamp(e.clientY, t, b)
    const distances: [Dock, number][] = [['top', y - t], ['left', x - l], ['right', r - x], ['bottom', b - y]]
    // Choose the nearest paper edge. Side placement avoids covering the assistant.
    const dock = distances.sort((one, two) => one[1] - two[1])[0][0]
    const position = dock === 'left' || dock === 'right'
      ? (y - t) / Math.max(1, b - t) : (x - l) / Math.max(1, r - l)
    update({ ...placement, dock, position: clamp(position, 0, 1) })
    window.setTimeout(() => { suppressClick.current = false }, 0)
  }

  return (
    <div className="reader-main-dock" ref={root} data-dock={placement.dock}
      data-collapsed={placement.collapsed} data-dragging={dragging}
      style={{
        '--main-left': bounds.left + 'px', '--main-right': bounds.right + 'px',
        '--main-top': bounds.top + 'px', '--main-bottom': bounds.bottom + 'px',
        '--main-fraction': placement.position,
      } as CSSProperties}>
      <div className="reader-main-shell" ref={shell} role="toolbar" aria-label="阅读主工具" aria-orientation={vertical ? 'vertical' : 'horizontal'}>
        <button type="button" className="reader-main-handle"
          title={placement.collapsed ? '展开阅读主控 · 拖动吸附' : '折叠阅读主控 · 拖动吸附'}
          aria-label={placement.collapsed ? '展开阅读主控' : '折叠阅读主控'}
          aria-expanded={!placement.collapsed} aria-controls={id}
          onPointerDown={begin} onPointerMove={move}
          onPointerUp={e => end(e, true)} onPointerCancel={e => end(e, false)}
          onClick={() => { if (!suppressClick.current) update({ ...placement, collapsed: !placement.collapsed }) }}
          onKeyDown={e => {
            const edges: Record<string, Dock> = { ArrowUp: 'top', ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'bottom' }
            if (e.altKey && edges[e.key]) { e.preventDefault(); update({ ...placement, dock: edges[e.key], position: .5 }) }
          }}>
          <SlidersHorizontal aria-hidden="true" />
        </button>
        {!placement.collapsed && <div id={id} className="reader-main-content">
          <ReaderScrollStrip className="topbar-main" axis={vertical ? 'y' : 'x'} label="阅读控制，滑动查看更多">
            {children}
          </ReaderScrollStrip>
        </div>}
      </div>
    </div>
  )
}
