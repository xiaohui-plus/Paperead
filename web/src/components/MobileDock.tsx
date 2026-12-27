import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  PANEL_TABS,
  PanelBody,
  type PanelProps,
  type TabKey,
} from './LeftPanel'
import { IconClose } from './icons'
import { isMobileShell } from '../lib/mobile'
import { Sparkles } from 'lucide-react'
import { tourBus } from '../tour/tourBus'

interface Props extends PanelProps {
  /** 打开面板时先把阅读区滚到对应段落，再收起面板。 */
  onJump: (id: string, page?: number) => void
  localPdfOnly?: boolean
}

const NARROW_QUERY = '(max-width: 860px)'
const ASSISTANT_TABS: TabKey[] = ['chat', 'outline', 'key', 'lineage']
const DOCK_TABS = ['chat', 'guide', 'comments', 'figures'] as const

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
  const [pageLimit,setPageLimit]=useState(120)
  const [open, setOpen] = useState<TabKey | null>(null)
  const [narrow, setNarrow] = useState(readNarrow)
  // Closing the drawer or switching to guide must not cancel an in-flight
  // reading answer, erase the draft, or refetch the whole chat on every tap.
  const [chatMounted, setChatMounted] = useState(false)
  const sheetRef = useRef<HTMLElement>(null)
  const lastQuoteFocus = useRef<number | undefined>(undefined)
  const viewport = useReaderSheetViewport(open !== null, narrow)
  const assistantOpen = open !== null && ASSISTANT_TABS.includes(open)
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
  const activeLabel=props.localPdfOnly&&open==='outline'?'页面':active?.label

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
    setOpen('comments')
    // 抽屉有入场动画，等它落定后再滚一次，确保目标卡片真的进入可视区
    const id = props.focusAnnotation.id
    const timer = window.setTimeout(() => {
      document
        .querySelector(`.mobile-sheet .note-card[data-annotation-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 260)
    return () => window.clearTimeout(timer)
  }, [props.focusAnnotation, narrow])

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
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented
        && !document.querySelector('.settings-page[role=dialog], .settings-modal[role=dialog], .settings-overlay[role=dialog], .settings-dialog[role=dialog]')) {
        setOpen(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const hideKeyboard = () => {
    const el = document.activeElement as HTMLElement | null
    if (el && sheetRef.current?.contains(el) && el.matches('textarea,input,[contenteditable=true]')) el.blur()
  }
  const close = () => { hideKeyboard(); setOpen(null) }
  const selectTab = (key: TabKey) => { if (key !== 'chat') hideKeyboard(); setOpen(key); tourBus.emit('reader:tab-visited', { tab: key }) }
  const openSettings: PanelProps['onOpenSettings'] = (kind) => { hideKeyboard(); props.onOpenSettings(kind) }


  const jump = (id: string, page?: number) => {
    props.onJump(id, page)
    close()
  }

  // 桌面端左侧栏就是唯一入口，底部工具条与抽屉一律不渲染
  if (!narrow) return null

  return (
    <>
      <nav className="mobile-dock" style={dockStyle} data-open={open !== null} data-keyboard-open={open !== null && viewport.keyboard} aria-label="阅读工具" data-tour="reader-tabs">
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
            data-reader-assistant={assistantOpen || open === 'guide' || undefined}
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
                  {t.icon}<span>{props.localPdfOnly && key === 'outline' ? '页码' : t.label}</span>
                </button>
              })}
            </nav>}
            <div className="mobile-sheet-body">
              {narrow && (chatMounted || open === 'chat') &&
                <div className="mobile-chat-slot" hidden={open !== 'chat'} inert={open !== 'chat'}>
                  <PanelBody {...props} active={props.active !== false && open === 'chat'} onOpenSettings={openSettings} onJump={jump} tab="chat" />
                </div>}
              {open !== null && open !== 'chat' && (props.localPdfOnly && open==='outline' ? <>
                <div className="mobile-local-pages">{Array.from({length:Math.min(props.paper.page_count,pageLimit)},(_,i)=><button key={i} onClick={()=>jump('',i+1)}>{i+1}</button>)}</div>
                {pageLimit<props.paper.page_count&&<button className="mobile-local-pages-more" onClick={()=>setPageLimit(n=>n+120)}>查看更多页面</button>}
              </> : <PanelBody {...props} onOpenSettings={openSettings} onJump={jump} tab={open} />)}
            </div>
          </section>
        </>
      )}
    </>
  )
}
