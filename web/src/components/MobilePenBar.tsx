import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { PenTool, X } from 'lucide-react'
import { PDF_TOOLS, PdfToolIcon, type PdfTool, type PdfAnnotTool } from './Annotations'
import { PdfPen } from './PdfPen'
import { PenSettings, EraserSettings } from './PdfAnnotToolbar'
import { ReaderScrollStrip } from './ReaderScrollStrip'
import { penPrefs, penPrefsRevision, subscribePenPrefs } from '../lib/annotationPrefs'
import { ANNOTATION_COLOR_HEX } from '../lib/library'
import { TABLET_PEN_KEY, readTabletPenPlacement, snapTabletPen, tabletClamp, tabletPenRect, tabletVertical, type TabletPenBounds, type TabletPenPlacement } from '../lib/tabletPenPlacement'
import '../tablet-pen.css'

const tools: PdfAnnotTool[] = ['pen', 'marker', 'highlight', 'underline', 'wavy', 'eraser', 'rect', 'laser']
const textTools: PdfAnnotTool[] = ['highlight', 'underline', 'wavy', 'eraser']
const label = (key: PdfTool) => PDF_TOOLS.find(item => item.key === key)?.label.split('：')[0] ?? key
const uiZoom = () => Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
const sameBounds = (a: TabletPenBounds | null, b: TabletPenBounds) =>
  !!a && Math.abs(a.left - b.left) < .5 && Math.abs(a.top - b.top) < .5 && Math.abs(a.right - b.right) < .5 && Math.abs(a.bottom - b.bottom) < .5

interface Drag {
  id: number
  x: number
  y: number
  rect: DOMRect
  moved: boolean
}

