/** 记住荧光笔/批注各自上一次使用的颜色，直接点击图标时复用。 */

import type { AnnotationColor } from './library'
import type { InkProfile } from './pdfInkGeometry'

const HL_KEY = 'paperead.lastHlColor'
const CM_KEY = 'paperead.lastCommentColor'
const COLORS: AnnotationColor[] = ['yellow', 'green', 'blue', 'pink']

type Kind = 'highlight' | 'comment'

function keyOf(kind: Kind): string {
  return kind === 'highlight' ? HL_KEY : CM_KEY
}

export function lastAnnotationColor(kind: Kind): AnnotationColor {
  try {
    const raw = localStorage.getItem(keyOf(kind))
    if (raw && (COLORS as string[]).includes(raw)) return raw as AnnotationColor
  } catch {
    /* 隐私模式下读不到就用默认色 */
  }
  return kind === 'highlight' ? 'yellow' : 'blue'
}

export function rememberAnnotationColor(kind: Kind, color: AnnotationColor): void {
  try {
    localStorage.setItem(keyOf(kind), color)
    window.dispatchEvent(new Event('paperead:annotation-color'))
  } catch {
    /* 写不进去只影响记忆，不影响当前标注 */
  }
}

export function subscribeAnnotationColor(onChange: () => void) {
  window.addEventListener('paperead:annotation-color', onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener('paperead:annotation-color', onChange)
    window.removeEventListener('storage', onChange)
  }
}

/** 橡皮模式：像素橡皮按点擦，笔画橡皮整笔擦。 */
export type EraserMode = 'pixel' | 'stroke'

export interface EraserPrefs {
  mode: EraserMode
  /** 橡皮直径（屏幕像素） */
  size: number
}

const ERASER_MODE_KEY = 'paperead.eraserMode'
const ERASER_SIZE_KEY = 'paperead.eraserSize'
export const ERASER_SIZE_MIN = 6
export const ERASER_SIZE_MAX = 48
export const ERASER_SIZE_DEFAULT = 16

// 拖拽擦拭时每个 pointermove 都要读设置，缓存一份避免反复访问 localStorage
let eraserCache: EraserPrefs | null = null

export function eraserPrefs(): EraserPrefs {
  if (eraserCache) return eraserCache
  let mode: EraserMode = 'pixel'
  let size = ERASER_SIZE_DEFAULT
  try {
    const rawMode = localStorage.getItem(ERASER_MODE_KEY)
    if (rawMode === 'stroke' || rawMode === 'pixel') mode = rawMode
    const rawSize = Number(localStorage.getItem(ERASER_SIZE_KEY))
    if (
      Number.isFinite(rawSize) &&
      rawSize >= ERASER_SIZE_MIN &&
      rawSize <= ERASER_SIZE_MAX
    ) {
      size = Math.round(rawSize)
    }
  } catch {
    /* 隐私模式下读不到就用默认橡皮 */
  }
  eraserCache = { mode, size }
  return eraserCache
}

export function rememberEraserPrefs(next: EraserPrefs): void {
  eraserCache = next
  try {
    localStorage.setItem(ERASER_MODE_KEY, next.mode)
    localStorage.setItem(ERASER_SIZE_KEY, String(Math.round(next.size)))
  } catch {
    /* 写不进去只影响记忆，不影响当前橡皮 */
  }
}

