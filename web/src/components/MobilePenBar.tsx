import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { PenTool, X } from 'lucide-react'
import { PDF_TOOLS, PdfToolIcon, type PdfTool, type PdfAnnotTool } from './Annotations'
import { PdfPen } from './PdfPen'
import { PenSettings, EraserSettings } from './PdfAnnotToolbar'
import { ReaderScrollStrip } from './ReaderScrollStrip'
import { penPrefs, penPrefsRevision, subscribePenPrefs, activeTabletInkBrush, selectTabletInkBrush, isTabletInkBrush, TABLET_INK_NAMES, TABLET_INK_BRUSHES, type TabletInkBrush } from '../lib/annotationPrefs'
import { ANNOTATION_COLOR_HEX } from '../lib/library'
import { isMobileShell } from '../lib/mobile'
import { TABLET_PEN_KEY, readTabletPenPlacement, snapTabletPenRect, tabletClamp, tabletPenRect, tabletVertical, type TabletPenBounds, type TabletPenPlacement, type TabletPenRect } from '../lib/tabletPenPlacement'
import '../tablet-pen.css'

type TabletTool = PdfAnnotTool | TabletInkBrush
const tools: TabletTool[] = [...TABLET_INK_BRUSHES, 'marker', 'highlight', 'underline', 'wavy', 'eraser', 'lasso', 'rect', 'laser']
const desktopTools: PdfAnnotTool[] = ['pen', 'lasso', 'marker', 'highlight', 'underline', 'wavy', 'eraser', 'rect', 'laser']
const textTools: PdfAnnotTool[] = ['highlight', 'underline', 'wavy', 'eraser']
const label = (key: TabletTool | PdfTool) => isTabletInkBrush(key) ? TABLET_INK_NAMES[key] : PDF_TOOLS.find(item => item.key === key)?.label.split('：')[0] ?? key
const uiZoom = () => Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
const sameBounds = (a: TabletPenBounds | null, b: TabletPenBounds) =>
  !!a && Math.abs(a.left - b.left) < .5 && Math.abs(a.top - b.top) < .5 && Math.abs(a.right - b.right) < .5 && Math.abs(a.bottom - b.bottom) < .5