export function MobilePenBar({tool, onPick, textOnly, active = true, suspended = false}: {
  tool: PdfTool | null
  onPick: (tool: PdfTool) => void
  textOnly: boolean
  active?: boolean
  suspended?: boolean
}) {
  useSyncExternalStore(subscribePenPrefs, penPrefsRevision)
  const [placement, setPlacement] = useState(readTabletPenPlacement)
  const [bounds, setBounds] = useState<TabletPenBounds | null>(null)
  const [editing, setEditing] = useState<PdfAnnotTool | null>(null)
  const [dragging, setDragging] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const drag = useRef<Drag | null>(null)
  const fromRect = useRef<DOMRect | null>(null)
  const animation = useRef<Animation | null>(null)
  const suppressClickUntil = useRef(0)
  const itemsId = useId()
  const zoom = uiZoom()
  const vertical = tabletVertical(placement.dock)
  const rect = bounds ? tabletPenRect(bounds, placement, zoom, textOnly) : null
  const enabled = active && !suspended && !!rect && rect.w >= 40 * zoom && rect.h >= 40 * zoom

  // A kept-alive document reloads only the tablet placement preference on focus.
  useEffect(() => {
    if (active) setPlacement(readTabletPenPlacement())
  }, [active])

  useLayoutEffect(() => {
    if (!active) return
    const topbar = root.current?.closest<HTMLElement>('.mobile-reader-topbar')
    const app = root.current?.closest<HTMLElement>('.mobile-reader-app')
    if (!topbar || !app) return
    const workspace = app.querySelector<HTMLElement>(':scope > .workspace')
    const nav = app.querySelector<HTMLElement>('.mobile-dock')
    const measure = () => {
      const area = (workspace ?? app).getBoundingClientRect()
      const bar = topbar.getBoundingClientRect()
      const navBox = nav?.getBoundingClientRect()
      const vv = window.visualViewport
      const left = vv?.offsetLeft ?? 0, top = vv?.offsetTop ?? 0
      const right = left + (vv?.width ?? window.innerWidth), bottom = top + (vv?.height ?? window.innerHeight)
      const gap = 8 * uiZoom()
      const next = {
        left: Math.max(left, area.left) + gap,
        top: Math.max(top, area.top, bar.bottom) + gap,
        right: Math.min(right, area.right) - gap,
        bottom: Math.min(bottom, area.bottom, navBox && navBox.height > 0 ? navBox.top : Infinity) - gap,
      }
      setBounds(prev => sameBounds(prev, next) ? prev : next)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(topbar); ro.observe(app)
    if (workspace) ro.observe(workspace)
    if (nav) ro.observe(nav)
    window.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('scroll', measure)
    measure()
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
      window.visualViewport?.removeEventListener('resize', measure)
      window.visualViewport?.removeEventListener('scroll', measure)
    }
  }, [active])

  const resetDrag = () => {
    if (!drag.current) return
    drag.current = null
    setDragging(false)
    if (tray.current) tray.current.style.transform = ''
  }
  useEffect(() => {
    setEditing(null)
    resetDrag()
  }, [active, suspended, textOnly])
  // A rotation or a viewport resize during drag must never keep stale bounds.
  useEffect(() => { resetDrag() }, [bounds])
  useEffect(() => () => animation.current?.cancel(), [])

  const updatePlacement = (next: TabletPenPlacement) => {
    fromRect.current = tray.current?.getBoundingClientRect() ?? null
    setEditing(null)
    setPlacement(next)
    try { localStorage.setItem(TABLET_PEN_KEY, JSON.stringify(next)) } catch { /* optional preference */ }
  }

  useLayoutEffect(() => {
    const before = fromRect.current, el = tray.current
    fromRect.current = null
    animation.current?.cancel()
    if (!el) return
    el.style.transform = ''
    if (!before || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !el.animate) return
    const after = el.getBoundingClientRect()
    if (!after.width || !after.height) return
    const scale = uiZoom()
    const dx = (before.left + before.width / 2 - after.left - after.width / 2) / scale
    const dy = (before.top + before.height / 2 - after.top - after.height / 2) / scale
    animation.current = el.animate([
      { transform: `translate(${dx}px,${dy}px) scale(.92)`, opacity: .86 },
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
    ], { duration: 275, easing: 'cubic-bezier(.18,.82,.24,1)' })
  }, [placement])

  const closeEditing = () => setEditing(null)
  useLayoutEffect(() => {
    if (!editing || !enabled || !bounds) return
    const el = panel.current
    if (!el) return
    const place = () => {
      const tr = tray.current?.getBoundingClientRect()
      const ar = anchor.current?.getBoundingClientRect() ?? tr
      if (!tr || !ar) return
      const z = uiZoom(), gap = 10 * z
      el.style.maxHeight = Math.max(40, (bounds.bottom - bounds.top) / z) + 'px'
      el.style.width = Math.min(310, (bounds.right - bounds.left) / z) + 'px'
      const w = el.offsetWidth * z, h = el.offsetHeight * z
      const x = placement.dock === 'right' ? tr.left - w - gap :
        placement.dock === 'left' ? tr.right + gap : ar.left + ar.width / 2 - w / 2
      const y = placement.dock === 'bottom' ? tr.top - h - gap :
        placement.dock === 'top' ? tr.bottom + gap : ar.top + ar.height / 2 - h / 2
      el.style.left = tabletClamp(x, bounds.left, bounds.right - w) / z + 'px'
      el.style.top = tabletClamp(y, bounds.top, bounds.bottom - h) / z + 'px'
      el.style.visibility = 'visible'
    }
    const ro = new ResizeObserver(place)
    ro.observe(el)
    if (anchor.current) ro.observe(anchor.current)
    if (tray.current) ro.observe(tray.current)
    const host = root.current
    host?.addEventListener('scroll', place, true)
    place()
    return () => { ro.disconnect(); host?.removeEventListener('scroll', place, true) }
  }, [editing, enabled, bounds, placement.dock])

  useEffect(() => {
    if (!editing || !enabled) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) closeEditing()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      closeEditing()
      anchor.current?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [editing, enabled])

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary || !enabled || !tray.current) return
    animation.current?.cancel()
    suppressClickUntil.current = 0
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rect: tray.current.getBoundingClientRect(), moved: false }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* pointer capture is optional */ }
  }
  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current, el = tray.current
    if (!d || d.id !== event.pointerId || !el || !bounds) return
    const dx = event.clientX - d.x, dy = event.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 5) return
    if (!d.moved) { d.moved = true; setDragging(true); closeEditing() }
    const x = tabletClamp(d.rect.left + dx, bounds.left, bounds.right - d.rect.width)
    const y = tabletClamp(d.rect.top + dy, bounds.top, bounds.bottom - d.rect.height)
    el.style.transform = `translate(${(x - d.rect.left) / zoom}px,${(y - d.rect.top) / zoom}px)`
    event.preventDefault()
  }
  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
    try { if (event.currentTarget.hasPointerCapture(d.id)) event.currentTarget.releasePointerCapture(d.id) } catch { /* already released */ }
    if (!d.moved) return
    suppressClickUntil.current = Date.now() + 450
    if (commit && bounds) updatePlacement(snapTabletPen(bounds, placement, event.clientX, event.clientY, zoom, textOnly))
    else if (tray.current) tray.current.style.transform = ''
  }
  const edit = (key: PdfAnnotTool, button: HTMLElement) => {
    anchor.current = button
    if (tool !== key) onPick(key)
    setEditing(prev => prev === key ? null : key)
  }

  const positionStyle: CSSProperties = rect ? { left: rect.x / zoom, top: rect.y / zoom, width: rect.w / zoom, height: rect.h / zoom } : {}
  const scrimStyle: CSSProperties = bounds ? { left: bounds.left / zoom, top: bounds.top / zoom, width: Math.max(0, bounds.right - bounds.left) / zoom, height: Math.max(0, bounds.bottom - bounds.top) / zoom } : {}
  return <div ref={root} className="tablet-pen-layer" data-active={enabled}>
    {editing && enabled && <button type="button" className="tablet-pen-dismiss" aria-label="关闭画笔设置" style={scrimStyle} onClick={closeEditing} />}
    <div ref={tray} className="mobile-pen-bar tablet-pen-tray" id={itemsId}
      role="toolbar" aria-label="阅读标注笔盒" aria-orientation={vertical ? 'vertical' : 'horizontal'}
      data-dock={placement.dock} data-collapsed={placement.collapsed} data-dragging={dragging}
      aria-hidden={!enabled} style={positionStyle}>
      <button type="button" className="tablet-pen-handle"
        title={placement.collapsed ? '展开笔盒 · 拖动吸附' : '折叠笔盒 · 拖动吸附'}
        aria-label={placement.collapsed ? '展开笔盒' : '折叠笔盒'} aria-expanded={!placement.collapsed}
        tabIndex={enabled ? 0 : -1} onPointerDown={startDrag} onPointerMove={moveDrag}
        onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)} onLostPointerCapture={event => finishDrag(event, false)}
        onClick={event => {
          if (event.detail !== 0 && Date.now() < suppressClickUntil.current) return
          updatePlacement({ ...placement, collapsed: !placement.collapsed })
        }}><PenTool aria-hidden="true" /></button>
      {!placement.collapsed && <>
        <button type="button" className="tablet-pen-browse" data-tool="hand" aria-label="浏览"
          aria-pressed={tool === 'hand' || !tool} title="浏览：恢复普通阅读与划词"
          onClick={() => {closeEditing(); if (tool !== null) onPick(tool)}}><PdfToolIcon tool="hand" /></button>
        <ReaderScrollStrip className="tablet-pen-strip" axis={vertical ? 'y' : 'x'} active={tool} label="滑动查看更多标注工具">
          {(textOnly ? textTools : tools).map(key => <button key={key} type="button"
            className="tablet-pen-button pdf-annot-tool-btn" data-tool={key} aria-label={label(key)}
            aria-pressed={tool === key} aria-expanded={editing === key} aria-haspopup="dialog"
            title={label(key)+' · 再次点击编辑'}
            onClick={event => { if (tool === key) edit(key, event.currentTarget); else {closeEditing(); onPick(key)} }}
            onContextMenu={event => { event.preventDefault(); edit(key, event.currentTarget) }}>
            <span className="tablet-pen-nib"><PdfPen tool={key} ink={key === 'eraser' ? '#fa8087' : ANNOTATION_COLOR_HEX[penPrefs(key).color]} /></span>
          </button>)}
        </ReaderScrollStrip>
      </>}
    </div>
    {editing && enabled && <section ref={panel} className="tablet-pen-settings" role="dialog" aria-label={label(editing)+'设置'}>
      <button type="button" className="tablet-pen-settings-close" aria-label="关闭画笔设置" onClick={() => {closeEditing(); anchor.current?.focus()}}><X /></button>
      {editing === 'eraser' ? textOnly ? <><div className="pen-panel-title"><span /><strong>文本橡皮</strong><span /></div><p>点击已有标注擦除，可撤销恢复。</p></> : <EraserSettings /> : <PenSettings tool={editing} />}
    </section>}
  </div>
}
