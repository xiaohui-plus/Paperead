import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, ChevronUp } from 'lucide-react'
import { tabletClamp, type TabletPenBounds } from '../lib/tabletPenPlacement'
import './tablet-reading-mode.css'

type Edge = 'top' | 'bottom' | 'left' | 'right' | 'free'
type Placement = { x: number; y: number; collapsed: boolean; dock: Edge }
type Drag = { id: number; x: number; y: number; rect: DOMRect; moved: boolean; z: number; capture: HTMLElement; target: HTMLElement; fx: number; fy: number }
type DropAnchor = { target: HTMLElement; fx: number; fy: number; x: number; y: number }
const KEY = 'paperead.tabletReadingMode.v1'
const DEFAULT: Placement = { x: 0, y: 0, collapsed: true, dock: 'top' }
const edges: Edge[] = ['top', 'bottom', 'left', 'right', 'free']
const verticalEdge = (dock: Edge) => dock === 'left' || dock === 'right'
// Migrate the former free-placement preference without losing its position.
const inferDock = (x: number, y: number): Edge => y <= .035 ? 'top' : y >= .965 ? 'bottom' : x <= .035 ? 'left' : x >= .965 ? 'right' : 'free'
function edgePlacement(placement: Placement, dock: Edge, x: number, y: number): Placement {
  return { ...placement, dock, x: dock === 'left' ? 0 : dock === 'right' ? 1 : tabletClamp(x, 0, 1),
    y: dock === 'top' ? 0 : dock === 'bottom' ? 1 : tabletClamp(y, 0, 1) }
}
const zoom = () => Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1

function readPlacement(): Placement {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y)) {
      const dock = edges.includes(value.dock) ? value.dock as Edge : inferDock(value.x, value.y)
      return edgePlacement({ ...DEFAULT, collapsed: value.collapsed !== false }, dock, value.x, value.y)
    }
  } catch { /* private windows still support the dock */ }
  return DEFAULT
}

