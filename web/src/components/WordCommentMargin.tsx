import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Annotation, PdfRect } from '../lib/library'
import type { AnnotationActions } from './Annotations'
import { isDrawStrokeAnnotation } from './Annotations'
import './word-comments.css'

type Focus = { id: string; at: number } | null
type Anchor = { id: string; x: number; y: number }
type Placement = Anchor & { top: number }

const GAP = 10
const HEADER_Y = 10

/** Preserve source order and anchor proximity, moving cards upward only
 * when needed near the bottom. If notes alone exceed a page, extend the
 * paper's margin naturally rather than overlap the next page. */
export function placeMarginComments(anchors: Anchor[], heights: Record<string, number>, pageHeight: number) {
  const order = [...anchors].sort((a, b) => a.y - b.y || a.x - b.x)
  const height = Math.max(pageHeight, order.reduce((sum, a) => sum + (heights[a.id] ?? 52), 0) + Math.max(0, order.length - 1) * GAP)
  let cursor = 0
  const placements = order.map(a => {
    const top = Math.max(cursor, a.y - HEADER_Y, 0)
    cursor = top + (heights[a.id] ?? 52) + GAP
    return { ...a, top }
  })
  let tail = height
  for (let i = placements.length - 1; i >= 0; i--) {
    const card = placements[i]
    card.top = Math.min(card.top, tail - (heights[card.id] ?? 52))
    tail = card.top - GAP
  }
  return { height: Math.ceil(height), placements }
}

const KIND = { comment: '批注', highlight: '高亮', ink: '手写' } as const

function WordCommentCard({ item, page, index, expanded, toggle, actions, onLocate }: {
  item: Annotation
  page?: number
  index: number
  expanded: boolean
  toggle: () => void
  actions?: AnnotationActions
  onLocate?: () => void
}) {
  const [draft, setDraft] = useState(item.note)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const saving = useRef(false)
  const lastSaved = useRef(item.note)
  const incoming = useRef(item.note)
  const latestDraft = useRef(item.note)
  const queued = useRef(item.note)
  useEffect(() => {
    if (item.note === incoming.current) return
    const previous = incoming.current
    incoming.current = item.note
    // A response for an older save must not overwrite newer typed text.
    if (latestDraft.current === previous || latestDraft.current === lastSaved.current) {
      latestDraft.current = item.note
      setDraft(item.note)
    }
    if (!saving.current) {
      lastSaved.current = item.note
      queued.current = item.note
    }
  }, [item.note])
  const save = async () => {
    queued.current = latestDraft.current
    if (!actions || saving.current) return
    saving.current = true
    setError('')
    try {
      // The next blur/save queues the newest value while the first request
      // is pending. Persist in order so a slower old request can't win.
      while (queued.current !== lastSaved.current) {
        const value = queued.current
        await actions.update(item.id, { note: value })
        lastSaved.current = value
      }
    } catch {
      setError('未保存，请重试')
    } finally {
      saving.current = false
    }
  }
  const remove = async () => {
    if (!actions) return
    try {
      await actions.remove(item.id)
      setConfirm(false)
    } catch {
      setError('删除失败，请重试')
    }
  }
  const hasNote = Boolean(item.note.trim())
  return (
    <>
      <header className="word-comment-head">
        <button type="button" className="word-comment-author" aria-expanded={expanded} onClick={() => { if (expanded) void save(); toggle() }} title={expanded ? '收起批注' : '展开批注'}>
          <span className="word-comment-num">{index + 1}</span>
          {item.kind === 'comment' || hasNote ? '我的批注' : KIND[item.kind]}
        </button>
        <span className="word-comment-source">{page ? 'P' + page : '正文'}</span>
        {onLocate && <button className="word-comment-locate" type="button" onClick={onLocate} title="定位原文" aria-label="定位原文">定位</button>}
      </header>
      {!expanded ? (
        <button
          className={'word-comment-preview' + (hasNote ? '' : ' is-quote')}
          type="button"
          onClick={toggle}
          title={hasNote ? item.note : item.quote || '编辑批注'}
        >
          {hasNote ? item.note : item.quote || '编辑批注'}
        </button>
      ) : (
        <>
          {item.quote.trim() && <blockquote className="word-comment-quote" title={item.quote}>{item.quote}</blockquote>}
          {actions ? (
            <textarea className="word-comment-input" aria-label="批注内容"
              value={draft} placeholder="写下你的批注…"
              onChange={e => { latestDraft.current = e.target.value; setDraft(e.target.value) }}
              onBlur={() => void save()}
              rows={2}
            />
          ) : hasNote ? <p className="word-comment-preview">{item.note}</p> : null}
          {error && <p className="word-comment-error" role="status">{error}</p>}
          {actions && (
            <footer className="word-comment-actions">
              {confirm ? (
                <>
                  <span>确认删除？</span>
                  <button type="button" className="word-comment-danger" onClick={() => void remove()}>删除</button>
                  <button type="button" onClick={() => setConfirm(false)}>取消</button>
                </>
              ) : (
                <>
                  <button type="button" className="word-comment-danger" title="删除批注" onClick={() => setConfirm(true)}>删除</button>
                  <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => void save()}>保存</button>
                </>
              )}
            </footer>
          )}
        </>
      )}
    </>
  )
}

