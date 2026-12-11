import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { PdfRect } from '../lib/library'
import {
  comparePdfCarets,
  layoutPdfText,
  runSeparator,
  selectPdfText,
  type TextBox,
  type TextCaret,
  type TextLine,
  type TextRun,
} from '../lib/pdfSelectionLayout'

export interface SelectedPdfPage {
  page: number
  quote: string
  rects: PdfRect[]
}

export interface TranslatedPdfSelection {
  pages: SelectedPdfPage[]
  page: number
  quote: string
  rect: DOMRect
}

interface PageRun extends TextRun {
  node: Text
  rtl: boolean
  caretX?: Map<number, number>
}

interface TextPage {
  page: number
  frame: HTMLElement
  aspect: number
  lines: TextLine<PageRun>[]
  /** 文本节点 → (行, run) 的索引：原生 caret 命中后可 O(1) 回到几何模型。 */
  byNode: Map<Node, { line: number; run: number }>
}

interface PageCaret extends TextCaret {
  page: number
}

interface Drag {
  from: PageCaret | null
  to: PageCaret | null
  startX: number
  startY: number
  x: number
  y: number
  moved: boolean
  pointerId: number
}

const NO_PAGES: SelectedPdfPage[] = []
const PAGE_FRAME = '.pdf-page-frame'

function pageNumber(frame: HTMLElement): number {
  return Number(frame.closest<HTMLElement>('.pdf-page')?.dataset.page)
}

function pageBox(rect: DOMRect, frame: DOMRect): TextBox {
  return {
    left: (rect.left - frame.left) / frame.width,
    right: (rect.right - frame.left) / frame.width,
    top: (rect.top - frame.top) / frame.width,
    bottom: (rect.bottom - frame.top) / frame.width,
  }
}

function runRange(run: PageRun, start: number, end: number): DOMRect {
  const range = document.createRange()
  range.setStart(run.node, start)
  range.setEnd(run.node, end)
  return range.getBoundingClientRect()
}

function offsetAt(run: PageRun, clientX: number, nearest = true): number {
  // Find the nearest actual caret, including mixed-width Latin and CJK glyphs.
  const offsets = [0]
  for (const character of run.text) offsets.push(offsets[offsets.length - 1] + character.length)
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const char = runRange(run, offsets[mid], offsets[mid + 1])
    const edge = nearest ? (char.left + char.right) / 2 : run.rtl ? char.left : char.right
    if (run.rtl ? clientX >= edge : clientX <= edge) high = mid
    else low = mid + 1
  }
  return offsets[low]
}

function hitText(page: TextPage, clientX: number, clientY: number, strict = false): PageCaret | null {
  const frame = page.frame.getBoundingClientRect()
  const x = (clientX - frame.left) / frame.width
  const y = (clientY - frame.top) / frame.width
  let best: { line: number; run: number; distance: number } | null = null
  for (const [index, line] of page.lines.entries()) {
    const tolerance = (line.bottom - line.top) * 0.32
    const margin = strict ? 0 : tolerance
    if (y < line.top - margin || y > line.bottom + margin || x < line.left - margin || x > line.right + margin) continue
    for (const [runIndex, run] of line.runs.entries()) {
      const dx = Math.max(0, run.left - x, x - run.right)
      const dy = Math.abs(y - (run.top + run.bottom) / 2)
      const distance = dx + dy
      if (dx <= tolerance && dy <= (run.bottom - run.top) * 0.5 + tolerance && (!best || distance < best.distance)) {
        best = { line: index, run: runIndex, distance }
      }
    }
  }
  if (!best) return null
  const run = page.lines[best.line].runs[best.run]
  const offset = offsetAt(run, clientX)
  if (offset > 0 && offset < run.text.length) {
    // Keep the exact edge if scrolling unmounts this page's text layer during a cross-page drag.
    run.caretX ??= new Map()
    const caret = runRange(run, offset, offset)
    run.caretX.set(offset, (caret.left - frame.left) / frame.width)
  }
  return { page: page.page, line: best.line, run: best.run, offset }
}

/**
 * 拖动过程中每帧调用的快路径：直接用浏览器原生 caret 命中（O(1)），
 * 再借 byNode 索引回到几何模型，避免每帧遍历整页 run 并逐个 getClientRects。
 * 命中不在本页文本层（例如落在页边距/栏缝空白）时返回 null，由调用方回退慢路径。
 */
