import { smoothInkPath } from '../lib/pdfInkGeometry'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { PenTool, Minus, Plus } from 'lucide-react'
import {
  ERASER_SIZE_MAX, ERASER_SIZE_MIN, eraserPrefs, rememberEraserPrefs, type EraserPrefs,
  penPrefs, rememberPenPrefs, resetPenPrefs, subscribePenPrefs, penPrefsRevision, type PenPrefs, type PenToolKey, isTabletInkBrush, isWritingPen, TABLET_INK_NAMES, TABLET_INK_COLORS, TABLET_INK_PROFILES, TABLET_INK_HINTS,
} from '../lib/annotationPrefs'
import { ANNOTATION_COLOR_HEX, type AnnotationColor } from '../lib/library'
import { PDF_TOOLS, PdfToolIcon, type PdfAnnotTool, type PdfTool } from './Annotations'
import { PdfPen } from './PdfPen'
import { ReaderScrollStrip } from './ReaderScrollStrip'
import '../reflow-pen.css'

type Dock = 'top' | 'left' | 'right' | 'bottom'
type Placement = { dock: Dock; position: number; collapsed: boolean }
const DOCK_KEY = 'paperead.penDock'
const ORDER: PdfAnnotTool[] = ['highlight', 'underline', 'wavy', 'marker', 'pen', 'lasso', 'rect', 'laser', 'eraser']
const TEXT_ORDER: PdfAnnotTool[] = ['highlight', 'underline', 'wavy', 'eraser']
const COLORS: { key: AnnotationColor; label: string }[] = [
  { key: 'yellow', label: '黄色' }, { key: 'green', label: '绿色' },
  { key: 'blue', label: '蓝色' }, { key: 'pink', label: '粉色' },
]
const nameOf = (key: PdfTool) => PDF_TOOLS.find(tool => tool.key === key)?.label.split('：')[0] ?? key
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
// The application has a configurable CSS zoom on html. DOM rectangles and pointer
// events use viewport pixels; transforms and fixed positioning use layout pixels.
const uiZoom = () => Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1

function loadPlacement(): Placement {
  const fallback: Placement = { dock: 'top', position: .5, collapsed: false }
  try {
    const raw = localStorage.getItem(DOCK_KEY)
    if (raw === 'right') return { ...fallback, dock: 'right' }
    const obj = JSON.parse(raw ?? 'null')
    if (obj && ['top', 'left', 'right', 'bottom'].includes(obj.dock)) return {
      dock: obj.dock,
      position: typeof obj.position === 'number' && Number.isFinite(obj.position) ? clamp(obj.position, 0, 1) : .5,
      collapsed: obj.collapsed === true,
    }
  } catch { /* optional preference */ }
  return fallback
}

function RangeSetting({ label, min, max, step = 1, value, format = v => String(v), onChange }: {
  label: string; min: number; max: number; step?: number; value: number;
  format?: (value: number) => string; onChange: (value: number) => void
}) {
  const change = (delta: number) => onChange(clamp(Math.round((value + delta) * 100) / 100, min, max))
  return <div className="pen-range-setting">
    <div className="pen-setting-line">
      <label>{label}</label>
      <div className="pen-range-value">
        <button type="button" aria-label={'减小' + label} disabled={value <= min} onClick={() => change(-step)}><Minus /></button>
        <output>{format(value)}</output>
        <button type="button" aria-label={'增大' + label} disabled={value >= max} onClick={() => change(step)}><Plus /></button>
      </div>
    </div>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      style={{ '--range-fill': ((value - min) / (max - min) * 100) + '%' } as CSSProperties}
      onChange={event => onChange(Number(event.target.value))} />
  </div>
}

