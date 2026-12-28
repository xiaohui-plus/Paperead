import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Check, ChevronRight, MapPin, MessageSquareText, Pencil, X } from 'lucide-react'
import { ANNOTATION_COLOR_HEX, type Annotation, type AnnotationColor } from '../lib/library'
import { isDrawStrokeAnnotation } from './Annotations'
import './tablet-annotation.css'

const percent = (n: number) => Math.max(0, Math.min(1, n))

function annotationHasCard(item: Annotation) {
  return !isDrawStrokeAnnotation(item) || item.kind === 'comment' || item.kind === 'highlight' || !!item.note.trim()
}

export function tabletAnnotationLabel(item: Annotation) {
  if (item.kind === 'comment') return item.line_style === 'wavy' ? '波浪线' : '下划线'
  if (item.kind === 'highlight') return '荧光标记'
  return '手写'
}

/** Only actual markup and strokes with user notes get a page pin. Ordinary handwriting
 * stays on the paper without one bubble per stroke. The existing annotation store is untouched. */
export const TabletPdfAnnotationPins = memo(function TabletPdfAnnotationPins({
  page, side, annotations, onOpen, erasing, writing,
}: { page: number; side: 'source' | 'zh'; annotations: Annotation[]; onOpen?: (annotation: Annotation) => void; erasing: boolean; writing: boolean }) {
  const pins = useMemo(() => annotations
    .filter(item => item.page === page && (side === 'zh' ? item.pdf_side === 'zh' : item.pdf_side !== 'zh') &&
      annotationHasCard(item) && item.rects?.length)
    .map(item => {
      const rects = item.rects ?? []
      const rect = rects[rects.length - 1]
      return { item, x: percent(rect.x + rect.w), y: percent(rect.y + rect.h / 2) }
    })
    .sort((a, b) => a.y - b.y), [annotations, page, side])
  // Avoid piles of pins on neighboring lines without altering the stored geometry.
  // When a page is unusually dense, the full list remains available in the top toolbar.
  const placed = useMemo(() => {
    const minGap = .035
    let last = -minGap
    return pins.slice(0, 28).map(pin => {
      const y = Math.max(.018, pin.y, last + minGap)
      last = y
      return { ...pin, y }
    }).map((pin, i, all) => ({ ...pin, y: Math.min(pin.y, .982 - (all.length - i - 1) * minGap) }))
  }, [pins])
  const passPen = useRef(false)
  if (!onOpen || !placed.length) return null
  return <div className="tablet-annotation-pins" data-erasing={erasing || undefined}>
    {placed.map(({item, x, y}) => <button type="button" key={item.id} className="tablet-annotation-pin"
      data-tablet-annotation-id={item.id} data-has-note={!!item.note.trim()} aria-label={item.note.trim() ? '打开批注' : '添加批注'}
      title={item.note.trim() ? '打开批注' : '添加批注'} style={{ '--pin-x': (x*100)+'%', '--pin-y': (y*100)+'%', '--pin-ink': ANNOTATION_COLOR_HEX[item.color] } as CSSProperties}
      onPointerDown={event => {
        passPen.current = writing && event.pointerType === 'pen'
        if (!passPen.current) event.stopPropagation()
      }} onPointerUp={event => {if (!passPen.current) event.stopPropagation()}}
      onDoubleClick={event => event.stopPropagation()} onClick={event => {
        event.stopPropagation()
        if (passPen.current) { passPen.current=false; return }
        onOpen(item)
      }}><MessageSquareText aria-hidden="true" /></button>)}
  </div>
})

interface Props {
  workspace: HTMLElement
  active: boolean
  annotations: Annotation[]
  item: Annotation | null
  listOpen: boolean
  pageOf: (item: Annotation) => number | undefined
  onSelect: (item: Annotation) => void
  onJump: (item: Annotation) => void
  onClose: () => void
  onUpdate: (id: string, patch: { note?: string; color?: AnnotationColor }) => Promise<void>
  onEditingChange: (editing: boolean) => void
}

function locationLabel(page: number | undefined) {
  return page ? '第 '+page+' 页' : '正文'
}

