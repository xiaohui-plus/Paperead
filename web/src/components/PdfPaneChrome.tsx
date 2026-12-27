import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { isMobileShell } from '../lib/mobile'
import { PdfZoomControl } from './PdfZoomControl'
import './pdf-pane-chrome.css'

type Side = 'source' | 'zh'
type Props = {
  side: Side
  page: number
  pageCount: number
  zoom: number
  onZoom: (value: number) => void
  ready?: boolean
  active?: boolean
  children: ReactNode
}

/** Local to the PDF viewport, never part of the movable main/pen toolbar.
 * Its anchor remains in the pane as the document scrolls or the divider moves. */
export function PdfPaneChrome({ side, page, pageCount, zoom, onZoom, ready = true, active = true, children }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const lens = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const pane = root.current, control = lens.current
    if (!active || !ready || !pane || !control) return
    const app = pane.closest<HTMLElement>('.app')
    let raf = 0
    let until = 0
    const measure = () => {
      const r = pane.getBoundingClientRect()
      const original = control.getBoundingClientRect()
      if (!r.width || !r.height || !original.width) return
      const uiScale = r.width / Math.max(pane.offsetWidth, 1)
      const gap = 7 * uiScale
      const loose = 5 * uiScale
      const highest = Math.max(0, r.height - original.height - gap)
      const farthest = Math.max(0, r.width - original.width - gap)
      const obstacles = [...(app?.querySelectorAll<HTMLElement>('.reader-main-shell,.pdf-annot-items,.tablet-pen-layer[data-active=true] .tablet-pen-tray,.tablet-reading-mode[data-active=true]') ?? [])]
        .map(el => el.getBoundingClientRect())
        .filter(b => b.width && b.height && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top)
      const ys = [gap, ...obstacles.map(b => b.bottom - r.top + loose)].filter(v => v >= 0 && v <= highest)
      const xs = [gap, ...obstacles.map(b => r.right - b.left + loose)].filter(v => v >= 0 && v <= farthest)
      const choices = ys.flatMap(y => xs.map(right => ({ y, right })))
        .sort((a,b) => (a.y + a.right * .85) - (b.y + b.right * .85))
      const fits = ({y,right}:{y:number;right:number}) => {
        const box = { top:r.top+y, bottom:r.top+y+original.height, right:r.right-right, left:r.right-right-original.width }
        return obstacles.every(b=>box.right+loose<=b.left || box.left-loose>=b.right || box.bottom+loose<=b.top || box.top-loose>=b.bottom)
      }
      const best = choices.find(fits) ?? {y:Math.min(highest,Math.max(gap,...obstacles.map(b=>b.bottom-r.top+loose))),right:Math.min(gap,farthest)}
      const top = (best.y / uiScale).toFixed(2)+'px', right = (best.right / uiScale).toFixed(2)+'px'
      if (control.style.top !== top) control.style.top = top
      if (control.style.right !== right) control.style.right = right
    }
    const floatingDrag = () => !!app?.querySelector('.tablet-reading-mode[data-dragging=true],.tablet-pen-tray[data-dragging=true]')
    const tick = () => {
      raf = 0
      if (floatingDrag()) return
      measure()
      if (performance.now() < until) raf = requestAnimationFrame(tick)
    }
    const schedule = () => {
      // Do not force page geometry measurement from each per-pointer transform.
      // PDF controls avoid the final floating position only after release.
      if (floatingDrag()) { if (raf) cancelAnimationFrame(raf); raf = 0; return }
      until = performance.now() + 350
      if (!raf) raf = requestAnimationFrame(tick)
    }
    const ro = new ResizeObserver(schedule)
    ro.observe(pane)
    ro.observe(control)
    app?.querySelectorAll<HTMLElement>('.reader-main-shell,.pdf-annot-items,.tablet-pen-layer[data-active=true] .tablet-pen-tray,.tablet-reading-mode[data-active=true]').forEach(el=>ro.observe(el))
    const mo = new MutationObserver(schedule)
    const topbar = app?.querySelector('.topbar')
    if (topbar) mo.observe(topbar,{subtree:true,childList:true,attributes:true,attributeFilter:['data-dock','data-collapsed','data-dragging','data-active','style']})
    window.addEventListener('resize',schedule)
    measure()
    return () => { ro.disconnect(); mo.disconnect(); window.removeEventListener('resize',schedule); if(raf)cancelAnimationFrame(raf) }
  },[ready,active])
  const label = side === 'source' ? '原文' : '译文'
  return (
    <div className="pdf-pane-chrome" data-zoom-pane={side} ref={root}>
      {children}
      {ready && (
        <div className="pdf-pane-zoom" ref={lens} aria-label={label+'页面控制'}>
          {!isMobileShell() && (
          <span className="pdf-pane-page" title={label+'当前页码'} aria-label={label+'第'+page+'页'+(pageCount ? '，共'+pageCount+'页' : '')}>
            <b>{page || 1}</b>{pageCount > 0 && <span>/{pageCount}</span>}
          </span>
          )}
          <PdfZoomControl label={label} value={zoom} onChange={onZoom} compact={isMobileShell()}/>
        </div>
      )}
    </div>
  )
}