export function EraserSettings() {
  const [eraser, setEraser] = useState(eraserPrefs)
  const update = (patch: Partial<EraserPrefs>) => {
    const next = { ...eraser, ...patch }
    setEraser(next)
    rememberEraserPrefs(next)
  }
  return <>
    <div className="pen-panel-title"><button type="button" onClick={() => update({ mode: 'pixel', size: 16 })}>重置</button><strong>橡皮</strong><span /></div>
    <div className="pen-setting-line"><label>擦除模式</label></div>
    <div className="pen-mode-select" role="group" aria-label="橡皮模式">
      {(['pixel', 'stroke'] as const).map(mode =>
        <button key={mode} type="button" aria-pressed={eraser.mode === mode} onClick={() => update({ mode })}>
          {mode === 'pixel' ? '像素橡皮' : '笔画橡皮'}</button>)}
    </div>
    <RangeSetting label="橡皮大小" min={ERASER_SIZE_MIN} max={ERASER_SIZE_MAX} value={eraser.size} format={v => v + ' px'} onChange={size => update({ size })} />
  </>
}

export function PenSettings({ tool }: { tool: PenToolKey }) {
  useSyncExternalStore(subscribePenPrefs, penPrefsRevision)
  const prefs = penPrefs(tool)
  const handwriting = isWritingPen(tool)
  const tabletBrush = isTabletInkBrush(tool)
  const draw = handwriting || tool === 'marker' || tool === 'rect' || tool === 'laser'
  const canStraight = handwriting || tool === 'marker'
  const update = (patch: Partial<PenPrefs>) => rememberPenPrefs(tool, { ...prefs, ...patch })
  const ink = prefs.inkHex ?? ANNOTATION_COLOR_HEX[prefs.color]
  const preview = tool === 'highlight' || tool === 'marker'
  return <>
    <div className="pen-panel-title"><button type="button" onClick={() => resetPenPrefs(tool)}>重置</button><strong>{tabletBrush ? TABLET_INK_NAMES[tool] : nameOf(tool as PdfTool)}</strong><span /></div>
    <div className="pen-stroke-preview" aria-hidden="true">
      <svg viewBox="0 0 240 54" width="100%" height="54">
        {handwriting && !prefs.straight ? <path transform="scale(240 54)" d={smoothInkPath(Array.from({length:40},(_,i)=>{const t=i/39;return {x:.06+t*.88,y:.55+Math.sin(t*Math.PI*3)*.23,p:.18+Math.sin(t*Math.PI)*.75}}),prefs.width,{width:240,height:54,mode:prefs.pressure===false?'uniform':'pressure',profile:tabletBrush?TABLET_INK_PROFILES[tool]:undefined})} fill={ink} opacity={prefs.opacity}/> : tool === 'rect' ? <rect x="54" y="9" width="132" height="36" rx="1" fill="none" stroke={ink} strokeWidth={prefs.width} opacity={prefs.opacity} /> :
          <path d={tool === 'wavy' ? 'M12 28q12 -8 24 0t24 0t24 0t24 0t24 0t24 0t24 0t24 0t24 0' :
            tool === 'underline' || tool === 'highlight' || prefs.straight ? 'M14 28H226' : 'M15 36C55 36 64 7 105 22S165 48 225 16'}
            stroke={ink} strokeWidth={draw ? prefs.width : preview ? 16 : 2.5} strokeOpacity={draw ? prefs.opacity : preview ? .42 : 1}
            fill="none" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
    </div>
    {tabletBrush && <small className="tablet-ink-hint">{TABLET_INK_HINTS[tool]}</small>}
    {draw && <RangeSetting label="粗细" min={tool === 'marker' ? 4 : 1} max={tool === 'marker' ? 30 : 12} step={tool === 'marker' ? 1 : .2}
      value={prefs.width} format={v => v.toFixed(1)} onChange={width => update({ width })} />}
    {draw && tool !== 'laser' && <RangeSetting label="浓度" min={.1} max={1} step={.05} value={prefs.opacity}
      format={v => Math.round(v * 100) + '%'} onChange={opacity => update({ opacity })} />}
    {canStraight && <div className="pen-setting-line"><label>直线绘制</label>
      <button type="button" role="switch" aria-label="直线绘制" aria-checked={prefs.straight} className="pen-switch" onClick={() => update({ straight: !prefs.straight })}><i /></button>
    </div>}
    {handwriting && !prefs.straight && <div className="pen-setting-line"><label>压感笔锋</label><button type="button" role="switch" aria-label="压感笔锋" aria-checked={prefs.pressure !== false} className="pen-switch" onClick={() => update({pressure:prefs.pressure===false})}><i /></button></div>}
    {handwriting && <div className="pen-setting-line"><label>仅手写笔落墨</label><button type="button" role="switch" aria-label="仅手写笔落墨" aria-checked={prefs.stylusOnly===true} className="pen-switch" onClick={() => update({stylusOnly:!prefs.stylusOnly})}><i /></button></div>}
    {handwriting && !prefs.straight && <div className="pen-setting-line"><label>停笔吸附形状</label><button type="button" role="switch" title="画完几何形状后保持笔尖约半秒，再抬笔" aria-label="停笔吸附形状" aria-checked={prefs.snapShape===true} className="pen-switch" onClick={() => update({snapShape:!prefs.snapShape})}><i /></button></div>}
    <div className="pen-setting-line"><label>颜色</label></div>
    <div className="pen-color-palette" role="group" aria-label="画笔颜色">
      {COLORS.map(color => <button key={color.key} type="button" aria-label={color.label} aria-pressed={!prefs.inkHex && prefs.color === color.key}
        style={{ '--ink': ANNOTATION_COLOR_HEX[color.key] } as CSSProperties} onClick={() => update({ color: color.key, inkHex: undefined })} />)}
    </div>
    {tabletBrush && <div className="pen-color-palette tablet-extra-inks" role="group" aria-label="手写墨水颜色">
      {TABLET_INK_COLORS.map(color => <button key={color.hex} type="button" aria-label={color.name} aria-pressed={prefs.inkHex === color.hex}
        style={{ '--ink': color.hex } as CSSProperties} onClick={() => update({inkHex:color.hex})} />)}
      <label className="tablet-ink-custom" title="自定义墨水颜色" style={{'--ink':ink} as CSSProperties}>
        <input type="color" aria-label="自定义墨水颜色" value={ink} onChange={event=>update({inkHex:event.target.value})}/><Plus aria-hidden="true"/>
      </label>
    </div>}
    {!draw && <small>选中文字时使用此颜色，线型由当前工具决定。</small>}
  </>
}

/** A compact tray with native scrolling. Drag the nib handle to dock it; tap to collapse. */
export function PdfAnnotToolbar({ activeTool, onPick, active = true, textOnly = false }: {
  activeTool: PdfTool | null
  onPick: (tool: PdfTool) => void
  active?: boolean
  textOnly?: boolean
}) {
  useSyncExternalStore(subscribePenPrefs, penPrefsRevision)
  const [placement, setPlacement] = useState(loadPlacement)
  const [editing, setEditing] = useState<PdfAnnotTool | null>(null)
  const [dragging, setDragging] = useState(false)
  const [bounds, setBounds] = useState({ top: 74, bottom: 0 })
  const root = useRef<HTMLDivElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const fromRect = useRef<DOMRect | null>(null)
  const animation = useRef<Animation | null>(null)
  const drag = useRef<{ id: number; x: number; y: number; rect: DOMRect; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const itemsId = useId()
  const vertical = placement.dock === 'right' || placement.dock === 'left'

  useLayoutEffect(() => {
    if (!active) return
    const topbar = root.current?.closest('.topbar'), app = root.current?.closest('.app')
    const measure = () => {
      if (!topbar || !app) return
      const bar = topbar.getBoundingClientRect(), box = app.getBoundingClientRect()
      setBounds({ top: Math.max(0, bar.bottom), bottom: Math.max(0, window.innerHeight - box.bottom) })
    }
    const ro = new ResizeObserver(measure)
    if (topbar) ro.observe(topbar)
    if (app) ro.observe(app)
    window.addEventListener('resize', measure)
    measure()
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [active])

  useEffect(() => {
    setEditing(null)
  }, [active, textOnly])

  const updatePlacement = (next: Placement) => {
    fromRect.current = tray.current?.getBoundingClientRect() ?? null
    setEditing(null)
    setPlacement(next)
    try { localStorage.setItem(DOCK_KEY, JSON.stringify(next)) } catch { /* optional preference */ }
  }

  useLayoutEffect(() => {
    const before = fromRect.current, el = tray.current
    fromRect.current = null
    animation.current?.cancel()
    if (!el) return
    el.style.transform = ''
    if (!before || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const after = el.getBoundingClientRect()
    if (!after.width || !after.height) return
    const zoom = uiZoom()
    const dx = (before.left + before.width / 2 - after.left - after.width / 2) / zoom
    const dy = (before.top + before.height / 2 - after.top - after.height / 2) / zoom
    // Stretch the glass envelope, not a traveling selection dot; avoid distorting the real pen shapes.
    const scaleX = clamp(before.width / after.width, .7, 1.28), scaleY = clamp(before.height / after.height, .7, 1.28)
    animation.current = el.animate([
      { transform: `translate(${dx}px,${dy}px) scale(${scaleX},${scaleY})`, opacity: .86 },
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
    ], { duration: 320, easing: 'cubic-bezier(.18,.82,.24,1)' })
  }, [placement])

  useEffect(() => () => animation.current?.cancel(), [])

  useLayoutEffect(() => {
    if (!editing || !active) return
    const el = panel.current
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      if (!a || !el) return
      const zoom = uiZoom()
      const w = el.offsetWidth * zoom, h = el.offsetHeight * zoom, gap = 12
      const x = placement.dock === 'right' ? a.left - w - 18 :
        placement.dock === 'left' ? a.right + 18 : a.left + a.width / 2 - w / 2
      const y = vertical ? a.top + a.height / 2 - h / 2 :
        placement.dock === 'bottom' ? a.top - h - gap : a.bottom + gap
      el.style.left = clamp(x, 8, Math.max(8, window.innerWidth - w - 8)) / zoom + 'px'
      el.style.top = clamp(y, bounds.top + 8, Math.max(bounds.top + 8, window.innerHeight - bounds.bottom - h - 8)) / zoom + 'px'
    }
    const ro = new ResizeObserver(place)
    if (el) ro.observe(el)
    if (anchor.current) ro.observe(anchor.current)
    root.current?.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    place()
    const host = root.current
    return () => { ro.disconnect(); host?.removeEventListener('scroll', place, true); window.removeEventListener('resize', place) }
  }, [editing, active, placement.dock, vertical, bounds])

  useEffect(() => {
    if (!editing || !active) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setEditing(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setEditing(null)
      anchor.current?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true) }
  }, [editing, active])

  const beginDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !tray.current) return
    animation.current?.cancel()
    suppressClick.current = false
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rect: tray.current.getBoundingClientRect(), moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId || !tray.current) return
    const dx = event.clientX - d.x, dy = event.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 5) return
    if (!d.moved) { d.moved = true; setDragging(true); setEditing(null) }
    tray.current.style.transform = `translate(${dx / uiZoom()}px,${dy / uiZoom()}px)`
  }
  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    setDragging(false)
    if (!d.moved) return
    suppressClick.current = true
    if (!commit) { if (tray.current) tray.current.style.transform = ''; return }
    const x = clamp(event.clientX, 0, window.innerWidth)
    const y = clamp(event.clientY, bounds.top, window.innerHeight - bounds.bottom)
    const distances: [Dock, number][] = [
      ['top', Math.abs(y - bounds.top)], ['right', window.innerWidth - x],
      ['bottom', window.innerHeight - bounds.bottom - y], ['left', x],
    ]
    const dock = distances.sort((a, b) => a[1] - b[1])[0][0]
    const position = dock === 'left' || dock === 'right'
      ? (y - bounds.top) / Math.max(1, window.innerHeight - bounds.bottom - bounds.top)
      : x / Math.max(1, window.innerWidth)
    updatePlacement({ ...placement, dock, position: clamp(position, 0, 1) })
    window.setTimeout(() => { suppressClick.current = false }, 0)
  }
  const toggle = () => {
    if (suppressClick.current) return
    updatePlacement({ ...placement, collapsed: !placement.collapsed })
  }
  const edit = (key: PdfAnnotTool, el: HTMLElement) => {
    anchor.current = el
    if (activeTool !== key) onPick(key)
    setEditing(prev => prev === key ? null : key)
  }

  return (
    <div ref={root} className="pdf-annot-toolbar" data-dock={placement.dock} data-collapsed={placement.collapsed}
      data-dragging={dragging} data-text-only={textOnly} style={{
        '--dock-fraction': placement.position, '--dock-top': bounds.top / uiZoom() + 'px',
        '--dock-bottom': bounds.bottom / uiZoom() + 'px',
      } as CSSProperties}>
      <div id={itemsId} ref={tray} className="pdf-annot-items" role="toolbar" aria-label={textOnly ? "流式阅读标注工具" : "PDF 标注工具"}
        aria-orientation={vertical ? 'vertical' : 'horizontal'}>
        <button ref={handle} type="button" className="pdf-tray-handle"
          title={placement.collapsed ? '展开笔盒 · 拖动吸附' : '折叠笔盒 · 按住拖动吸附'}
          aria-label={placement.collapsed ? '展开笔盒' : '折叠笔盒'} aria-expanded={!placement.collapsed}
          onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={event => finishDrag(event, true)}
          onPointerCancel={event => finishDrag(event, false)} onClick={toggle}>
          <PenTool aria-hidden="true" />
        </button>
        {!placement.collapsed && <>
          <button type="button" className="pdf-browse-toggle" data-tool="hand" aria-pressed={activeTool === 'hand'}
            aria-label="浏览" title={textOnly ? "浏览：恢复普通阅读与划词" : "浏览：按住页面拖动平移"} onClick={() => { setEditing(null); onPick('hand') }}>
            <PdfToolIcon tool="hand" />
          </button>
          <ReaderScrollStrip className="pdf-annot-scroll" axis={vertical ? 'y' : 'x'} active={activeTool} label="滑动查看更多标注工具">
            {(textOnly ? TEXT_ORDER : ORDER).map(key => (
              <button key={key} type="button" className="pdf-annot-tool-btn" data-tool={key}
                aria-pressed={key === activeTool} aria-label={nameOf(key)} aria-expanded={editing === key}
                aria-haspopup={key === 'lasso' ? undefined : "dialog"} title={key === 'lasso' ? "套索：圈选后拖动，右下角缩放" : textOnly && key === 'eraser' ? '橡皮：点击已有高亮或划线即可删除' : nameOf(key) + ' · 再次点击或右键编辑'}
                onClick={e => {
                  if (key === 'lasso') { setEditing(null); onPick(key) }
                  else if (activeTool === key) edit(key, e.currentTarget)
                  else { setEditing(null); onPick(key) }
                }}
                onContextMenu={e => { e.preventDefault(); key !== 'lasso' && edit(key, e.currentTarget) }}>
                <span className="pdf-pen-slot">{key === 'lasso' ? <PdfToolIcon tool={key} /> : <PdfPen tool={key} ink={key === 'eraser' ? '#fa8087' : ANNOTATION_COLOR_HEX[penPrefs(key).color]} />}</span>
              </button>
            ))}
          </ReaderScrollStrip>
        </>}
      </div>
      {editing && active && <div ref={panel} className="pdf-pen-settings" role="dialog" aria-label={nameOf(editing) + '设置'}>
        {editing === 'eraser' ? (textOnly ? <>
          <div className="pen-panel-title"><span /><strong>文本橡皮</strong><span /></div>
          <p className="reflow-eraser-tip">点击已有的高亮、下划线或波浪线即可整条擦除。原文和译文的关联标注会同步更新，可通过撤销恢复。</p>
        </> : <EraserSettings />) : editing !== 'lasso' ? <PenSettings tool={editing} /> : null}
      </div>}
    </div>
  )
}