interface MarginProps {
  items: Annotation[]
  /** The source content lives beside the margin; positions are measured
   * relative to the margin itself in unzoomed layout pixels. */
  sourceRef?: RefObject<HTMLElement | null>
  pdfFrameHeight?: number
  stacked: boolean
  actions?: AnnotationActions
  focusAnnotation?: Focus
  page?: number
  pageOf?: (item: Annotation) => number | undefined
  onLocate?: (item: Annotation) => void
}

function useMarginGeometry(items: Annotation[], sourceRef: MarginProps['sourceRef'], frameHeight: number | undefined, stacked: boolean, rail: RefObject<HTMLElement | null>, cardRefs: RefObject<Map<string, HTMLElement>>) {
  const [layout, setLayout] = useState<{height:number; placements:Placement[]}>({height:frameHeight ?? 0, placements:[]})
  useLayoutEffect(() => {
    const el = rail.current
    if (!el || !items.length || stacked) return
    const source = sourceRef?.current ?? el.closest('.pdf-page-row')?.querySelector<HTMLElement>('.pdf-page-frame')
    if (!source) return
    let raf = 0
    let mounted = true
    const measure = () => {
      if (!mounted) return
      const origin = el.getBoundingClientRect()
      const box = source.getBoundingClientRect()
      const scale = origin.width / Math.max(el.offsetWidth, 1) || 1
      // The opposing document and margin share the same scroll ancestor.
      // Measuring relative coordinates removes screen-scroll offset and
      // keeps anchors correct across browser zoom / PDF zoom / layout.
      const anchors: Anchor[] = []
      for (const item of items) {
        if (frameHeight !== undefined) {
          const r = (item.rects ?? []).filter(r => r.w > 0 && r.h > 0).reduce<PdfRect | null>((right, rect) => !right || rect.x + rect.w > right.x + right.w ? rect : right, null)
          if (!r) continue
          anchors.push({
            id: item.id,
            x: (box.left + (r.x + r.w) * box.width - origin.left) / scale,
            y: (box.top + (r.y + r.h / 2) * box.height - origin.top) / scale,
          })
        } else {
          const marks = source.querySelectorAll<HTMLElement>('[data-aid="' + CSS.escape(item.id) + '"]')
          const actual = [...marks].filter(mark => !mark.dataset.pair && mark.getClientRects().length)
          const candidates = actual.length ? actual : [...marks].filter(mark => mark.getClientRects().length)
          const rects = candidates.flatMap(mark => [...mark.getClientRects()]).filter(r => r.width > 0 && r.height > 0)
          if (!rects.length) continue
          const target = rects.reduce((right, rect) => rect.right > right.right ? rect : right)
          anchors.push({id:item.id,x:(target.right-origin.left)/scale,y:(target.top+target.height/2-origin.top)/scale})
        }
      }
      const sizes: Record<string,number> = {}
      for (const { id } of anchors) sizes[id] = cardRefs.current.get(id)?.offsetHeight ?? 52
      const height = Math.max(frameHeight ?? 0, (box.bottom - origin.top) / scale)
      const next = placeMarginComments(anchors,sizes,height)
      setLayout(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next)
    }
    const schedule = () => {
      window.cancelAnimationFrame(raf)
      raf = window.requestAnimationFrame(measure)
    }
    measure()
    const ro = new ResizeObserver(schedule)
    ro.observe(source)
    for (const card of cardRefs.current.values()) ro.observe(card)
    const mo = new MutationObserver(schedule)
    if (frameHeight === undefined) mo.observe(source,{childList:true,subtree:true,characterData:true})
    document.fonts?.ready.then(schedule).catch(()=>{})
    return () => {
      mounted = false
      ro.disconnect()
      mo.disconnect()
      window.cancelAnimationFrame(raf)
    }
  }, [items, sourceRef, frameHeight, stacked, rail, cardRefs])
  return layout
}

