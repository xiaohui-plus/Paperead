// Pure helpers for non-blocking reader updates and bounded polling recovery.
export interface ReaderJobProgress {
  done: number
  total: number
  failed: number
  stage?: string
  stageDone?: number
  stageTotal?: number
}

export function stableJobProgress(previous: ReaderJobProgress | null, next: ReaderJobProgress): ReaderJobProgress {
  return previous && previous.done === next.done && previous.total === next.total &&
    previous.failed === next.failed && previous.stage === next.stage &&
    previous.stageDone === next.stageDone && previous.stageTotal === next.stageTotal ? previous : next
}

/** Polling is observation, not execution: retry only transport/rate-limit/server failures. */
export function translationPollDelay(error: unknown, failures: number): number | null {
  const status = typeof error === 'object' && error !== null && 'status' in error
    ? Number((error as { status: unknown }).status) : 0
  const transient = error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError') || [408, 425, 429].includes(status) || status >= 500 && status <= 599
  if (!transient || failures >= 4) return null
  return Math.min(12000, 1200 * 2 ** failures)
}

/** This is an estimate, never a deadline or a prerequisite for displaying the paper. */
export function translationEstimate(pages: number, blocks: number, cacheCold: boolean): string {
  const work = Math.max(1, pages) * 4 + Math.max(0, blocks) * 1.5
  const low = Math.max(30, work * 0.8)
  const high = Math.max(low + 20, work * 1.4)
  const format = (s: number) => {
    const value = Math.max(15, Math.round(s / 5) * 5)
    if (value < 60) return value + ' 秒'
    return (value / 60 < 10 ? (value / 60).toFixed(1).replace(/\.0$/, '') : Math.round(value / 60)) + ' 分钟'
  }
  return '预计 ' + format(low) + ' – ' + format(high) + (cacheCold ? ' · 首次准备资源可能更久' : '')
}

interface RectLike { top: number; bottom: number }

/** Reflow blocks are vertically ordered in DOM flow. Binary search bounds
 * instead of doing two synchronous layout reads for every paragraph per scroll.
 * The rect cache is deliberately scoped to a single measurement/frame. */
export function flowViewport(length: number, measure: (index: number) => RectLike, top: number, bottom: number, anchor: number) {
  const rects = new Map<number, RectLike>()
  const rect = (i: number) => {
    let result = rects.get(i)
    if (!result) { result = measure(i); rects.set(i, result) }
    return result
  }
  const first = (predicate: (r: RectLike) => boolean) => {
    let lo = 0, hi = length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (predicate(rect(mid))) hi = mid
      else lo = mid + 1
    }
    return lo
  }
  const start = first(r => r.bottom > top)
  const end = first(r => r.top >= bottom)
  const index = first(r => r.top > anchor) - 1
  return { start, end: Math.max(start, end), index }
}

export function lastFlowIndex(length: number, topOf: (index: number) => number, threshold: number): number {
  let lo = 0, hi = length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (topOf(mid) <= threshold) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
