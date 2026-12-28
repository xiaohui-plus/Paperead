import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTabletWorkspace } from '../lib/tabletWorkspace'
import { TABLET_TOOLS, dispatchTabletReaderTool, useTabletReaderPrefs } from '../lib/tabletReaderPrefs'
import { TabletToolIcon } from './TabletReaderTools'
import { TabletAnnotationPopup } from './TabletAnnotationPopup'
import type { Annotation } from '../lib/library'
import {
  PANEL_TABS,
  PanelBody,
  type PanelProps,
  type TabKey,
} from './LeftPanel'
import { IconClose } from './icons'
import { isMobileShell } from '../lib/mobile'
import { Sparkles } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { outlineFromBlocks, readPdfOutline, type PdfOutlineEntry } from '../lib/pdfOutline'
import { tourBus } from '../tour/tourBus'

interface Props extends PanelProps {
  /** 打开面板时先把阅读区滚到对应段落，再收起面板。 */
  onJump: (id: string, page?: number) => void
  localPdfOnly?: boolean
  pdfDocument?: PDFDocumentProxy | null
  pdfReading?: boolean
}

const NARROW_QUERY = '(max-width: 860px)'
const ASSISTANT_TABS: TabKey[] = ['chat', 'guide', 'key', 'lineage']
const DOCK_TABS = ['chat', 'outline', 'comments', 'figures'] as const

/** iOS/WebView soft keyboards often resize only visualViewport, not 100dvh. */
function useReaderSheetViewport(visible: boolean, mobile: boolean) {
  const [viewport, setViewport] = useState({ height: 0, bottom: 0, keyboard: false })
  useEffect(() => {
    if (!visible || !mobile) return
    const vv = window.visualViewport
    let raf = 0
    let baseline = Math.max(window.innerHeight, vv?.height ?? 0)
    const update = () => {
      const height = Math.round(vv?.height ?? window.innerHeight)
      const bottom = Math.max(0, Math.round(window.innerHeight - height - (vv?.offsetTop ?? 0)))
      const el = document.activeElement as HTMLElement | null
      const typing = !!el?.matches('textarea, input:not([type=button]):not([type=checkbox]), [contenteditable=true]')
      if (!typing) baseline = Math.max(window.innerHeight, height)
      const keyboard = typing && (bottom > 64 || baseline - height > 96)
      setViewport(prev => prev.height === height && prev.bottom === bottom && prev.keyboard === keyboard
        ? prev : { height, bottom, keyboard })
    }
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update) }
    vv?.addEventListener('resize', schedule)
    vv?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)
    update()
    return () => {
      cancelAnimationFrame(raf)
      vv?.removeEventListener('resize', schedule)
      vv?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
    }
  }, [visible, mobile])
  return viewport
}


/** Reading chrome follows the actual vertical scroller, never the assistant.
 * Keep native scrolling/selection untouched and do not resize a page mid-stroke. */
