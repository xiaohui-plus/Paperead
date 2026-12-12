/** 记住荧光笔/批注各自上一次使用的颜色，直接点击图标时复用。 */

import type { AnnotationColor } from './library'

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
  } catch {
    /* 写不进去只影响记忆，不影响当前标注 */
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