function AnnotationCard({ item, page, onSave, onJump, onClose, onEditingChange }: {
  item: Annotation; page?: number; onSave: (note: string) => Promise<void>; onJump: () => void; onClose: () => void
  onEditingChange: (editing: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(item.note)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { onEditingChange(editing); return () => onEditingChange(false) }, [editing, onEditingChange])
  useEffect(() => { if (!editing) setDraft(item.note) }, [item.note, editing])
  const save = async () => {
    if (saving) return
    setSaving(true); setError('')
    try { await onSave(draft); setEditing(false) }
    catch (err) { setError(err instanceof Error ? err.message : '保存失败，请重试') }
    finally { setSaving(false) }
  }
  return <>
    <header className="tablet-annotation-head">
      <i className="tablet-annotation-dot" style={{background:ANNOTATION_COLOR_HEX[item.color]}} />
      <strong>{tabletAnnotationLabel(item)}</strong><small>{locationLabel(page)}</small>
      <button type="button" className="tablet-annotation-close" aria-label="关闭批注" onClick={onClose} disabled={editing || saving}><X /></button>
    </header>
    {editing
      ? <div className="tablet-annotation-edit">
          <textarea aria-label="批注内容" value={draft} placeholder="写下你的批注…" maxLength={5000}
            disabled={saving} onChange={event => setDraft(event.target.value)} />
          {error && <small role="alert">{error}</small>}
          <footer><button type="button" disabled={saving} onClick={() => {setDraft(item.note);setEditing(false);setError('')}}>取消</button>
            <button className="tablet-annotation-save" type="button" disabled={saving} onClick={() => void save()}><Check />{saving ? '保存中' : '保存'}</button></footer>
        </div>
      : <>
          <div className="tablet-annotation-note" data-empty={!item.note.trim()}>{item.note.trim() ? item.note : '暂无批注内容'}</div>
          <footer className="tablet-annotation-actions">
            <button type="button" onClick={onJump}><MapPin />定位</button>
            <button type="button" className="tablet-annotation-edit-btn" onClick={() => {setDraft(item.note);setEditing(true)}}><Pencil />{item.note.trim() ? '编辑' : '添加批注'}</button>
          </footer>
        </>}
  </>
}

function AnnotationList({ annotations, pageOf, onSelect, onClose }: Pick<Props, 'annotations' | 'pageOf' | 'onSelect' | 'onClose'>) {
  const [allStrokes, setAllStrokes] = useState(false)
  const hiddenCount = annotations.filter(item => !annotationHasCard(item)).length
  const rows = useMemo(() => annotations.filter(item => allStrokes || annotationHasCard(item)).sort((a,b) => (pageOf(a) ?? 0) - (pageOf(b) ?? 0) ||
    (a.rects?.[0]?.y ?? a.start) - (b.rects?.[0]?.y ?? b.start)), [annotations, pageOf, allStrokes])
  return <>
    <header className="tablet-annotation-head"><MessageSquareText aria-hidden="true" /><strong>批注</strong><small>{rows.length}</small>
      <button type="button" className="tablet-annotation-close" aria-label="关闭批注列表" onClick={onClose}><X /></button>
    </header>
    <div className="tablet-annotation-list">
      {!rows.length && <p className="tablet-annotation-empty">还没有批注。划线或高亮后，点击页面标记添加批注。</p>}
      {rows.map(item => <button type="button" key={item.id} className="tablet-annotation-list-item" data-tablet-annotation-list-id={item.id}
        onClick={() => onSelect(item)}><i className="tablet-annotation-dot" style={{background:ANNOTATION_COLOR_HEX[item.color]}}/>
        <span><strong>{tabletAnnotationLabel(item)} <small>{locationLabel(pageOf(item))}</small></strong>
          <span data-empty={!item.note.trim()}>{item.note.trim() ? item.note : '未填写批注'}</span></span><ChevronRight />
      </button>)}
    </div>
    {!!hiddenCount && <button className="tablet-annotation-legacy" type="button" aria-pressed={allStrokes} onClick={() => setAllStrokes(prev=>!prev)}>
      {allStrokes ? '收起手写记录' : '显示手写记录（'+hiddenCount+'）'}
    </button>}
  </>
}

/** Non-modal paper overlay, not a side-panel track. Position updates follow the
 * actual viewport and anchor after document scrolling, zooming, and rotation. */
export function TabletAnnotationPopup(props: Props) {
  const {workspace, active, item, listOpen, pageOf} = props
  const root = useRef<HTMLElement>(null)
  const editing = useRef(false)
  const onEditingChange = useRef(props.onEditingChange)
  onEditingChange.current = props.onEditingChange
  const trackEditing = useMemo(() => (value: boolean) => { editing.current=value; onEditingChange.current(value) }, [])
  useLayoutEffect(() => {
    const el = root.current
    if (!el || !active || (!item && !listOpen)) return
    let frame = 0
    const measure = () => {
      frame = 0
      const whole = workspace.getBoundingClientRect()
      const panes = Array.from(workspace.querySelectorAll<HTMLElement>('.pdf-pane-chrome, :scope > .main-scroll'))
      const pane = (item?.page
        ? panes.find(p => p.dataset.zoomPane === (item.pdf_side ?? 'source')) ?? panes[0]
        : panes.find(p => p.classList.contains('main-scroll')) ?? panes[0])
      const area = pane?.getBoundingClientRect() ?? whole
      // In case a mode is changing, don't place the card over the auxiliary AI pane.
      const side = workspace.querySelector<HTMLElement>('.tablet-reader-side-panel:not([data-sheet-hidden=true])')?.getBoundingClientRect()
      const vv = window.visualViewport
      const left = Math.max(whole.left, area.left, vv?.offsetLeft ?? 0) + 7
      const right = Math.min(whole.right, area.right, side?.width ? side.left : Infinity, (vv?.offsetLeft ?? 0)+(vv?.width ?? innerWidth)) - 7
      const top = Math.max(whole.top, area.top, vv?.offsetTop ?? 0)+7
      const bottom = Math.min(whole.bottom, area.bottom, (vv?.offsetTop ?? 0)+(vv?.height ?? innerHeight))-7
      el.style.maxWidth = Math.max(160, right-left)+'px'
      el.style.maxHeight = Math.max(90, bottom-top)+'px'
      const {width,height} = el.getBoundingClientRect()
      let x = Math.max(left, right-width), y = top
      let anchor: DOMRect | undefined
      if (item) {
        const source = pane ?? workspace
        const marker = source.querySelector<HTMLElement>('[data-tablet-annotation-id="'+CSS.escape(item.id)+'"]') ??
          source.querySelector<HTMLElement>('[data-aid="'+CSS.escape(item.id)+'"]')
        if (marker) anchor = marker.getBoundingClientRect()
        else if (item.page && item.rects?.length) {
          const pageFrame = source.querySelector<HTMLElement>('.pdf-page[data-page="'+item.page+'"] .pdf-page-frame')
          if (pageFrame) {
            const r=pageFrame.getBoundingClientRect(), q=item.rects[item.rects.length-1]
            anchor = new DOMRect(r.left+q.x*r.width,r.top+q.y*r.height,q.w*r.width,q.h*r.height)
          }
        }
        if (anchor && anchor.bottom>=top && anchor.top<=bottom && anchor.right>=left && anchor.left<=right) {
          x = anchor.right+width+8 <= right ? anchor.right+8 : anchor.left-width-8
          y = anchor.top
          el.dataset.anchorVisible = 'true'
        } else el.dataset.anchorVisible = 'false'
      }
      x = Math.min(Math.max(left,x),Math.max(left,right-width))
      y = Math.min(Math.max(top,y),Math.max(top,bottom-height))
      el.style.left = (x-whole.left)+'px'
      el.style.top = (y-whole.top)+'px'
      el.style.visibility = 'visible'
    }
    const schedule = () => { if (!frame) frame=requestAnimationFrame(measure) }
    const ro = new ResizeObserver(schedule)
    ro.observe(workspace); ro.observe(el)
    for (const p of workspace.querySelectorAll('.pdf-pane-chrome,.pdf-view,.main-scroll')) ro.observe(p)
    const mo=new MutationObserver(schedule)
    mo.observe(workspace,{childList:true,subtree:false})
    workspace.addEventListener('scroll',schedule,{passive:true,capture:true})
    window.addEventListener('resize',schedule)
    window.visualViewport?.addEventListener('resize',schedule)
    window.visualViewport?.addEventListener('scroll',schedule)
    measure()
    return () => {
      cancelAnimationFrame(frame); ro.disconnect(); mo.disconnect()
      workspace.removeEventListener('scroll',schedule,true)
      window.removeEventListener('resize',schedule)
      window.visualViewport?.removeEventListener('resize',schedule)
      window.visualViewport?.removeEventListener('scroll',schedule)
    }
  }, [workspace, active, item?.id, listOpen])
  useEffect(() => {
    if (!active || (!item && !listOpen)) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target
      if (editing.current || !(target instanceof Element)) return
      if (root.current?.contains(target) || target.closest('[data-tablet-annotation-id],[data-aid],[data-tablet-action=comments]')) return
      props.onClose()
    }
    const key = (event: KeyboardEvent) => { if (event.key==='Escape' && !editing.current) props.onClose() }
    document.addEventListener('pointerdown',dismiss,true)
    window.addEventListener('keydown',key)
    return () => { document.removeEventListener('pointerdown',dismiss,true);window.removeEventListener('keydown',key) }
  }, [active, item?.id, listOpen, props.onClose])
  if (!item && !listOpen) return null
  return <aside ref={root} className="tablet-annotation-popup" data-tablet-annotation-popup={item ? 'card' : 'list'} data-active={active}
    aria-label={item ? '批注卡片' : '批注列表'} inert={!active} aria-hidden={!active || undefined}>
    {item
      ? <AnnotationCard key={item.id} item={item} page={pageOf(item)} onSave={note => props.onUpdate(item.id,{note})}
          onJump={() => props.onJump(item)} onClose={props.onClose} onEditingChange={trackEditing} />
      : <AnnotationList annotations={props.annotations} pageOf={pageOf} onSelect={props.onSelect} onClose={props.onClose} />}
  </aside>
}