function useImmersiveDock(enabled: boolean, blocked: boolean, dockRef: RefObject<HTMLElement | null>, paperId: string) {
  const [immersive, setImmersive] = useState(false)
  const visibleRef = useRef(true)
  const revealRef = useRef<() => void>(() => {})
  useEffect(() => {
    visibleRef.current = true
    setImmersive(false)
    if (!enabled || blocked) return
    const root = dockRef.current?.closest<HTMLElement>('.mobile-reader-app')
    const workspace = root?.querySelector<HTMLElement>(':scope > .workspace')
    if (!workspace) return
    const scrollSelector = '.main-scroll,.pdf-view'
    const positions = new WeakMap<HTMLElement, number>()
    const down = new Map<number, {x:number; y:number; time:number; target:HTMLElement}>()
    let timer = 0
    let direction = 0
    let travel = 0
    let ignoreUntil = 0
    const sync = () => workspace.querySelectorAll<HTMLElement>(scrollSelector).forEach(el => positions.set(el, el.scrollTop))
    const busy = (ignorePointers = false) => {
      const selection = window.getSelection()
      const focused = document.activeElement
      return (!ignorePointers && down.size > 0) || !!(selection && !selection.isCollapsed && workspace.contains(selection.anchorNode))
        || !!focused?.matches('textarea,input,[contenteditable="true"]')
        || !!root?.querySelector('.settings-page[role="dialog"],.settings-modal[role="dialog"],.settings-overlay[role="dialog"]')
        || !!dockRef.current?.contains(focused)
    }
    const update = (visible: boolean) => {
      if (visible === visibleRef.current) return
      visibleRef.current = visible
      direction = travel = 0
      ignoreUntil = performance.now() + 320
      setImmersive(!visible)
    }
    const idle = () => {
      window.clearTimeout(timer)
      if (!visibleRef.current) return
      timer = window.setTimeout(() => {
        if (busy()) idle()
        else update(false)
      }, 4800)
    }
    revealRef.current = () => { update(true); idle() }
    const onScroll = (event: Event) => {
      const el = event.target
      if (!(el instanceof HTMLElement) || !el.matches(scrollSelector)) return
      const top = el.scrollTop
      const prev = positions.get(el) ?? top
      positions.set(el, top)
      const delta = top - prev
      if (performance.now() < ignoreUntil || busy(true) || Math.abs(delta) < 0.5) return
      const sign = Math.sign(delta)
      if (sign !== direction) { direction = sign; travel = 0 }
      travel += Math.abs(delta)
      if (!down.size && travel >= (sign > 0 ? 26 : 16)) update(sign < 0)
      idle()
    }
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof HTMLElement)) return
      down.set(event.pointerId, {x:event.clientX, y:event.clientY, time:performance.now(), target:event.target})
      sync()
      direction = travel = 0
      idle()
    }
    const onUp = (event: PointerEvent) => {
      const start = down.get(event.pointerId)
      down.delete(event.pointerId)
      // Slow native scrolls may deliver their last scroll before pointerup.
      if (start && !busy() && travel >= (direction > 0 ? 26 : 16)) update(direction < 0)
      if (event.type === 'pointerup' && start && !visibleRef.current
          && performance.now() - start.time < 350
          && Math.hypot(event.clientX-start.x,event.clientY-start.y) < 7
          && !start.target.closest('button,a,input,textarea,select,[contenteditable],.pdf-annot,.annotation-mark')
          && !start.target.closest('.pdf-view.is-inking,.pdf-view.is-marking,.pdf-view.is-pan,.main-scroll:not([data-annot-tool="select"])')
          && !busy()) revealRef.current()
      idle()
    }
    const onFocus = () => idle()
    sync()
    workspace.addEventListener('scroll', onScroll, {capture:true, passive:true})
    workspace.addEventListener('pointerdown', onDown, {passive:true})
    window.addEventListener('pointerup', onUp, {passive:true})
    window.addEventListener('pointercancel', onUp, {passive:true})
    document.addEventListener('selectionchange', onFocus)
    idle()
    return () => {
      window.clearTimeout(timer)
      revealRef.current = () => {}
      workspace.removeEventListener('scroll', onScroll, true)
      workspace.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.removeEventListener('selectionchange', onFocus)
    }
  }, [enabled, blocked, dockRef, paperId])
  return { immersive: enabled && !blocked && immersive, reveal: () => revealRef.current() }
}
function readNarrow(): boolean {
  return typeof window !== 'undefined' && (isMobileShell() || window.matchMedia(NARROW_QUERY).matches)
}

/**
 * 手机端阅读页底部工具条：常驻在屏幕底部，
 * 点其中一项从下方展开对应面板，点遮罩或关闭按钮收起。
 *
 * 只在窄屏渲染：桌面端有左侧栏，双击标注/阅读重点时不能再从正文下方
 * 叠一个抽屉出来（那会和左侧栏重复）。
 */
