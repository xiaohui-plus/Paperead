/** Pointer sampling and one page-local SVG overlay. No React state or layout reads on the hot path. */
export interface InkPoint { x: number; y: number }
export interface InkStyle { color: string; width: number; opacity: number }
export type InkTool = 'pen' | 'marker' | 'rect' | 'laser'
export interface InkPointerSample { clientX: number; clientY: number }
const SVG_NS = 'http://www.w3.org/2000/svg'
const roundUnit = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1e6) / 1e6
const samePoint = (a: InkPoint, b: InkPoint) => a.x === b.x && a.y === b.y

export function pointInRect(sample: InkPointerSample, rect: DOMRectReadOnly): InkPoint {
  return {
    x: roundUnit((sample.clientX - rect.left) / Math.max(1, rect.width)),
    y: roundUnit((sample.clientY - rect.top) / Math.max(1, rect.height)),
  }
}

/** Chromium delivers additional actual pen/touch samples in a coalesced event. */
export function pointerSamples(event: PointerEvent): InkPointerSample[] {
  let samples: PointerEvent[] = []
  try { samples = event.getCoalescedEvents?.() ?? [] } catch { /* unavailable on some input stacks */ }
  const last = samples[samples.length - 1]
  // Some drivers report the newest position separately. Never lose that endpoint.
  return last && last.clientX === event.clientX && last.clientY === event.clientY
    ? samples : [...samples, event]
}

export function rectangleOutline(a: InkPoint, b: InkPoint): InkPoint[] {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x)
  const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y)
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y0 }]
}

const encode = (point: InkPoint) => `${point.x},${point.y}`

/** An independent per-stroke buffer. All samples are collected synchronously;
 * only the SVG attribute write is RAF-gated. Serialize each freehand vertex once,
 * not the entire growing point array for every pointermove.
 */
export class InkTrace {
  readonly element: SVGSVGElement
  readonly shape: SVGPolylineElement
  readonly points: InkPoint[]
  readonly tool: InkTool
  readonly style: InkStyle
  private readonly straight: boolean
  private frameRequest: number | null = null
  private encoded: string
  constructor(frame: HTMLElement, tool: InkTool, first: InkPoint, style: InkStyle, straight: boolean) {
    this.tool = tool
    this.style = style
    this.straight = straight || tool === 'rect'
    this.points = [first]
    this.encoded = encode(first)
    const element = document.createElementNS(SVG_NS, 'svg')
    element.classList.add('pdf-draw-layer')
    element.dataset.pdfLiveInk = tool
    element.setAttribute('viewBox', '0 0 1 1')
    element.setAttribute('preserveAspectRatio', 'none')
    element.setAttribute('aria-hidden', 'true')
    const shape = document.createElementNS(SVG_NS, 'polyline')
    shape.setAttribute('fill', 'none')
    shape.setAttribute('stroke', style.color)
    shape.setAttribute('stroke-width', String(style.width))
    shape.setAttribute('stroke-opacity', String(style.opacity))
    shape.setAttribute('stroke-linecap', 'round')
    shape.setAttribute('stroke-linejoin', 'round')
    shape.setAttribute('vector-effect', 'non-scaling-stroke')
    if (tool === 'marker') shape.style.mixBlendMode = 'multiply'
    if (tool === 'laser') {
      shape.classList.add('pdf-laser-live')
      shape.style.filter = `drop-shadow(0 0 2px ${style.color})`
    }
    element.append(shape)
    this.element = element
    this.shape = shape
    this.flush()
    frame.append(element)
  }
  add(point: InkPoint, rect: DOMRectReadOnly, final = false): boolean {
    const list = this.points
    const last = list[list.length - 1]
    if (samePoint(last, point)) return false
    if (this.straight) {
      list[1] = point
    } else {
      const dx = (last.x - point.x) * rect.width
      const dy = (last.y - point.y) * rect.height
      // Keep subpixel precision without accumulating near-identical vertices.
      // The release sample is always retained, even below this threshold.
      if (!final && dx * dx + dy * dy < .25) return false
      list.push(point)
      this.encoded += ' ' + encode(point)
    }
    return true
  }
  private render() {
    const list = this.points
    if (this.tool === 'rect') {
      this.shape.setAttribute('points', rectangleOutline(list[0], list[1] ?? list[0]).map(encode).join(' '))
    } else if (list.length === 1) {
      // A tap leaves a true dot; identical tiny segment convention to persisted InkStroke.
      this.shape.setAttribute('points', `${encode(list[0])} ${list[0].x + .0001},${list[0].y}`)
    } else {
      this.shape.setAttribute('points', this.straight ? `${encode(list[0])} ${encode(list[1])}` : this.encoded)
    }
  }
  requestPaint() {
    if (this.frameRequest !== null) return
    this.frameRequest = window.requestAnimationFrame(() => {
      this.frameRequest = null
      this.render()
    })
  }
  flush() {
    if (this.frameRequest !== null) {
      window.cancelAnimationFrame(this.frameRequest)
      this.frameRequest = null
    }
    this.render()
  }
  finishLaser() {
    this.flush()
    this.shape.classList.remove('pdf-laser-live')
    this.shape.classList.add('pdf-laser-stroke')
  }
  dispose() {
    if (this.frameRequest !== null) window.cancelAnimationFrame(this.frameRequest)
    this.frameRequest = null
    this.element.remove()
  }
}

/** Stable bounds until the frame or its viewport actually moves/resizes. */
export class InkBounds {
  private dirty = false
  private observer: ResizeObserver | null = null
  private value: DOMRect
  private readonly frame: HTMLElement
  private invariantSize: { width: number; height: number }
  constructor(frame: HTMLElement, rect: DOMRect) {
    this.frame = frame
    this.value = rect
    this.invariantSize = { width: frame.offsetWidth, height: frame.offsetHeight }
    window.addEventListener('scroll', this.invalidate, { passive: true, capture: true })
    window.addEventListener('resize', this.invalidate, { passive: true })
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        // The initial callback is not a resize. Avoid measuring the same frame twice.
        const width = this.frame.offsetWidth, height = this.frame.offsetHeight
        if (width !== this.invariantSize.width || height !== this.invariantSize.height) {
          this.invariantSize = { width, height }
          this.invalidate()
        }
      })
      this.observer.observe(frame)
    }
  }
  invalidate = () => { this.dirty = true }
  get(): DOMRect {
    if (this.dirty) {
      this.value = this.frame.getBoundingClientRect()
      this.dirty = false
    }
    return this.value
  }
  dispose() {
    this.observer?.disconnect()
    window.removeEventListener('scroll', this.invalidate, true)
    window.removeEventListener('resize', this.invalidate)
  }
}