function hitTextFast(page: TextPage, clientX: number, clientY: number): PageCaret | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  const range = doc.caretRangeFromPoint?.(clientX, clientY)
  if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
    node = range.startContainer
    offset = range.startOffset
  } else {
    const pos = doc.caretPositionFromPoint?.(clientX, clientY)
    if (pos && pos.offsetNode.nodeType === Node.TEXT_NODE) {
      node = pos.offsetNode
      offset = pos.offset
    }
  }
  if (!node || !page.frame.contains(node)) return null
  const loc = page.byNode.get(node)
  if (!loc) return null
  const run = page.lines[loc.line]?.runs[loc.run]
  if (!run) return null
  return { page: page.page, line: loc.line, run: loc.run, offset: Math.min(offset, run.text.length) }
}

function selectionBetween(models: Map<number, TextPage>, from: PageCaret, to: PageCaret): SelectedPdfPage[] {
  if ((from.page - to.page || comparePdfCarets(from, to)) > 0) [from, to] = [to, from]
  const pages: SelectedPdfPage[] = []
  for (let page = from.page; page <= to.page; page++) {
    const model = models.get(page)
    if (!model?.lines.length) continue
    const lastLine = model.lines.length - 1
    const lastRun = model.lines[lastLine].runs.length - 1
    const parts = selectPdfText(
      model.lines,
      page === from.page ? from : { line: 0, run: 0, offset: 0 },
      page === to.page ? to : { line: lastLine, run: lastRun, offset: model.lines[lastLine].runs[lastRun].text.length },
      from.page === to.page,
    )
    const quote = parts.map((part) => part.before + part.text).join('').trim()
    if (!quote) continue
    const frame = model.frame.getBoundingClientRect()
    const rects: PdfRect[] = []
    let lineIndex = -1
    for (const part of parts) {
      const run = part.run
      const wholeRun = part.start === 0 && part.end === run.text.length
      let box: TextBox = run
      if (!wholeRun && run.node.isConnected && frame.width) {
        box = pageBox(runRange(run, part.start, part.end), frame)
      } else if (!wholeRun) {
        const leftOffset = run.rtl ? part.end : part.start
        const rightOffset = run.rtl ? part.start : part.end
        box = { ...run, left: run.caretX?.get(leftOffset) ?? run.left, right: run.caretX?.get(rightOffset) ?? run.right }
      }
      const line = model.lines[part.line]
      const x = Math.max(0, box.left)
      const right = Math.min(1, box.right)
      const y = Math.max(0, line.top / model.aspect)
      const bottom = Math.min(1, line.bottom / model.aspect)
      if (right <= x || bottom <= y) continue
      const previous = rects[rects.length - 1]
      if (previous && lineIndex === part.line && x - (previous.x + previous.w) <= (line.bottom - line.top) * 0.85) {
        previous.w = Math.max(previous.x + previous.w, right) - previous.x
      } else {
        rects.push({ x, y, w: right - x, h: bottom - y })
      }
      lineIndex = part.line
    }
    if (rects.length) pages.push({ page, quote, rects })
  }
  return pages
}

function edgeSpeed(position: number, start: number, end: number): number {
  const zone = 36
  if (position < start + zone) return -Math.min(26, (start + zone - position) / 2)
  if (position > end - zone) return Math.min(26, (position - end + zone) / 2)
  return 0
}

