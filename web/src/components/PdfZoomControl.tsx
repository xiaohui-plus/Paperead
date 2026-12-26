import { useEffect, useId, useRef, useState } from 'react'
import { IconMinus, IconPlus } from './icons'
import { ReaderPopover } from './ReaderPopover'

interface Props {
  /** 当前放大倍率，1 = 适配宽度 */
  value: number
  /** 直接设为某个倍率（下拉快速选择或步进都走它） */
  onChange: (value: number) => void
  /** 无障碍标签：原文 / 译文 / 页面 */
  label: string
  /** Mobile PDF pane uses one small percentage selector instead of +/- buttons. */
  compact?: boolean
}

/** 可选的快速缩放档位（100% 即适配宽度） */
const PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const MIN = 1
const MAX = 3

const clamp = (value: number) =>
  Math.min(MAX, Math.max(MIN, Math.round(value * 100) / 100))

/**
 * PDF 页面左上角的缩放控制条：百分比矩形（点击展开档位）+ 加减号。
 *
 * 每个 PDF 栏各渲染一个实例，左右/原文译文各自独立调整，互不影响。
 */
export function PdfZoomControl({ value, onChange, label, compact = false }: Props) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const valueRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const percent = Math.round(value * 100)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node) && !document.getElementById(menuId)?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      valueRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onEscape, true)
    }
  }, [open, menuId])

  return (
    <div
      className="pdf-zoom-control"
      data-compact={compact || undefined}
      ref={rootRef}
      role="group"
      aria-label={`${label}缩放`}
    >
      {!compact && <button
        type="button"
        className="pdf-zoom-step"
        title={`缩小${label}`}
        aria-label={`缩小${label}`}
        disabled={value <= MIN}
        onClick={() => onChange(clamp(value - 0.1))}
      >
        <IconMinus />
      </button>}

      <button
        type="button"
        ref={valueRef}
        className="pdf-zoom-value"
        aria-controls={menuId}
        data-active={value > 1}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${label} ${percent}%，点击选择缩放档位`}
        aria-label={`${label}缩放 ${percent}%，选择倍率`}
        onClick={() => setOpen((next) => !next)}
      >
        <span>{percent}%</span>
        <i className="pdf-zoom-caret" aria-hidden />
      </button>

      {open && (
        <ReaderPopover anchor={valueRef} className={compact ? "pdf-zoom-menu pdf-zoom-menu-mobile" : "pdf-zoom-menu"} id={menuId} align="end" role="menu" label={`${label}缩放档位`}>
          {PRESETS.map((preset) => {
            const active = Math.abs(value - preset) < 0.001
            return (
              <button
                key={preset}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-active={active}
                onClick={() => {
                  onChange(preset)
                  setOpen(false)
                }}
              >
                {Math.round(preset * 100)}%
              </button>
            )
          })}
        </ReaderPopover>
      )}

      {!compact && <button
        type="button"
        className="pdf-zoom-step"
        title={`放大${label}`}
        aria-label={`放大${label}`}
        disabled={value >= MAX}
        onClick={() => onChange(clamp(value + 0.1))}
      >
        <IconPlus />
      </button>}
    </div>
  )
}