// Per-tool preferences: text marks retain their independent color, free-drawn tools
// also persist width, opacity and straight-line mode. No unsupported controls.
export const TABLET_INK_BRUSHES = ['tablet-pen', 'tablet-ballpoint', 'tablet-pencil', 'tablet-brush', 'tablet-gel', 'tablet-fineliner'] as const
export type TabletInkBrush = typeof TABLET_INK_BRUSHES[number]
export type PenToolKey = 'highlight' | 'underline' | 'wavy' | 'marker' | 'pen' | 'rect' | 'laser' | TabletInkBrush
export const isTabletInkBrush = (tool: string): tool is TabletInkBrush => (TABLET_INK_BRUSHES as readonly string[]).includes(tool)
export const isWritingPen = (tool: PenToolKey) => tool === 'pen' || isTabletInkBrush(tool)
export const TABLET_INK_NAMES: Record<TabletInkBrush,string> = {'tablet-pen':'手写钢笔','tablet-ballpoint':'圆珠笔','tablet-pencil':'铅笔','tablet-brush':'软头笔','tablet-gel':'中性笔','tablet-fineliner':'针管笔'}
export const TABLET_INK_PROFILES: Record<TabletInkBrush,InkProfile> = {'tablet-pen':'fountain','tablet-ballpoint':'ballpoint','tablet-pencil':'pencil','tablet-brush':'brush','tablet-gel':'gel','tablet-fineliner':'fineliner'}
export const TABLET_INK_HINTS: Record<TabletInkBrush,string> = {'tablet-pen':'鲜明笔锋 · 压感书写','tablet-ballpoint':'匀宽清晰 · 快速记录','tablet-pencil':'柔和石墨 · 轻压淡写','tablet-brush':'强压感 · 粗细变化','tablet-gel':'圆润平滑 · 正文书写','tablet-fineliner':'纤细匀宽 · 图表线条'}
const TABLET_BRUSH_KEY = 'paperead.tabletInkBrush'
export function tabletInkBrush(): TabletInkBrush {
  try { const key=localStorage.getItem(TABLET_BRUSH_KEY); if(key && isTabletInkBrush(key)) return key } catch { /* optional */ }
  return 'tablet-pen'
}
let currentTabletBrush: TabletInkBrush | null = null
export function activeTabletInkBrush(): TabletInkBrush { return currentTabletBrush ??= tabletInkBrush() }
export function selectTabletInkBrush(tool: TabletInkBrush) { currentTabletBrush=tool; try {localStorage.setItem(TABLET_BRUSH_KEY,tool)} catch { /* optional */ }; broadcastPenChange() }
export const TABLET_INK_COLORS = [{name:'墨黑',hex:'#20242b'},{name:'石墨灰',hex:'#666b73'},{name:'深红',hex:'#b83f4a'},{name:'群青',hex:'#2956a4'},{name:'墨绿',hex:'#18714e'},{name:'紫色',hex:'#7853b3'},{name:'棕色',hex:'#805234'},{name:'橙色',hex:'#dd7c2a'}] as const
const validInkHex = (hex: unknown): hex is string => typeof hex==='string' && /^#[0-9a-f]{6}$/i.test(hex)
export interface PenPrefs {
  color: AnnotationColor
  width: number
  opacity: number
  straight: boolean
  pressure?: boolean
  stylusOnly?: boolean
  snapShape?: boolean
  /** Stroke color for tablet handwriting only, never changes annotation schema. */
  inkHex?: string
}
const PEN_KEY = 'paperead.penPrefs.'
const penCache = new Map<PenToolKey, PenPrefs>()
let penRevision = 0
const defaultsForPen = (tool: PenToolKey): PenPrefs => {
  if (tool === 'tablet-pen') return {...penPrefs('pen'),inkHex:'#20242b',width:3,stylusOnly:true}
  if (tool === 'tablet-ballpoint') return {color:'blue',inkHex:'#2956a4',width:1.6,opacity:1,straight:false,pressure:false,stylusOnly:true,snapShape:false}
  if (tool === 'tablet-pencil') return {color:'blue',inkHex:'#666b73',width:2,opacity:.58,straight:false,pressure:true,stylusOnly:true,snapShape:false}
  if (tool === 'tablet-brush') return {color:'blue',inkHex:'#20242b',width:5.4,opacity:.92,straight:false,pressure:true,stylusOnly:true,snapShape:false}
  if(tool === 'tablet-gel')return {color:'blue',inkHex:'#20242b',width:2.2,opacity:1,straight:false,pressure:true,stylusOnly:true,snapShape:false}
  if(tool === 'tablet-fineliner')return {color:'blue',inkHex:'#20242b',width:1.2,opacity:1,straight:false,pressure:false,stylusOnly:true,snapShape:false}
  return ({
  color: tool === 'rect' || tool === 'laser' ? 'pink' : lastAnnotationColor(tool === 'highlight' || tool === 'marker' ? 'highlight' : 'comment'),
  width: tool === 'marker' ? 16 : tool === 'pen' ? 2.6 : tool === 'laser' ? 3 : 1.6,
  opacity: tool === 'marker' ? .38 : tool === 'pen' ? .95 : 1,
  straight: false,
  pressure: true,
  stylusOnly: false,
  snapShape: false,
  })
}
export function penPrefs(tool: PenToolKey): PenPrefs {
  const cached = penCache.get(tool)
  if (cached) return cached
  const defaults = defaultsForPen(tool)
  try {
    const raw = JSON.parse(localStorage.getItem(PEN_KEY + tool) ?? 'null')
    if (raw && COLORS.includes(raw.color)) {
      const item = {
        color: raw.color as AnnotationColor,
        width: typeof raw.width === 'number' && Number.isFinite(raw.width) ? Math.min(30, Math.max(1, raw.width)) : defaults.width,
        opacity: typeof raw.opacity === 'number' && Number.isFinite(raw.opacity) ? Math.min(1, Math.max(.1, raw.opacity)) : defaults.opacity,
        straight: raw.straight === true,
        pressure: typeof raw.pressure === 'boolean' ? raw.pressure : defaults.pressure,
        // Migrate prior implicit finger drawing to the pen-first default. An
        // explicit choice in this release is remembered independently per brush.
        stylusOnly: isTabletInkBrush(tool) && raw.inputVersion !== 2 ? true : raw.stylusOnly === true,
        snapShape: raw.snapShape === true,
        ...(isTabletInkBrush(tool) && validInkHex(raw.inkHex) ? {inkHex: raw.inkHex} : {}),
      }
      penCache.set(tool, item)
      return item
    }
  } catch { /* optional preference */ }
  return defaults
}
function broadcastPenChange() {
  penRevision += 1
  window.dispatchEvent(new Event('paperead:pen-prefs'))
}
export function rememberPenPrefs(tool: PenToolKey, next: PenPrefs) {
  penCache.set(tool, next)
  try { localStorage.setItem(PEN_KEY + tool, JSON.stringify({...next,...(isTabletInkBrush(tool)?{inputVersion:2}:{})})) } catch { /* session setting is retained */ }
  broadcastPenChange()
}
export function resetPenPrefs(tool: PenToolKey) {
  penCache.delete(tool)
  try { localStorage.removeItem(PEN_KEY + tool) } catch { /* optional preference */ }
  broadcastPenChange()
}
export const penPrefsRevision = () => penRevision
export function subscribePenPrefs(onChange: () => void) {
  const onLegacy = () => { penRevision += 1; onChange() }
  const onStorage = (event: StorageEvent) => {
    if (event.key === TABLET_BRUSH_KEY) {currentTabletBrush=null;onLegacy();return}
    if (event.key && !event.key.startsWith(PEN_KEY) && event.key !== HL_KEY && event.key !== CM_KEY) return
    penCache.clear()
    onLegacy()
  }
  window.addEventListener('paperead:pen-prefs', onChange)
  window.addEventListener('paperead:annotation-color', onLegacy)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener('paperead:pen-prefs', onChange)
    window.removeEventListener('paperead:annotation-color', onLegacy)
    window.removeEventListener('storage', onStorage)
  }
}
