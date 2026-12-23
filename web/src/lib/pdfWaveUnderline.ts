import type { PdfRect } from './library'

const EDGE_EPS = 0.00015
const MAX_WORD_GAP = 0.018
const bottom = (r: PdfRect) => r.y + r.h
const right = (r: PdfRect) => r.x + r.w

/** Same baseline, not simply a matching y-coordinate. PDF text fragments on
 * one line can have different heights (font changes, superscript, CJK glyphs).
 * Anchor each row to a real fragment rather than the growing union, so adjacent
 * rows cannot gradually chain into one tall rectangle. */
function baselineScore(ref: PdfRect, box: PdfRect): number {
  const tall = Math.max(ref.h, box.h)
  const short = Math.min(ref.h, box.h)
  const overlap = Math.min(bottom(ref), bottom(box)) - Math.max(ref.y, box.y)
  if (overlap < short * .45) return Infinity
  const delta = Math.abs(bottom(ref) - bottom(box))
  const centers = Math.abs(ref.y + ref.h / 2 - box.y - box.h / 2)
  if (delta <= tall * .42 || (overlap >= short * .85 && centers <= tall * .4)) {
    return Math.min(delta, centers * 1.25)
  }
  return Infinity
}
function union(a: PdfRect, b: PdfRect): PdfRect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(right(a), right(b)) - x, h: Math.max(bottom(a), bottom(b)) - y }
}

/** Rendering-only line runs for one annotation. Compare a horizontal gap with
 * real line height (normalised coordinates use different x/y scales). Bridge
 * word gaps, never broad inter-column gutters. Across separate annotations
 * call with bridgeGaps=false: only overlapping/touching ranges are deduplicated.
 */
export function mergeWaveLineRects(rects: PdfRect[], pageAspect = .707, bridgeGaps = true): PdfRect[] {
  const aspect = Number.isFinite(pageAspect) && pageAspect > 0 ? pageAspect : .707
  const inputs = rects.filter(r => [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0)
    .map(r => ({ ...r }))
    .sort((a, b) => bottom(a) - bottom(b) || a.x - b.x)
  const rows: { ref: PdfRect; boxes: PdfRect[] }[] = []
  for (const box of inputs) {
    let best: (typeof rows)[number] | undefined
    let score = Infinity
    for (const row of rows) {
      const s = baselineScore(row.ref, box)
      if (s < score) { best = row; score = s }
    }
    if (best) {
      best.boxes.push(box)
      // A normal-sized, substantial fragment is a better baseline anchor than
      // an isolated short superscript; it remains a real, not unioned, box.
      if (box.h >= best.ref.h * 1.15 && box.w >= best.ref.w * .5) best.ref = box
    } else rows.push({ ref: box, boxes: [box] })
  }
  const result: PdfRect[] = []
  for (const row of rows) {
    const byX = row.boxes.sort((a, b) => a.x - b.x)
    let run = byX[0]
    if (!run) continue
    for (const box of byX.slice(1)) {
      const gap = box.x - right(run)
      // At most ~0.9 physical text heights, and at most 1.8% of page width.
      // The cap prevents large fonts or tall boxes from bridging a narrow gutter.
      const maxGap = bridgeGaps
        ? Math.min(MAX_WORD_GAP, Math.min(row.ref.h, box.h) / aspect * .9)
        : EDGE_EPS
      if (gap <= maxGap) run = union(run, box)
      else { result.push(run); run = box }
    }
    result.push(run)
  }
  return result.sort((a, b) => a.y - b.y || a.x - b.x)
}

/** Give a close following line priority over wave amplitude. The value is
 * relative to this line's own text height, so the cap scales with PDF zoom.
 * Some PDF fonts have overlapping metric boxes: keep a minimal hairline in
 * that degenerate case rather than drawing a tall wave over the next line. */
export function waveRoomRatio(rect: PdfRect, all: PdfRect[]): number | undefined {
  let nextTop = Infinity
  for (const candidate of all) {
    if (candidate === rect || right(candidate) <= rect.x + EDGE_EPS || candidate.x >= right(rect) - EDGE_EPS) continue
    if (baselineScore(rect, candidate) !== Infinity) continue
    if (bottom(candidate) <= bottom(rect) + Math.min(candidate.h, rect.h) * .3) continue
    nextTop = Math.min(nextTop, candidate.y)
  }
  if (!Number.isFinite(nextTop)) return undefined
  const ratio = (nextTop - bottom(rect)) / rect.h
  // Empty metric space: a 9%-of-line-height hairline remains discernible.
  return Math.max(.09, ratio)
}