/** Tablet-only reading mode lens. Drag the handle, tap to expand; no layout row. */
export function TabletReadingMode({ label, children, active = true, suspended = false }: {
  label: string; children: ReactNode; active?: boolean; suspended?: boolean
}) {
  const [placement, setPlacement] = useState(readPlacement)
  const dock = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const drag = useRef<Drag | null>(null)
  const dropAnchor = useRef<DropAnchor | null>(null)
  const bounds = useRef<TabletPenBounds | null>(null)
  const suppressUntil = useRef(0)
  const contentId = useId()
  const enabled = active && !suspended
  const vertical = verticalEdge(placement.dock)
  const update = (next: Placement) => {
    setPlacement(next)
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* session only */ }
  }
  useEffect(() => {
    if (active) setPlacement(readPlacement())
  }, [active])

  useLayoutEffect(() => {
    const el = dock.current
    const app = el?.closest<HTMLElement>('.mobile-reader-app')
    const bar = el?.closest<HTMLElement>('.mobile-reader-topbar')
    if (!el || !app || !bar || !enabled) return
    const workspace = app.querySelector<HTMLElement>(':scope > .workspace')
    const nav = app.querySelector<HTMLElement>('.mobile-dock')
    const pen = app.querySelector<HTMLElement>('.tablet-pen-tray')
    const place = () => {
      const area = (workspace ?? app).getBoundingClientRect()
      const topbar = bar.getBoundingClientRect()
      const navBox = nav?.getBoundingClientRect()
      const side = workspace?.querySelector<HTMLElement>('.tablet-reader-side-panel:not([data-sheet-hidden=true])')?.getBoundingClientRect()
      const vv = window.visualViewport, z = zoom(), gap = 8 * z
      const vx = vv?.offsetLeft ?? 0, vy = vv?.offsetTop ?? 0
      const next = {
        left: Math.max(vx, area.left) + gap,
        top: Math.max(vy, area.top, topbar.bottom) + gap,
        right: Math.min(vx + (vv?.width ?? innerWidth), area.right, side?.width ? side.left : Infinity) - gap,
        bottom: Math.min(vy + (vv?.height ?? innerHeight), area.bottom, navBox && navBox.height ? navBox.top : Infinity) - gap,
      }
      const previous = bounds.current
      bounds.current = next
      if (drag.current) {
        const unchanged = previous && Object.keys(next).every(key => Math.abs(next[key as keyof TabletPenBounds] - previous[key as keyof TabletPenBounds]) < 1)
        if (unchanged) return
        const d = drag.current
        drag.current = null
        suppressUntil.current = Date.now() + 450
        el.dataset.dragging = 'false'
        if (d.capture.hasPointerCapture(d.id)) d.capture.releasePointerCapture(d.id)
      }
      el.style.transform = ''
      const rect = el.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      let x = next.left + Math.max(0, next.right - next.left - rect.width) * placement.x
      let y = next.top + Math.max(0, next.bottom - next.top - rect.height) * placement.y
      const anchor = dropAnchor.current
      if (anchor) {
        dropAnchor.current = null
        // When a wide bar becomes vertical, keep the actual grabbed button
        // under the finger on the rail rather than using the old bar width.
        if (el.contains(anchor.target)) {
          const target = anchor.target.getBoundingClientRect()
          if (placement.dock !== 'left' && placement.dock !== 'right') x = tabletClamp(anchor.x - (target.left-rect.left) - anchor.fx*target.width, next.left, next.right-rect.width)
          if (placement.dock !== 'top' && placement.dock !== 'bottom') y = tabletClamp(anchor.y - (target.top-rect.top) - anchor.fy*target.height, next.top, next.bottom-rect.height)
          const adjusted = edgePlacement(placement, placement.dock, (x-next.left)/Math.max(1,next.right-next.left-rect.width), (y-next.top)/Math.max(1,next.bottom-next.top-rect.height))
          if (Math.abs(adjusted.x-placement.x)>.001 || Math.abs(adjusted.y-placement.y)>.001) update(adjusted)
        }
      }
      // The stylus tray can share either rail. Prefer the closest unoccupied
      // vertical slot; if both ends are full, leave enough horizontal clearance.
      const p = pen?.getBoundingClientRect()
      if (vertical && p && p.width && p.height && x < p.right + gap && x + rect.width > p.left - gap && y < p.bottom + gap && y + rect.height > p.top - gap) {
        const up = p.top - gap - rect.height, down = p.bottom + gap
        const options = [up, down].filter(v => v >= next.top && v + rect.height <= next.bottom).sort((a,b) => Math.abs(a-y)-Math.abs(b-y))
        if (options.length) y = options[0]
        else x = tabletClamp(placement.dock === 'left' ? p.right + gap : p.left - gap - rect.width, next.left, next.right - rect.width)
      }
      el.style.left = x / z + 'px'
      el.style.top = y / z + 'px'
      el.style.visibility = 'visible'
    }
    const ro = new ResizeObserver(place)
    ro.observe(el); ro.observe(bar); ro.observe(app)
    if (workspace) {
      ro.observe(workspace)
      const content = workspace.querySelector<HTMLElement>(':scope > .pdf-pane-chrome, :scope > .reader-split, :scope > .main-scroll')
      if (content) ro.observe(content)
    }
    if (nav) ro.observe(nav)
    if (pen) ro.observe(pen)
    let raf = 0
    const mo = new MutationObserver(() => {
      if (drag.current || pen?.dataset.dragging === 'true') return
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!drag.current) place() })
    })
    if (workspace) mo.observe(workspace, {childList:true})
    if (pen) mo.observe(pen, { attributes: true, attributeFilter: ['style','data-dock','data-collapsed','data-active','data-dragging'] })
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    place()
    return () => {
      ro.disconnect(); mo.disconnect(); if (raf) cancelAnimationFrame(raf)
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
      if (drag.current) {
        const d = drag.current
        drag.current = null
        if (d.capture.hasPointerCapture(d.id)) d.capture.releasePointerCapture(d.id)
        el.dataset.dragging = 'false'
        el.style.transform = ''
      }
    }
  }, [enabled, placement, vertical])

  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = dock.current, target = e.target as HTMLElement
    if (!enabled || e.button !== 0 || !e.isPrimary || !el || !bounds.current || drag.current) return
    // Native select remains a normal select; every button, handle and blank
    // part of the expanded bar can instead start a drag without switching mode.
    if (target.closest('select,input,textarea,[contenteditable=true]')) return
    const capture = target.closest<HTMLElement>('button') ?? el
    const t = capture.getBoundingClientRect()
    suppressUntil.current = 0
    drag.current = { id:e.pointerId, x:e.clientX, y:e.clientY, rect:el.getBoundingClientRect(), moved:false,
      z:zoom(), capture, target:capture, fx:tabletClamp((e.clientX-t.left)/Math.max(1,t.width),0,1),
      fy:tabletClamp((e.clientY-t.top)/Math.max(1,t.height),0,1) }
    // Capture the original button, not the entire bar, so a short tap retains
    // its usual click target while a real drag is intercepted by the parent.
    try { capture.setPointerCapture(e.pointerId) } catch { /* older WebViews */ }
  }
  const positionAt = (d: Drag, b: TabletPenBounds, x: number, y: number) => ({
    x:tabletClamp(d.rect.left+x-d.x,b.left,b.right-d.rect.width),
    y:tabletClamp(d.rect.top+y-d.y,b.top,b.bottom-d.rect.height),
  })
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = dock.current, b = bounds.current
    if (!d || d.id !== e.pointerId || !el || !b) return
    if (!d.moved && Math.hypot(e.clientX-d.x,e.clientY-d.y) < 3.5) return
    if (!d.moved) { d.moved = true; el.dataset.dragging = 'true' }
    const pos = positionAt(d,b,e.clientX,e.clientY)
    // No layout read or React render in the pointer hot path. Chromium paints
    // the latest compositor transform at the next display refresh.
    el.style.transform = 'translate3d('+(pos.x-d.rect.left)/d.z+'px,'+(pos.y-d.rect.top)/d.z+'px,0)'
    e.preventDefault()
  }
  const end = (e: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = drag.current, el = dock.current, b = bounds.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (d.capture.hasPointerCapture(d.id)) d.capture.releasePointerCapture(d.id)
    if (!el) return
    el.dataset.dragging = 'false'
    if (!d.moved) return
    suppressUntil.current = Date.now() + 450
    if (commit && b) {
      const pos = positionAt(d,b,e.clientX,e.clientY)
      const x = (pos.x-b.left)/Math.max(1,b.right-b.left-d.rect.width)
      const y = (pos.y-b.top)/Math.max(1,b.bottom-b.top-d.rect.height)
      const distances: [Edge,number][] = [['top',pos.y-b.top],['bottom',b.bottom-pos.y-d.rect.height],['left',pos.x-b.left],['right',b.right-pos.x-d.rect.width]]
      const [nearest,distance] = distances.sort((a,b)=>a[1]-b[1])[0]
      const edge:Edge = distance<=24*d.z ? nearest : 'free'
      // Commit the final dragged pixels first. Never flash back to the old
      // base position between pointerup and the new React placement.
      el.style.left = pos.x/d.z+'px'
      el.style.top = pos.y/d.z+'px'
      if (verticalEdge(edge)!==vertical) dropAnchor.current = {target:d.target,fx:d.fx,fy:d.fy,x:e.clientX,y:e.clientY}
      el.style.transform = ''
      update(edgePlacement(placement,edge,x,y))
    } else el.style.transform = ''
  }

  return <div ref={dock} className="tablet-reading-mode" role="toolbar" aria-label="浮动阅读模式"
    data-collapsed={placement.collapsed} data-dock={placement.dock} data-orientation={vertical ? 'vertical' : 'horizontal'}
    aria-orientation={vertical ? 'vertical' : 'horizontal'} data-active={enabled} data-dragging={drag.current?.moved===true} aria-hidden={!enabled}
    onPointerDown={start} onPointerMove={move} onPointerUp={e => end(e,true)}
    onPointerCancel={e => end(e,false)} onLostPointerCapture={e => end(e,false)}
    onClickCapture={e => { if (e.detail!==0 && Date.now()<suppressUntil.current) { e.preventDefault(); e.stopPropagation() } }}>
    <button ref={handle} type="button" className="tablet-reading-mode-handle"
      aria-label={placement.collapsed ? '展开阅读模式：' + label : '收起阅读模式'}
      aria-expanded={!placement.collapsed} aria-controls={contentId}
      title={placement.collapsed ? '展开阅读模式 · 可拖动' : '收起阅读模式 · 可拖动'}
      onClick={() => update({ ...placement, collapsed: !placement.collapsed })}
      onKeyDown={e => {
        if (e.key === 'Escape' && !placement.collapsed) { e.preventDefault(); update({ ...placement, collapsed: true }) }
        if (e.altKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
          e.preventDefault()
          const x = tabletClamp(placement.x + (e.key === 'ArrowLeft' ? -.1 : e.key === 'ArrowRight' ? .1 : 0), 0, 1)
          const y = tabletClamp(placement.y + (e.key === 'ArrowUp' ? -.1 : e.key === 'ArrowDown' ? .1 : 0), 0, 1)
          update(edgePlacement(placement, inferDock(x,y), x, y))
        }
      }}>
      {placement.collapsed ? <><span>{label}</span><ChevronDown aria-hidden="true" /></> : vertical ? <ChevronUp aria-hidden="true" /> : <ChevronLeft aria-hidden="true" />}
    </button>
    {!placement.collapsed && <div className="tablet-reading-mode-content" id={contentId} onClick={e => {
      if ((e.target as HTMLElement).closest('.mobile-reader-modes button')) {
        update({ ...placement, collapsed: true })
        handle.current?.focus({ preventScroll: true })
      }
    }}>{children}</div>}
  </div>
}