export function useTranslatedPdfSelection({
  enabled, documentKey, root, tables, onCommit,
}: {
  enabled: boolean
  documentKey: string | null | undefined
  root: RefObject<HTMLDivElement | null>
  tables: Map<number, TextBox[]>
  onCommit: (selection: TranslatedPdfSelection) => void
}) {
  const cache = useRef(new WeakMap<Element, TextPage>())
  const models = useRef(new Map<number, TextPage>())
  const drag = useRef<Drag | null>(null)
  const capture = useRef<{ element: HTMLElement; id: number } | null>(null)
  const animation = useRef<number | null>(null)
  const current = useRef<SelectedPdfPage[]>(NO_PAGES)
  const [pages, setPages] = useState<SelectedPdfPage[]>(NO_PAGES)
  const commit = useRef(onCommit)
  commit.current = onCommit
  const tablesRef = useRef(tables)
  tablesRef.current = tables

  const publish = useCallback((next: SelectedPdfPage[]) => {
    current.current = next
    setPages(next)
  }, [])

  const stop = useCallback(() => {
    drag.current = null
    if (animation.current !== null) cancelAnimationFrame(animation.current)
    animation.current = null
    const held = capture.current
    capture.current = null
    if (held?.element.hasPointerCapture(held.id)) held.element.releasePointerCapture(held.id)
    models.current.clear()
  }, [])

  const clear = useCallback(() => {
    stop()
    publish(NO_PAGES)
  }, [publish, stop])

  useEffect(() => {
    cache.current = new WeakMap()
    clear()
    return stop
  }, [enabled, documentKey, tables, clear, stop])

  const modelAt = useCallback((frame: HTMLElement): TextPage | null => {
    const layer = frame.querySelector('.textLayer')
    const marker = layer?.querySelector('.endOfContent')
    if (!layer || !marker) return null
    const cached = cache.current.get(marker)
    if (cached) return cached
    const box = frame.getBoundingClientRect()
    if (!box.width || !box.height) return null
    const runs: PageRun[] = []
    for (const span of layer.querySelectorAll('span')) {
      const node = span.firstChild
      if (!(node instanceof Text) || !node.data.trim()) continue
      const rect = span.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      runs.push({ ...pageBox(rect, box), node, text: node.data, rtl: span.dir === 'rtl' })
    }
    const page = pageNumber(frame)
    const lines = layoutPdfText(runs, tablesRef.current.get(page) ?? [])
    const byNode = new Map<Node, { line: number; run: number }>()
    for (const [line, runsOfLine] of lines.entries()) {
      for (const [run, item] of runsOfLine.runs.entries()) byNode.set(item.node, { line, run })
    }
    const model = { page, frame, aspect: box.height / box.width, lines, byNode }
    cache.current.set(marker, model)
    return model
  }, [])

  const finish = useCallback((focus: PageCaret, forward: boolean) => {
    const selected = current.current
    const end = forward ? selected[selected.length - 1] : selected[0]
    const frame = end && models.current.get(end.page)?.frame
    if (!end || !frame) return
    const rect = forward ? end.rects[end.rects.length - 1] : end.rects[0]
    const box = frame.getBoundingClientRect()
    commit.current({
      pages: selected,
      page: selected.some(({ page }) => page === focus.page) ? focus.page : end.page,
      quote: selected.map(({ quote }) => quote).join('\n\n'),
      rect: new DOMRect(box.left + rect.x * box.width, box.top + rect.y * box.height, rect.w * box.width, rect.h * box.height),
    })
  }, [])

  useEffect(() => {
    if (!enabled) return

    const update = (force = false) => {
      const active = drag.current
      const scroller = root.current
      if (!active?.moved || !scroller) return
      const viewport = scroller.getBoundingClientRect()
      const y = Math.min(viewport.bottom - 2, Math.max(viewport.top + 1, active.y))
      const frame = document.elementFromPoint(active.x, y)?.closest<HTMLElement>(PAGE_FRAME)
      if (!frame || !scroller.contains(frame)) return
      const model = modelAt(frame)
      if (!model) return
      models.current.set(model.page, model)
      const next = hitTextFast(model, active.x, y) ?? hitText(model, active.x, y, true)
      // A gap between lines, cells, columns, or pages leaves the last valid end in place.
      if (!next) return
      const start = active.from ?? next
      active.from = start
      if (!force && active.to && next.page === active.to.page && comparePdfCarets(next, active.to) === 0) return
      for (let page = Math.min(next.page, start.page); page <= Math.max(next.page, start.page); page++) {
        if (models.current.has(page)) continue
        const frame = scroller.querySelector<HTMLElement>(`.pdf-page[data-page="${page}"] ${PAGE_FRAME}`)
        const intermediate = frame && modelAt(frame)
        if (!intermediate) return
        models.current.set(page, intermediate)
      }
      active.to = next
      publish(selectionBetween(models.current, start, next))
    }

    const tick = () => {
      animation.current = null
      const active = drag.current
      const scroller = root.current
      if (!active?.moved || !scroller) return
      const box = scroller.getBoundingClientRect()
      const x = active.x >= box.left && active.x <= box.right && scroller.scrollWidth > scroller.clientWidth
        ? edgeSpeed(active.x, box.left, box.right) : 0
      const y = active.x >= box.left && active.x <= box.right ? edgeSpeed(active.y, box.top, box.bottom) : 0
      if (x || y) scroller.scrollBy(x, y)
      update()
      if (x || y) animation.current = requestAnimationFrame(tick)
    }

    const onMove = (event: globalThis.PointerEvent) => {
      const active = drag.current
      if (!active || event.pointerId !== active.pointerId) return
      const scroller = root.current
      active.x = event.clientX
      active.y = event.clientY
      if (!active.moved && Math.hypot(active.x - active.startX, active.y - active.startY) < 3) return
      if (!active.moved && scroller) {
        scroller.setPointerCapture(event.pointerId)
        capture.current = { element: scroller, id: event.pointerId }
      }
      active.moved = true
      if (animation.current === null) animation.current = requestAnimationFrame(tick)
    }

    const onUp = (event: globalThis.PointerEvent) => {
      const active = drag.current
      if (!active || event.pointerId !== active.pointerId) return
      active.x = event.clientX
      active.y = event.clientY
      if (active.moved) update(true)
      if (active.moved && active.from && active.to) {
        const forward = (active.to.page - active.from.page || comparePdfCarets(active.to, active.from)) >= 0
        finish(active.to, forward)
      }
      stop()
    }

    const onCancel = (event: globalThis.PointerEvent) => {
      if (drag.current?.pointerId === event.pointerId) clear()
    }

    const onCopy = (event: ClipboardEvent) => {
      const active = document.activeElement
      if (active?.closest('input, textarea, [contenteditable="true"]') || !window.getSelection()?.isCollapsed) return
      const text = current.current.map(({ quote }) => quote).join('\n\n')
      if (text && event.clipboardData) {
        event.clipboardData.setData('text/plain', text)
        event.preventDefault()
      }
    }

    const onBlur = () => { if (drag.current) clear() }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('lostpointercapture', onCancel)
    window.addEventListener('blur', onBlur)
    document.addEventListener('copy', onCopy)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('lostpointercapture', onCancel)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('copy', onCopy)
    }
  }, [enabled, root, modelAt, finish, clear, stop, publish])

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || event.button !== 0 || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return false
    const frame = (event.target as Element).closest<HTMLElement>(PAGE_FRAME)
    if (!frame || !root.current?.contains(frame)) return false
    clear()
    root.current.focus({ preventScroll: true })
    window.getSelection()?.removeAllRanges()
    event.preventDefault()
    const model = modelAt(frame)
    const from = model && (hitTextFast(model, event.clientX, event.clientY) ?? hitText(model, event.clientX, event.clientY))
    if (model) {
      models.current.set(model.page, model)
      drag.current = { from, to: from, moved: false, pointerId: event.pointerId,
        startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY }
    }
    return true
  }

  function selectClick(frame: HTMLElement, x: number, y: number, wholeLine: boolean) {
    const model = enabled && modelAt(frame)
    if (!model) return
    const hit = hitText(model, x, y)
    if (!hit) return
    const runs = model.lines[hit.line].runs
    let from: PageCaret = { ...hit, run: 0, offset: 0 }
    let to: PageCaret = { ...hit, run: runs.length - 1, offset: runs[runs.length - 1].text.length }
    if (!wholeLine) {
      let text = ''
      const starts = runs.map((run, index) => {
        if (index) text += runSeparator(runs[index - 1], run)
        const start = text.length
        text += run.text
        return start
      })
      const run = runs[hit.run]
      const box = frame.getBoundingClientRect()
      const hitOffset = Math.min(run.text.length - 1, offsetAt(run, x, false))
      const insideChar = x >= box.left + run.left * box.width && x <= box.left + run.right * box.width
      const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)
      const word = insideChar && segments.containing(starts[hit.run] + hitOffset)
      if (!word || /^\s+$/u.test(word.segment)) return
      const end = word.index + word.segment.length
      const runAt = (offset: number) => {
        const next = starts.findIndex((start) => start > offset)
        return next === -1 ? runs.length - 1 : next - 1
      }
      const first = runAt(word.index)
      const last = runAt(end - 1)
      from = { ...hit, run: first, offset: word.index - starts[first] }
      to = { ...hit, run: last, offset: end - starts[last] }
    }
    models.current.set(model.page, model)
    publish(selectionBetween(models.current, from, to))
    finish(to, true)
    stop()
  }

  return { pages, begin, clear, selectClick, isDragging: () => drag.current !== null }
}
