/** Geometry in CSS viewport pixels; only placement preferences are persisted. */
export type TabletPenEdge = 'top' | 'right' | 'bottom' | 'left'
export interface TabletPenPlacement { dock: TabletPenEdge; position: number; collapsed: boolean }
export interface TabletPenBounds { left: number; top: number; right: number; bottom: number }
export interface TabletPenRect { x: number; y: number; w: number; h: number }
export const TABLET_PEN_KEY = 'paperead.tabletPenDock'
const edges: TabletPenEdge[] = ['top', 'right', 'bottom', 'left']
export const tabletClamp = (v: number, low: number, high: number) => Math.max(low, Math.min(Math.max(low, high), v))
export const tabletVertical = (dock: TabletPenEdge) => dock === 'left' || dock === 'right'
export function readTabletPenPlacement(): TabletPenPlacement {
  const fallback: TabletPenPlacement = { dock: 'right', position: .42, collapsed: false }
  try {
    const raw = JSON.parse(localStorage.getItem(TABLET_PEN_KEY) ?? 'null')
    if (raw && edges.includes(raw.dock)) return {
      dock: raw.dock,
      position: typeof raw.position === 'number' && Number.isFinite(raw.position) ? tabletClamp(raw.position, 0, 1) : .42,
      collapsed: raw.collapsed === true,
    }
  } catch { /* optional storage */ }
  return fallback
}
export function tabletPenRect(bounds: TabletPenBounds, placement: TabletPenPlacement, zoom: number, textOnly: boolean): TabletPenRect {
  const width = Math.max(0, bounds.right - bounds.left), height = Math.max(0, bounds.bottom - bounds.top)
  const vertical = tabletVertical(placement.dock)
  const thickness = 46 * zoom
  // Limit the long dimension. The nested scroll strip exposes the remaining tools.
  const length = placement.collapsed ? thickness : (textOnly ? 264 : 300) * zoom
  const w = Math.min(width, vertical || placement.collapsed ? thickness : length)
  const h = Math.min(height, vertical && !placement.collapsed ? length : thickness)
  return {
    x: placement.dock === 'left' ? bounds.left : placement.dock === 'right' ? bounds.right - w : bounds.left + (width - w) * placement.position,
    y: placement.dock === 'top' ? bounds.top : placement.dock === 'bottom' ? bounds.bottom - h : bounds.top + (height - h) * placement.position,
    w, h,
  }
}
export function snapTabletPen(bounds: TabletPenBounds, placement: TabletPenPlacement, x: number, y: number, zoom: number, textOnly: boolean): TabletPenPlacement {
  const px = tabletClamp(x, bounds.left, bounds.right), py = tabletClamp(y, bounds.top, bounds.bottom)
  const distances: Record<TabletPenEdge, number> = { top: py - bounds.top, right: bounds.right - px, bottom: bounds.bottom - py, left: px - bounds.left }
  // Prefer the previous edge for exact corner ties, avoiding orientation jitter.
  const dock = [...edges].sort((a, b) => distances[a] - distances[b] || Number(b === placement.dock) - Number(a === placement.dock))[0]
  const target = tabletPenRect(bounds, { ...placement, dock }, zoom, textOnly)
  const vertical = tabletVertical(dock), length = vertical ? target.h : target.w
  const start = vertical ? bounds.top : bounds.left, end = vertical ? bounds.bottom : bounds.right
  const free = end - start - length
  const position = free > .5 ? tabletClamp(((vertical ? py : px) - start - length / 2) / free, 0, 1) : .5
  return { ...placement, dock, position }
}