export function WordCommentMargin({items, sourceRef, pdfFrameHeight, stacked, actions, focusAnnotation, page, pageOf, onLocate}: MarginProps) {
  const rail = useRef<HTMLElement>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const [expanded, setExpanded] = useState<Record<string,boolean>>({})
  const [hoverId, setHoverId] = useState<string|null>(null)
  const geometry = useMarginGeometry(items,sourceRef,pdfFrameHeight,stacked,rail,cards)
  const locations = useMemo(() => new Map(geometry.placements.map(p=>[p.id,p])),[geometry.placements])
  useEffect(() => {
    if (!focusAnnotation || !items.some(item=>item.id===focusAnnotation.id)) return
    const id=focusAnnotation.id
    setExpanded(prev=>prev[id]?prev:{...prev,[id]:true})
    // Scroll the source/rail as a whole; avoid scrolling inactive dual panes.
    const raf=window.requestAnimationFrame(()=>{
      const node=cards.current.get(id)
      if (node?.offsetHeight) node.scrollIntoView({block:'nearest',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})
    })
    return ()=>window.cancelAnimationFrame(raf)
  },[focusAnnotation?.id,focusAnnotation?.at])
  return (
    <aside
      ref={rail}
      className={'word-comment-margin'+(stacked?' is-stacked':'')+(page?' pdf-margin-notes':' reflow-comment-margin')}
      aria-label={page?'第 '+page+' 页批注':'正文批注'}
      style={stacked?undefined:{height:Math.max(geometry.height,pdfFrameHeight??0)}}
    >
      {!stacked && geometry.placements.length > 0 && (
        <svg className="word-comment-leaders" aria-hidden="true" width="1" height="1">
          {geometry.placements.map(p=>{
            const active=hoverId===p.id||focusAnnotation?.id===p.id
            const targetY=p.top+HEADER_Y
            const elbow=Math.max(p.x+2,-9)
            return <g key={p.id} className={active?'is-active':undefined} data-leader-id={p.id}>
              <path d={'M '+p.x+' '+p.y+' H '+elbow+' L 0 '+targetY} />
              <circle cx={p.x} cy={p.y} r="1.8"/>
            </g>
          })}
        </svg>
      )}
      {items.map((item,index)=>{
        const location=locations.get(item.id)
        return <article key={item.id} ref={node=>{if(node)cards.current.set(item.id,node);else cards.current.delete(item.id)}}
          className={'word-comment-card'+(expanded[item.id]?' is-expanded':'')+(focusAnnotation?.id===item.id?' is-focused':'')}
          data-annotation-id={item.id}
          onMouseEnter={()=>setHoverId(item.id)}
          onMouseLeave={()=>setHoverId(prev=>prev===item.id?null:prev)}
          style={stacked?undefined:{top:location?.top??0,visibility:location?'visible':'hidden'}}>
          <WordCommentCard item={item} page={page??pageOf?.(item)} index={index} expanded={!!expanded[item.id]}
            toggle={()=>setExpanded(prev=>({...prev,[item.id]:!prev[item.id]}))}
            actions={actions}
            onLocate={onLocate?()=>onLocate(item):undefined}/>
        </article>
      })}
    </aside>
  )
}

/** Existing PDF review mode, with page-relative leader geometry. */
export function PdfMarginNotes({page, annotations, frameHeight, stacked, actions, focusAnnotation, pdfSide, onLocate}: {
  page:number
  annotations:Annotation[]
  frameHeight:number
  stacked:boolean
  actions?:AnnotationActions
  focusAnnotation?:Focus
  pdfSide:'source'|'zh'
  onLocate?:(item:Annotation)=>void
}) {
  const items=useMemo(()=>annotations.filter(item=>item.page===page && item.rects?.length &&
    (pdfSide==='zh'?item.pdf_side==='zh':item.pdf_side!=='zh') && !isDrawStrokeAnnotation(item))
    .sort((a,b)=>(a.rects?.[0]?.y??0)-(b.rects?.[0]?.y??0)||a.created_at-b.created_at),[annotations,page,pdfSide])
  return <WordCommentMargin items={items} page={page} pdfFrameHeight={frameHeight} stacked={stacked} actions={actions} focusAnnotation={focusAnnotation} onLocate={onLocate}/>
}
