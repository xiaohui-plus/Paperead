import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

/** A single real scrolling viewport; keep nearby pages mounted and leave stable
 * placeholders for the rest. Native mouse wheel, touch and trackpad scrolling
 * are never intercepted. */
export function useContinuousPages(count: number, scrollRef: RefObject<HTMLDivElement | null>) {
  const [current, setCurrent] = useState(0)
  const [hot, setHot] = useState<Set<number>>(() => new Set([0, 1, 2]))
  useEffect(() => {
    const host = scrollRef.current
    if (!host || !count) return
    const items = Array.from(host.querySelectorAll<HTMLElement>('[data-preview-page]'))
    const indexOf = (el: Element) => Number((el as HTMLElement).dataset.previewPage)
    let frame = 0
    const sync = () => {
      frame = 0
      // Find the page occupying the viewport midpoint in O(log n), rather
      // than measuring every rendered page on every scroll.
      const viewport = host.getBoundingClientRect()
      const line = viewport.top + Math.min(viewport.height / 2, 240)
      let low = 0, high = items.length - 1, found = 0
      while (low <= high) {
        const mid = (low + high) >>> 1
        if (items[mid].getBoundingClientRect().top <= line) { found = mid; low = mid + 1 }
        else high = mid - 1
      }
      setCurrent(found)
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(sync) }
    const observer = new IntersectionObserver(entries => {
      setHot(prev => {
        const next = new Set(prev)
        let changed = false
        for (const entry of entries) {
          const i = indexOf(entry.target)
          if (entry.isIntersecting && !next.has(i)) { next.add(i); changed = true }
          if (!entry.isIntersecting && next.delete(i)) changed = true
        }
        return changed ? next : prev
      })
      onScroll()
    }, { root: host, rootMargin: '700px 0px', threshold: 0 })
    for (const item of items) observer.observe(item)
    host.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => { observer.disconnect(); host.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame) }
  }, [count, scrollRef])
  const jumpTo = useCallback((index: number) => {
    const host = scrollRef.current
    const target = host?.querySelector<HTMLElement>('[data-preview-page="' + index + '"]')
    if (!host || !target) return
    const scale = host.getBoundingClientRect().height / Math.max(1, host.offsetHeight) || 1
    host.scrollTo({ top: host.scrollTop + (target.getBoundingClientRect().top - host.getBoundingClientRect().top) / scale - 10, behavior: 'instant' })
    setCurrent(index)
    setHot(prev => new Set([...prev, index, Math.max(0,index-1), index+1]))
  }, [scrollRef])
  return { current, hot, jumpTo }
}

/** Optional hand mode and middle-mouse grip for continuous documents. Touch
 * keeps its system scroll behaviour, and normal left-button text selection
 * remains available when hand mode is off. */
export function usePreviewPan(enabled: boolean) {
  const drag = useRef<{ id: number; node: HTMLDivElement; x: number; y: number; top: number; left: number; scale: number; nextX: number; nextY: number } | null>(null)
  const frame = useRef(0)
  const paint = () => {
    frame.current = 0
    const d = drag.current
    if (!d) return
    d.node.scrollLeft = d.left - (d.nextX - d.x) / d.scale
    d.node.scrollTop = d.top - (d.nextY - d.y) / d.scale
  }
  const finish = (event?:ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || (event && event.pointerId !== d.id)) return
    if (event?.type === 'pointerup') { d.nextX=event.clientX; d.nextY=event.clientY }
    if (frame.current) cancelAnimationFrame(frame.current)
    paint()
    drag.current = null
    delete d.node.dataset.dragging
    try { if (d.node.hasPointerCapture(d.id)) d.node.releasePointerCapture(d.id) } catch { /* capture already ended */ }
  }
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); const d=drag.current;if(d)delete d.node.dataset.dragging;drag.current=null },[])
  return {
    'data-pan': enabled ? 'true' : undefined,
    onPointerDown: (event:ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType==='touch'||!event.isPrimary||!(event.button===1||(enabled&&event.button===0))) return
      if (event.button===0&&(event.target as HTMLElement).closest('button,input,a,select,textarea'))return
      const node=event.currentTarget
      if(node.scrollHeight<=node.clientHeight&&node.scrollWidth<=node.clientWidth)return
      event.preventDefault()
      try { node.setPointerCapture(event.pointerId) } catch { /* optional */ }
      const scale=node.getBoundingClientRect().height/Math.max(1,node.offsetHeight)||1
      drag.current={id:event.pointerId,node,x:event.clientX,y:event.clientY,top:node.scrollTop,left:node.scrollLeft,scale,nextX:event.clientX,nextY:event.clientY}
      node.dataset.dragging='true'
    },
    onPointerMove: (event:ReactPointerEvent<HTMLDivElement>) => {
      const d=drag.current;if(!d||d.id!==event.pointerId)return
      d.nextX=event.clientX;d.nextY=event.clientY
      if(!frame.current)frame.current=requestAnimationFrame(paint)
    },
    onPointerUp:finish,
    onPointerCancel:finish,
    onLostPointerCapture:finish,
  }
}