export function MobileDock(props: Props) {
  const [open, setOpen] = useState<TabKey | null>(null)
  const [tabletCommentId, setTabletCommentId] = useState<string | null>(null)
  const [tabletCommentsOpen, setTabletCommentsOpen] = useState(false)
  const [tabletCommentEditing, setTabletCommentEditing] = useState(false)
  const selectedComment = props.annotations.find(row => row.id === tabletCommentId) ?? null
  const pageOf = useCallback((row: Annotation) => row.page ?? props.paper.blocks.find(block => block.id === row.block_id)?.page, [props.paper.blocks])
  const closeTabletComment = useCallback(() => { if (!tabletCommentEditing) { setTabletCommentId(null); setTabletCommentsOpen(false) } }, [tabletCommentEditing])
  const jumpTabletComment = (row: Annotation) => props.onJump(row.block_id, row.page ?? undefined)
  const selectTabletComment = (row: Annotation) => {
    if (tabletCommentEditing) return
    jumpTabletComment(row)
    setTabletCommentId(row.id); setTabletCommentsOpen(false)
  }
  const tablet = useTabletWorkspace()
  const tabletPrefs = useTabletReaderPrefs()
  const tabletAnchor = useRef<HTMLSpanElement>(null)
  const [targets, setTargets] = useState<{toolbar: HTMLElement; workspace: HTMLElement} | null>(null)
  useLayoutEffect(() => {
    if (!tablet) { setTargets(null); return }
    const app = tabletAnchor.current?.closest<HTMLElement>('.app')
    const toolbar = app?.querySelector<HTMLElement>('.tablet-reader-actions-slot')
    const workspace = app?.querySelector<HTMLElement>(':scope > .workspace')
    if (toolbar && workspace) setTargets({toolbar, workspace})
  }, [tablet])
  useEffect(() => {
    if (!tablet) { setTabletCommentId(null);setTabletCommentsOpen(false);return }
    if (open === 'comments') { setOpen(null);setTabletCommentsOpen(true) }
  }, [tablet])
  const [narrow, setNarrow] = useState(readNarrow)
  // Closing the drawer or switching to guide must not cancel an in-flight
  // reading answer, erase the draft, or refetch the whole chat on every tap.
  const [chatMounted, setChatMounted] = useState(false)
  const sheetRef = useRef<HTMLElement>(null)
  const dockRef = useRef<HTMLElement>(null)
  const lastQuoteFocus = useRef<number | undefined>(undefined)
  const viewport = useReaderSheetViewport(open !== null, narrow)
  const assistantOpen = open !== null && ASSISTANT_TABS.includes(open)
  const { immersive, reveal } = useImmersiveDock(!tablet && narrow && isMobileShell() && props.active !== false, open !== null, dockRef, props.paperId)
  const dockHidden = assistantOpen || (open !== null && viewport.keyboard) || immersive
  const dockTab = assistantOpen ? 'chat' : open
  const dockIndex = DOCK_TABS.findIndex(key => key === dockTab)
  const lastDockIndex = useRef(0)
  if (dockIndex >= 0) lastDockIndex.current = dockIndex
  const dockStyle = { '--reader-dock-position': lastDockIndex.current } as CSSProperties
  const sheetStyle = narrow && viewport.height
    ? { '--reader-sheet-vh': viewport.height + 'px', '--reader-sheet-bottom': viewport.bottom + 'px' } as CSSProperties
    : undefined
  useEffect(() => { if (narrow && open === 'chat') setChatMounted(true) }, [narrow, open])
  useEffect(() => {
    if (!narrow || open !== 'chat' || !props.focusChat || lastQuoteFocus.current === props.focusChat.at) return
    lastQuoteFocus.current = props.focusChat.at
    const frame = requestAnimationFrame(() => sheetRef.current?.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({preventScroll:true}))
    return () => cancelAnimationFrame(frame)
  }, [narrow, open, props.focusChat])

  const lastFocus = useRef(props.focusAnnotation)
  const active = PANEL_TABS.find((t) => t.key === open)
  const activeLabel = active?.label
  const [nativeOutline, setNativeOutline] = useState<{ paperId: string; doc: PDFDocumentProxy | null; items: PdfOutlineEntry[] } | null>(null)
  const needsPdfOutline = props.outline.length === 0
  const cachedOutline = nativeOutline?.paperId === props.paperId && nativeOutline.doc === props.pdfDocument ? nativeOutline.items : null
  useEffect(() => {
    if (open !== 'outline' || !needsPdfOutline || !props.pdfDocument || cachedOutline !== null) return
    let cancelled = false
    const doc = props.pdfDocument
    void readPdfOutline(doc, () => cancelled).then(items => {
      if (!cancelled) setNativeOutline({ paperId: props.paperId, doc, items })
    }).catch(() => {
      if (!cancelled) setNativeOutline({ paperId: props.paperId, doc, items: [] })
    })
    return () => { cancelled = true }
  }, [open, needsPdfOutline, props.pdfDocument, props.paperId, cachedOutline])
  const detectedOutline = needsPdfOutline && open === 'outline' ? (cachedOutline?.length ? cachedOutline : outlineFromBlocks(props.paper.blocks)) : []
  const outlineLoading = needsPdfOutline && open === 'outline' && !!props.pdfDocument && cachedOutline === null

  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY)
    const onChange = () => setNarrow(isMobileShell() || mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // 拉宽到桌面宽度后抽屉已不可见，下次缩窄时不应再自动弹出来
  useEffect(() => {
    if (!narrow) setOpen(null)
  }, [narrow])

  // 双击正文里的标注：只有手机端没有左侧栏时才展开底部「批注」面板；
  // 桌面端只切左侧栏，不能把面板再叠到正文下方。
  // 只在 focus 真的更新时展开：窗口刚缩窄时不能拿上次双击的旧目标自动弹抽屉。
  useEffect(() => {
    if (!narrow) {
      lastFocus.current = props.focusAnnotation
      return
    }
    if (!props.focusAnnotation || props.focusAnnotation === lastFocus.current) return
    lastFocus.current = props.focusAnnotation
    if (tablet) {
      if (!tabletCommentEditing) {
        setTabletCommentId(props.focusAnnotation.id)
        setTabletCommentsOpen(false)
      }
      return
    }
    setOpen('comments')
    // 抽屉有入场动画，等它落定后再滚一次，确保目标卡片真的进入可视区
    const id = props.focusAnnotation.id
    const timer = window.setTimeout(() => {
      sheetRef.current
        ?.querySelector(`.note-card[data-annotation-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 260)
    return () => window.clearTimeout(timer)
  }, [props.focusAnnotation, narrow, tablet, tabletCommentEditing])

  // 双击自动阅读重点：同上，桌面端只切左侧「阅读重点」
  useEffect(() => {
    if (!narrow) return
    if (props.focusHighlight) { setOpen('key') }
  }, [props.focusHighlight, narrow])

  // 阅读页划词点「提问」：窄屏没有左侧栏，直接从下方展开「问答」
  useEffect(() => {
    if (!narrow) return
    if (props.focusChat) { setOpen('chat') }
  }, [props.focusChat, narrow])

  useEffect(() => {
    if (!open || props.active === false) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !(tablet && (selectedComment || tabletCommentsOpen))
        && !document.querySelector('.settings-page[role=dialog], .settings-modal[role=dialog], .settings-overlay[role=dialog], .settings-dialog[role=dialog]')) {
        setOpen(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, props.active, tablet, selectedComment, tabletCommentsOpen])

  const hideKeyboard = () => {
    const el = document.activeElement as HTMLElement | null
    if (el && sheetRef.current?.contains(el) && el.matches('textarea,input,[contenteditable=true]')) el.blur()
  }
  const close = () => { hideKeyboard(); setOpen(null) }
  const selectTab = (key: TabKey) => { if (key !== 'chat') hideKeyboard(); setOpen(key); tourBus.emit('reader:tab-visited', { tab: key }) }
  const openSettings: PanelProps['onOpenSettings'] = (kind) => { hideKeyboard(); props.onOpenSettings(kind) }


  const jump = (id: string, page?: number) => {
    props.onJump(id, page)
    if (!tablet) close()
  }

  useEffect(()=>{
    if(!tablet||props.active===false)return
    const handle=(event:Event)=>{
      const detail=(event as CustomEvent).detail
      if(detail?.paperId!==props.paperId)return
      const key=detail.tool
      if(key==='comments'){if(!tabletCommentEditing){setTabletCommentId(null);setTabletCommentsOpen(prev=>!prev)}return}
      if(key==='chat'||key==='outline'||key==='figures'){if((assistantOpen?'chat':open)===key)close();else selectTab(key)}
    }
    window.addEventListener('paperead:tablet:reader-tool',handle)
    return()=>window.removeEventListener('paperead:tablet:reader-tool',handle)
  },[tablet,props.active,props.paperId,tabletCommentEditing,assistantOpen,open])

  // On large touch screens the document and tools each have their own space.
  // Portals keep this component's chat/draft state across mode changes.
  if (tablet) {
    const actions = tabletPrefs.shortcuts.filter(key=> key!=='overview'&&key!=='margin'||props.pdfReading&&(key==='margin'||!!props.pdfDocument)).map(key=>TABLET_TOOLS.find(item=>item.key===key)!)
    const customized=tabletPrefs.shortcuts.join(',')!=='chat,comments,outline,figures'
    const selected = assistantOpen ? 'chat' : open
    const hasCommentPopup = !!selectedComment || tabletCommentsOpen
    const sideOpen = open !== null && open !== 'comments'
    return <>
      <span className="tablet-reader-anchor" ref={tabletAnchor} hidden />
      {targets && createPortal(
        <nav className="tablet-reader-actions" data-customized={customized} aria-label="平板阅读工具">
          {actions.map(item => <button type="button" key={item.key} aria-label={item.label} title={item.label}
            data-tablet-action={item.key} aria-pressed={item.key === 'comments' ? hasCommentPopup : selected === item.key}
            onClick={() => dispatchTabletReaderTool(props.paperId,item.key)}>
            <TabletToolIcon tool={item.key}/><span>{item.label}</span>
          </button>)}
        </nav>, targets.toolbar)}
      {targets && (sideOpen || chatMounted) && createPortal(
        <aside ref={sheetRef} className="mobile-sheet tablet-reader-side-panel" aria-label={assistantOpen ? 'AI 助手' : activeLabel ?? '阅读工具'}
          data-tablet-panel={sideOpen ? open ?? undefined : undefined} data-sheet-hidden={!sideOpen || undefined}
          data-reader-assistant={assistantOpen || undefined} aria-hidden={!sideOpen || undefined} inert={!sideOpen}>
          <header className="tablet-side-panel-head">
            <strong>{assistantOpen ? 'AI 助手' : activeLabel}</strong>
            <button className="tablet-panel-close" type="button" aria-label="关闭面板" onClick={close}><IconClose /></button>
          </header>
          {assistantOpen && <nav className="tablet-assistant-tabs" aria-label="AI 助手功能" role="tablist">
            {ASSISTANT_TABS.map(key => {
              const t = PANEL_TABS.find(tab => tab.key === key)!
              return <button type="button" key={key} role="tab" aria-selected={open === key} onClick={() => selectTab(key)}>{t.label}</button>
            })}
          </nav>}
          <div className="mobile-sheet-body tablet-side-panel-body">
            {(chatMounted || open === 'chat') && <div className="mobile-chat-slot" hidden={open !== 'chat'} inert={open !== 'chat'}>
              <PanelBody {...props} active={props.active !== false && open === 'chat'} onOpenSettings={openSettings} onJump={jump} tab="chat" />
            </div>}
            {open !== null && open !== 'comments' && open !== 'chat' &&
              (open === 'outline' && needsPdfOutline ? <div className="mobile-document-outline" data-outline-kind="pdf">
                {outlineLoading && !detectedOutline.length ? <div className="empty">正在读取目录…</div>
                  : !detectedOutline.length ? <div className="empty">此文档未识别到章节目录</div>
                  : detectedOutline.map(item => <button key={item.id} type="button" className="outline-item mobile-document-outline-item" data-level={item.level}
                    data-outline-page={item.page} style={{ paddingInlineStart: 12 + Math.max(0, item.level - 1) * 12 }} onClick={() => jump('', item.page)}><span>{item.title}</span></button>)}
              </div> : <PanelBody {...props} onOpenSettings={openSettings} onJump={jump} tab={open} />)}
          </div>
        </aside>, targets.workspace)}
      {targets && createPortal(<TabletAnnotationPopup workspace={targets.workspace} active={props.active !== false}
        annotations={props.annotations} item={selectedComment} listOpen={tabletCommentsOpen} pageOf={pageOf}
        onSelect={selectTabletComment} onJump={jumpTabletComment} onClose={closeTabletComment}
        onUpdate={props.onUpdateAnnotation} onEditingChange={setTabletCommentEditing} />, targets.workspace)}
    </>
  }

  // 桌面端左侧栏就是唯一入口，底部工具条与抽屉一律不渲染
  if (!narrow) return null

  return (
    <>
      <nav ref={dockRef} className="mobile-dock" style={dockStyle} data-immersive={immersive || undefined} data-assistant-hidden={assistantOpen || undefined} aria-hidden={dockHidden || undefined} inert={dockHidden} data-open={open !== null} data-keyboard-open={open !== null && viewport.keyboard} aria-label="阅读工具" data-tour="reader-tabs">
        <span className="reader-dock-selection" aria-hidden="true" />
        {DOCK_TABS.map(key => {
          const t = PANEL_TABS.find(tab => tab.key === key)!
          const selected = dockTab === key
          return <button type="button" key={key} className="mobile-dock-item" data-reader-dock-key={key}
            data-tour={'reader-tab-' + key} data-active={selected} aria-pressed={selected}
            onClick={() => selected ? close() : selectTab(key)}>
            {key === 'chat' ? <Sparkles /> : t.icon}
            <span>{key === 'chat' ? '智能阅读' : t.label}</span>
          </button>
        })}
      </nav>
      {immersive && <button type="button" className="reader-dock-reveal" aria-label="显示阅读工具" onClick={reveal}><span aria-hidden="true" /></button>}

      {(open !== null || (narrow && chatMounted)) && (
        <>
          {open !== null && <button
            className="mobile-sheet-scrim"
            aria-label="关闭面板"
            onClick={close}
          />}
          <section
            ref={sheetRef}
            className="mobile-sheet"
            data-reader-assistant={assistantOpen || undefined}
            data-panel={open ?? undefined}
            data-keyboard-open={viewport.keyboard || undefined}
            data-sheet-hidden={open === null || undefined}
            style={sheetStyle}
            role={open !== null ? 'dialog' : undefined}
            aria-modal={open !== null ? true : undefined}
            aria-hidden={open === null || undefined}
            inert={open === null}
            aria-label={activeLabel ?? '阅读工具'}
          >
            <header className="mobile-sheet-head">
              <span className="mobile-sheet-grip" aria-hidden />
              <h2>{assistantOpen ? '智能阅读' : activeLabel}</h2>
              <button
                className="mobile-sheet-close"
                aria-label="关闭"
                onClick={close}
              >
                <IconClose />
              </button>
            </header>
            {assistantOpen && <nav className="mobile-assistant-tabs" style={{ '--assistant-position': ASSISTANT_TABS.indexOf(open!) } as CSSProperties} aria-label="智能阅读功能" role="tablist">
              <span className="reader-assistant-selection" aria-hidden="true" />
              {ASSISTANT_TABS.map(key => {
                const t = PANEL_TABS.find(tab => tab.key === key)!
                return <button type="button" key={key} role="tab" data-tour={'reader-tab-' + key} data-reader-assistant-key={key} aria-selected={open === key} onClick={() => selectTab(key)}>
                  {t.icon}<span>{t.label}</span>
                </button>
              })}
            </nav>}
            <div className="mobile-sheet-body">
              {narrow && (chatMounted || open === 'chat') &&
                <div className="mobile-chat-slot" hidden={open !== 'chat'} inert={open !== 'chat'}>
                  <PanelBody {...props} active={props.active !== false && open === 'chat'} onOpenSettings={openSettings} onJump={jump} tab="chat" />
                </div>}
              {open !== null && open !== 'chat' && (open === 'outline' && needsPdfOutline ? <div className="mobile-document-outline" data-outline-kind="pdf">
                {outlineLoading && !detectedOutline.length ? <div className="empty">正在读取目录…</div>
                  : !detectedOutline.length ? <div className="empty">此文档未识别到章节目录</div>
                  : detectedOutline.map(item => <button key={item.id} type="button" className="outline-item mobile-document-outline-item" data-level={item.level} data-outline-page={item.page}
                    style={{ paddingInlineStart: 12 + Math.max(0, item.level - 1) * 12 }} onClick={() => jump('', item.page)}><span>{item.title}</span></button>)}
              </div> : <PanelBody {...props} onOpenSettings={openSettings} onJump={jump} tab={open} />)}
            </div>
          </section>
        </>
      )}
    </>
  )
}