interface Drag {
  id: number
  x: number
  y: number
  origin: TabletPenRect
  current: TabletPenRect
  layout: TabletPenRect
  bounds: TabletPenBounds
  zoom: number
  inStrip: boolean
  strip: HTMLElement | null
  scrollOffset: number
  pointerType: string
  button: HTMLButtonElement | null
  vertical: boolean
  mode: 'pending' | 'scroll' | 'drag'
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
  const [editing, setEditing] = useState<TabletTool | null>(null)
  const [dragging, setDragging] = useState(false)
  const selectedBrush = activeTabletInkBrush()
  const tabletBrushes = isMobileShell()
  const selected = tabletBrushes && tool === 'pen' && !textOnly ? selectedBrush : tool
  const slotId = (key: TabletTool) => key === 'tablet-pen' ? 'pen' : key
  const pick = (key: TabletTool) => { if (isTabletInkBrush(key)) {selectTabletInkBrush(key); if (tool !== 'pen') onPick('pen')} else onPick(key) }
  const root = useRef<HTMLDivElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const drag = useRef<Drag | null>(null)
  const removePointerListeners = useRef<(() => void) | null>(null)
  const fromRect = useRef<TabletPenRect | null>(null)
  const pendingMeasure = useRef<(() => void) | null>(null)
  const cancelGesture = useRef<() => void>(() => {})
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
      if (drag.current?.mode === 'drag') { pendingMeasure.current = measure; return }
      const area = (workspace ?? app).getBoundingClientRect()
      const side = workspace?.querySelector<HTMLElement>(':scope > .tablet-reader-side-panel')
      const sideBox = side?.getBoundingClientRect()
      const bar = topbar.getBoundingClientRect()
      const navBox = nav?.getBoundingClientRect()
      const vv = window.visualViewport
      const left = vv?.offsetLeft ?? 0, top = vv?.offsetTop ?? 0
      const right = left + (vv?.width ?? window.innerWidth), bottom = top + (vv?.height ?? window.innerHeight)
      const gap = 8 * uiZoom()
      const next = {
        left: Math.max(left, area.left) + gap,
        top: Math.max(top, area.top, bar.bottom) + gap,
        right: Math.min(right, area.right, sideBox && sideBox.width > 0 ? sideBox.left : Infinity) - gap,
        bottom: Math.min(bottom, area.bottom, navBox && navBox.height > 0 ? navBox.top : Infinity) - gap,
      }
      setBounds(prev => sameBounds(prev, next) ? prev : next)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(topbar); ro.observe(app)
    let observedSide:HTMLElement|null=null
    const updateSide=()=>{const next=workspace?.querySelector<HTMLElement>(':scope > .tablet-reader-side-panel')??null;if(next!==observedSide){if(observedSide)ro.unobserve(observedSide);observedSide=next;if(next)ro.observe(next);measure()}}
    const sideObserver=new MutationObserver(updateSide)
    if(workspace){ro.observe(workspace);sideObserver.observe(workspace,{childList:true});updateSide()}
    if (nav) ro.observe(nav)
    const viewportChanged = () => {cancelGesture.current(); measure()}
    window.addEventListener('resize', viewportChanged)
    window.visualViewport?.addEventListener('resize', viewportChanged)
    window.visualViewport?.addEventListener('scroll', measure)
    measure()
    return () => {
      pendingMeasure.current = null
      ro.disconnect()
      sideObserver.disconnect()
      window.removeEventListener('resize', viewportChanged)
      window.visualViewport?.removeEventListener('resize', viewportChanged)
      window.visualViewport?.removeEventListener('scroll', measure)
    }
  }, [active])

  const flushMeasure = () => {
    const measure = pendingMeasure.current
    pendingMeasure.current = null
    if (measure) requestAnimationFrame(measure)
  }
  const resetDrag = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    removePointerListeners.current?.()
    removePointerListeners.current = null
    d.strip?.removeAttribute('data-dragging')
    const el = tray.current
    if (el) {
      el.style.transform = ''
      el.dataset.dragging = 'false'
      try { if (el.hasPointerCapture(d.id)) el.releasePointerCapture(d.id) } catch { /* already released */ }
    }
    setDragging(false)
    flushMeasure()
  }
  cancelGesture.current = resetDrag
  useEffect(() => {
    setEditing(null)
    resetDrag()
  }, [active, suspended, textOnly])
  useEffect(() => { if (drag.current?.mode !== 'drag') resetDrag() }, [bounds])
  useEffect(() => () => {animation.current?.cancel();removePointerListeners.current?.()}, [])

  const visualRect = (el: HTMLElement): TabletPenRect => {
    const r = el.getBoundingClientRect()
    return { x:r.left, y:r.top, w:r.width, h:r.height }
  }
  const updatePlacement = (next: TabletPenPlacement, before?: TabletPenRect) => {
    fromRect.current = before ?? (tray.current ? visualRect(tray.current) : null)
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
    const after = visualRect(el)
    if (!after.w || !after.h) return
    const scale = uiZoom()
    const dx = (before.x + before.w / 2 - after.x - after.w / 2) / scale
    const dy = (before.y + before.h / 2 - after.y - after.h / 2) / scale
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5) return
    animation.current = el.animate([
      { transform: `translate3d(${dx}px,${dy}px,0)` },
      { transform: 'translate3d(0,0,0)' },
    ], { duration: 160, easing: 'cubic-bezier(.18,.82,.24,1)' })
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

  const paintDrag = (d: Drag, clientX: number, clientY: number) => {
    const el = tray.current
    if (!el) return
    // Pointer coordinates, bounds and layout are all cached in viewport units.
    // No DOM geometry reads or React setState in this hot path.
    const x = tabletClamp(d.origin.x + clientX - d.x, d.bounds.left, d.bounds.right - d.origin.w)
    const y = tabletClamp(d.origin.y + clientY - d.y, d.bounds.top, d.bounds.bottom - d.origin.h)
    d.current = {x, y, w:d.origin.w, h:d.origin.h}
    el.style.transform = `translate3d(${(x - d.layout.x) / d.zoom}px,${(y - d.layout.y) / d.zoom}px,0)`
  }

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = tray.current
    if (event.button !== 0 || !event.isPrimary || !enabled || !el || !bounds || !rect) return
    if (drag.current) resetDrag()
    suppressClickUntil.current = 0
    // Grabbing an animating tray starts at its actual painted location.
    // Sample once before canceling the settling animation; no jump on contact.
    const origin = visualRect(el)
    animation.current?.cancel()
    const strip = event.target instanceof Element ? event.target.closest<HTMLElement>('.reader-strip-scroll') : null
    const inStrip = Boolean(strip)
    drag.current = {
      id:event.pointerId, x:event.clientX, y:event.clientY, origin, current:origin,
      layout:rect, bounds:{...bounds}, zoom, inStrip, strip, vertical, mode:'pending',
      scrollOffset: strip ? (vertical ? strip.scrollTop : strip.scrollLeft) : 0, pointerType:event.pointerType,
      button: event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null,
    }
    el.style.transform = `translate3d(${(origin.x - rect.x) / zoom}px,${(origin.y - rect.y) / zoom}px,0)`
    // The native capture window listener is the fallback when drivers do not
    // honor pointer capture or the first mouse move leaves the thin tray.
    const moved = (e: PointerEvent) => moveDrag(e)
    const released = (e: PointerEvent) => finishDrag(e,true)
    const cancelled = (e: PointerEvent) => finishDrag(e,false)
    window.addEventListener('pointermove',moved,{capture:true,passive:false})
    window.addEventListener('pointerup',released,true)
    window.addEventListener('pointercancel',cancelled,true)
    const blurred = () => resetDrag()
    window.addEventListener('blur',blurred)
    removePointerListeners.current = () => {
      window.removeEventListener('pointermove',moved,true)
      window.removeEventListener('pointerup',released,true)
      window.removeEventListener('pointercancel',cancelled,true)
      window.removeEventListener('blur',blurred)
    }
    // Do not capture a pending strip gesture: native same-axis touch scrolling
    // while this gesture owns mouse strip scrolling.
    // Tablet mouse strip scrolling is also handled here: one gesture owner,
    // with the same native window fallback. Touch axis stays native.
    if (inStrip && event.pointerType === 'mouse') event.stopPropagation()
    if ((!inStrip || event.pointerType === 'mouse') && event.target instanceof Element) {
      try { (event.target.closest('button') ?? event.target).setPointerCapture(event.pointerId) } catch { /* optional */ }
    }
  }
  const scrollStrip = (d: Drag, event: PointerEvent) => {
    if (d.pointerType !== 'mouse' || !d.strip) return
    event.preventDefault()
    event.stopPropagation()
    const delta = d.vertical ? event.clientY-d.y : event.clientX-d.x
    if (d.vertical) d.strip.scrollTop = d.scrollOffset-delta/d.zoom
    else d.strip.scrollLeft = d.scrollOffset-delta/d.zoom
  }
  const moveDrag = (event: PointerEvent) => {
    const d = drag.current, el = tray.current
    if (!d || d.id !== event.pointerId || !el) return
    if (d.mode === 'scroll') {scrollStrip(d,event); return}
    const dx = event.clientX - d.x, dy = event.clientY - d.y
    if (d.mode === 'pending') {
      if (Math.hypot(dx, dy) < 3) return
      if (d.inStrip) {
        const along = Math.abs(d.vertical ? dy : dx), across = Math.abs(d.vertical ? dx : dy)
        if (Math.max(along, across) < 5) return
        if (along >= across) {
          d.mode = 'scroll'; el.style.transform = ''
          if (d.pointerType === 'mouse') {
            d.strip?.setAttribute('data-dragging','true')
            try {el.setPointerCapture(d.id)} catch { /* window capture fallback */ }
            scrollStrip(d,event)
          }
          return
        }
      }
      d.mode = 'drag'
      el.dataset.dragging = 'true'
      setDragging(true)
      closeEditing()
      try { el.setPointerCapture(event.pointerId) } catch { /* optional */ }
    }
    if (d.mode === 'drag') {
      event.preventDefault()
      event.stopPropagation()
      paintDrag(d,event.clientX,event.clientY)
    }
  }
  const finishDrag = (event: PointerEvent, commit: boolean) => {
    const d = drag.current, el = tray.current
    if (!d || d.id !== event.pointerId || !el) return
    drag.current = null
    removePointerListeners.current?.()
    removePointerListeners.current = null
    if (d.mode !== 'drag') {
      // Some touch drivers omit their synthetic click immediately after a
      // captured snap. A genuine stationary touch on a button activates it
      // once here; the following physical click (if any) is suppressed.
      if (commit && d.mode === 'pending' && d.pointerType === 'touch' && d.button?.isConnected && !d.button.disabled && event.target instanceof Node && d.button.contains(event.target) && Math.hypot(event.clientX-d.x,event.clientY-d.y)<6) {
        suppressClickUntil.current=performance.now()+350
        event.preventDefault(); event.stopPropagation()
        d.button.click()
      }
      if (d.mode === 'scroll' && d.pointerType === 'mouse') {
        event.preventDefault(); event.stopPropagation()
        suppressClickUntil.current = performance.now()+350
        d.strip?.removeAttribute('data-dragging')
        try {if(el.hasPointerCapture(d.id))el.releasePointerCapture(d.id)}catch{ /* already released */ }
      }
      el.style.transform = ''
      flushMeasure()
      return
    }
    event.stopPropagation()
    event.preventDefault()
    if (commit) paintDrag(d,event.clientX,event.clientY)
    el.dataset.dragging = 'false'
    setDragging(false)
    try { if (el.hasPointerCapture(d.id)) el.releasePointerCapture(d.id) } catch { /* already released */ }
    suppressClickUntil.current = performance.now() + 350
    if (commit) updatePlacement(snapTabletPenRect(d.bounds, placement, d.current, d.zoom, textOnly),d.current)
    else el.style.transform = ''
    flushMeasure()
  }
  const guardClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (performance.now() < suppressClickUntil.current && (event.detail !== 0 || (event.nativeEvent instanceof PointerEvent && Boolean(event.nativeEvent.pointerType)))) {
      suppressClickUntil.current = 0
      event.preventDefault()
      event.stopPropagation()
    }
  }
  const edit = (key: TabletTool, button: HTMLElement) => {
    anchor.current = button
    if (selected !== key) pick(key)
    setEditing(prev => prev === key ? null : key)
  }

  const positionStyle: CSSProperties = rect ? { left: rect.x / zoom, top: rect.y / zoom, width: rect.w / zoom, height: rect.h / zoom } : {}
  const scrimStyle: CSSProperties = bounds ? { left: bounds.left / zoom, top: bounds.top / zoom, width: Math.max(0, bounds.right - bounds.left) / zoom, height: Math.max(0, bounds.bottom - bounds.top) / zoom } : {}
  return <div ref={root} className="tablet-pen-layer" data-active={enabled}>
    {editing && enabled && <button type="button" className="tablet-pen-dismiss" aria-label="关闭画笔设置" style={scrimStyle} onClick={closeEditing} />}
    <div ref={tray} className="mobile-pen-bar tablet-pen-tray" id={itemsId}
      role="toolbar" aria-label="阅读标注笔盒" aria-orientation={vertical ? 'vertical' : 'horizontal'}
      data-dock={placement.dock} data-collapsed={placement.collapsed} data-dragging={dragging}
      aria-hidden={!enabled} style={positionStyle}
      onPointerDownCapture={startDrag}
      onClickCapture={guardClick} onContextMenuCapture={event => {if(drag.current?.mode === 'drag' || performance.now()<suppressClickUntil.current){event.preventDefault();event.stopPropagation()}}}>
      <button type="button" className="tablet-pen-handle"
        title={placement.collapsed ? '展开笔盒 · 拖动吸附' : '折叠笔盒 · 任意方向拖动握把'}
        aria-label={placement.collapsed ? '展开笔盒' : '折叠笔盒'} aria-expanded={!placement.collapsed}
        tabIndex={enabled ? 0 : -1}
        onClick={() => {
          updatePlacement({ ...placement, collapsed: !placement.collapsed })
        }}><PenTool aria-hidden="true" /></button>
      {!placement.collapsed && <>
        <button type="button" className="tablet-pen-browse" data-tool="hand" aria-label="浏览"
          aria-pressed={tool === 'hand' || !tool} title="浏览：恢复普通阅读与划词 · 拖动移动笔盒"
          onClick={() => {closeEditing(); if (tool !== null) onPick(tool)}}><PdfToolIcon tool="hand" /></button>
        <ReaderScrollStrip className="tablet-pen-strip" axis={vertical ? 'y' : 'x'} active={selected && selected !== 'hand' ? slotId(selected) : selected} label="滑动查看更多标注工具">
          {(textOnly ? textTools : tabletBrushes ? tools : desktopTools).map(key => <button key={key} type="button"
            className="tablet-pen-button pdf-annot-tool-btn" data-tool={slotId(key)} data-brush={isTabletInkBrush(key) ? key : undefined} aria-label={label(key)}
            aria-pressed={selected === key} aria-expanded={editing === key} aria-haspopup={key === 'lasso' ? undefined : "dialog"}
            title={key === 'lasso' ? '套索：圈选后拖动，右下角缩放' : label(key)+' · 再次点击编辑；横跨笔盒拖动位置'}
            onClick={event => { if (key === 'lasso') {closeEditing();pick(key)} else if (selected === key) edit(key, event.currentTarget); else {closeEditing(); pick(key)} }}
            onContextMenu={event => { event.preventDefault(); key !== 'lasso' && edit(key, event.currentTarget) }}>
            <span className="tablet-pen-nib">{key === 'lasso' ? <PdfToolIcon tool={key} /> : <PdfPen tool={key} ink={key === 'eraser' ? '#fa8087' : (penPrefs(key).inkHex ?? ANNOTATION_COLOR_HEX[penPrefs(key).color])} />}</span>
          </button>)}
        </ReaderScrollStrip>
      </>}
    </div>
    {editing && enabled && <section ref={panel} className="tablet-pen-settings" role="dialog" aria-label={label(editing)+'设置'}>
      <button type="button" className="tablet-pen-settings-close" aria-label="关闭画笔设置" onClick={() => {closeEditing(); anchor.current?.focus()}}><X /></button>
      {editing === 'eraser' ? textOnly ? <><div className="pen-panel-title"><span /><strong>文本橡皮</strong><span /></div><p>点击已有标注擦除，可撤销恢复。</p></> : <EraserSettings /> : editing !== 'lasso' ? <PenSettings tool={editing} /> : null}
    </section>}
  </div>
}
