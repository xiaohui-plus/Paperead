import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { IconBot, IconChat, IconClose, IconCollapse, IconExpand, IconFileText, IconFolder, IconGlobe, IconList, IconPlus } from '../components/icons'
import { FileTypeIcon } from '../components/fileTypeIcons'

export type WorkspaceTab = 'task' | 'files' | 'sources' | 'chat' | 'agents' | 'preview'
export const WORKSPACE_TABS = {
  task: { label: '任务概览', icon: IconList },
  files: { label: '文件', icon: IconFolder },
  sources: { label: '浏览器', icon: IconGlobe },
  chat: { label: '侧边对话', icon: IconChat },
  agents: { label: '子代理', icon: IconBot },
  preview: { label: '文件预览', icon: IconFileText },
} as const

const RAIL_ITEMS: WorkspaceTab[] = ['task', 'files', 'sources', 'chat', 'agents']
export const WORKSPACE_PANE_MIN = 220
export const WORKSPACE_PANE_MAX = 2400
export const WORKSPACE_PANE_DEFAULT = 450
export const clampWorkspacePane = (w: number) => Math.min(WORKSPACE_PANE_MAX, Math.max(WORKSPACE_PANE_MIN, Math.round(w)))

interface Props {
  active: WorkspaceTab | null
  tabs: WorkspaceTab[]
  previewTitle?: string
  previewTabs?: { id: string; name: string }[]
  activePreviewId?: string | null
  onSelectPreview?: (id: string) => void
  onClosePreview?: (id: string) => void
  onNewChat?: () => void
  sideChatTitle?: string
  paneWidth: number
  maximized: boolean
  onToggle: (tab: WorkspaceTab) => void
  onSelect: (tab: WorkspaceTab) => void
  onCloseTab: (tab: WorkspaceTab) => void
  onCollapse: () => void
  onMaximize: () => void
  onWidth: (width: number) => void
  renderPanel: (tab: WorkspaceTab) => ReactNode
  children: ReactNode
  projectActions?: ReactNode
}

export function ProjectWorkspaceDock({
  active, tabs, previewTitle, previewTabs, activePreviewId, onSelectPreview, onClosePreview, onNewChat, sideChatTitle, paneWidth, maximized, onToggle, onSelect, onCloseTab,
  onCollapse, onMaximize, onWidth, renderPanel, children, projectActions,
}: Props) {
  const paneId = useId()
  // The split pair excludes the project navigation and the slim tool rail.
  // Grid fractions (2fr / 3fr) account for the divider exactly, independent
  // of viewport, sidebar state or browser zoom.
  const wide = active === 'preview' || active === 'sources' || active === 'chat'
  const [wideWidths, setWideWidths] = useState<Partial<Record<WorkspaceTab, number>>>({})
  const wideWidth = active ? wideWidths[active] : undefined
  const [addMenu, setAddMenu] = useState(false)
  const addRef = useRef<HTMLDivElement>(null)
  const tabStripRef = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const pairRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; x: number; width: number; zoom: number; max: number; next: number; wideTab: WorkspaceTab | null } | null>(null)
  const frame = useRef(0)
  useEffect(() => {
    // Keep the selected file's label in sight when dozens of previews are open.
    const strip = tabStripRef.current
    const item = strip?.querySelector<HTMLElement>('.workspace-pane-tab[data-active="true"]')
    if (!strip || !item || !active) return
    const rect = strip.getBoundingClientRect(), selected = item.getBoundingClientRect()
    const scale = rect.width / Math.max(strip.offsetWidth,1) || 1
    if (selected.right > rect.right) strip.scrollLeft += (selected.right-rect.right+4)/scale
    else if (selected.left < rect.left) strip.scrollLeft -= (rect.left-selected.left+4)/scale
  }, [active, activePreviewId, tabs, previewTabs])

  const resetDrag = () => {
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = 0
    drag.current = null
    host.current?.style.removeProperty('--workspace-drag-width')
    host.current?.removeAttribute('data-resizing')
    document.body.classList.remove('is-resizing-rail')
  }
  useEffect(() => () => { if (drag.current) resetDrag() }, [])
  useEffect(() => { if (drag.current) resetDrag() }, [active, maximized])
  useEffect(() => {
    setWideWidths(prev => {
      const next = { ...prev }
      let changed = false
      for (const key of Object.keys(next) as WorkspaceTab[]) {
        if (!tabs.includes(key)) { delete next[key]; changed = true }
      }
      return changed ? next : prev
    })
  }, [tabs])
  useEffect(() => { setAddMenu(false) }, [active])
  useEffect(() => {
    if (!addMenu) return
    const outside = (event: PointerEvent) => {
      if (!addRef.current?.contains(event.target as Node)) setAddMenu(false)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setAddMenu(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [addMenu])

  const available = () => {
    const el = pairRef.current
    const pane = el?.querySelector<HTMLElement>('.research-workspace-pane')
    const main = el?.querySelector<HTMLElement>('.research-workspace-main')
    const pair = (pane?.offsetWidth ?? paneWidth) + (main?.offsetWidth ?? 300)
    return { width: pane?.offsetWidth ?? paneWidth, max: Math.max(WORKSPACE_PANE_MIN, pair - 210), pair }
  }
  const commit = (width: number | null, wideTab: WorkspaceTab | null = wide ? active : null) => {
    if (wideTab) setWideWidths(prev => {
      const next = { ...prev }
      if (width === null) delete next[wideTab]
      else next[wideTab] = width
      return next
    })
    else onWidth(width ?? WORKSPACE_PANE_DEFAULT)
  }
  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || !host.current) return
    event.preventDefault()
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* optional */ }
    const el = host.current
    const zoom = el.getBoundingClientRect().width / Math.max(1, el.offsetWidth) || 1
    const { width, max } = available()
    drag.current = { pointer: event.pointerId, x: event.clientX, width, zoom, max, next: width, wideTab: wide ? active : null }
    el.style.setProperty('--workspace-drag-width', width + 'px')
    el.dataset.resizing = 'true'
    document.body.classList.add('is-resizing-rail')
  }
  const measure = (clientX: number) => {
    const d = drag.current
    if (!d) return
    d.next = Math.min(d.max, Math.max(WORKSPACE_PANE_MIN, d.width - (clientX - d.x) / d.zoom))
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    measure(event.clientX)
    // Only the two pane layouts change during a drag; no React tree render or
    // synchronous localStorage writes per pointer event.
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0
      if (drag.current) host.current?.style.setProperty('--workspace-drag-width', drag.current.next + 'px')
    })
  }
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    if (event.type === 'pointerup') measure(event.clientX)
    const { next, wideTab } = d
    // Retain the last painted geometry until React commits the final value.
    commit(Math.round(next), wideTab)
    resetDrag()
    try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* capture already ended */ }
  }
  return (
    <div ref={host} className="research-workspace-dock" data-open={Boolean(active)} data-maximized={maximized && Boolean(active)}
      data-split={wide && wideWidth === undefined ? 'ratio' : 'fixed'}
      style={{ '--workspace-pane-width': (wideWidth ?? paneWidth) + 'px' } as CSSProperties}>
      <div ref={pairRef} className="research-workspace-pair">
      <div className="research-workspace-main">{children}</div>
      {active && <button type="button" className="research-workspace-scrim" aria-label="收起右侧工作区" onClick={onCollapse} />}
      {active && !maximized && <div className="research-workspace-resizer" role="separator" aria-label="调整右侧工作区宽度"
        aria-orientation="vertical" aria-valuemin={WORKSPACE_PANE_MIN} aria-valuemax={WORKSPACE_PANE_MAX} aria-valuenow={wide ? wideWidth ?? undefined : paneWidth}
        title="拖动调整宽度，双击复位" tabIndex={0}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onDoubleClick={() => commit(null)}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home') {
            event.preventDefault()
            const { width, max } = available()
            commit(event.key === 'Home' ? null : Math.min(max, clampWorkspacePane(width + (event.key === 'ArrowLeft' ? 16 : -16))))
          }
        }} />}
      <aside id={paneId} className="research-workspace-pane" hidden={!active} data-workspace-pane={active ?? ''}
        aria-label={active ? WORKSPACE_TABS[active].label : '右侧工作区'}>
        <header className="workspace-pane-head">
          <div ref={tabStripRef} className="workspace-pane-tabs" role="tablist" aria-label="工作区标签">
            {tabs.flatMap(tab => {
              if (tab === 'preview' && previewTabs?.length) return previewTabs.map(file => (
                <div key={'file:' + file.id} className="workspace-pane-tab workspace-pane-file-tab"
                  data-active={active === 'preview' && activePreviewId === file.id}>
                  <button type="button" role="tab" aria-selected={active === 'preview' && activePreviewId === file.id}
                    title={file.name} aria-label={file.name} onClick={() => { onSelectPreview?.(file.id); onSelect('preview') }}>
                    <FileTypeIcon name={file.name} /><span>{file.name}</span>
                  </button>
                  <button type="button" className="workspace-tab-close" aria-label={'关闭 ' + file.name}
                    title={'关闭 ' + file.name} onClick={() => onClosePreview?.(file.id)}><IconClose /></button>
                </div>
              ))
              const item = WORKSPACE_TABS[tab], Icon = item.icon
              const label = tab === 'preview' && previewTitle ? previewTitle : tab === 'chat' && sideChatTitle ? sideChatTitle : item.label
              return [<div key={tab} className="workspace-pane-tab" data-active={active === tab}>
                <button type="button" role="tab" aria-selected={active === tab} title={label}
                  aria-label={item.label + '标签'} onClick={() => onSelect(tab)}>
                  <Icon /><span>{label}</span>
                </button>
                <button type="button" className="workspace-tab-close" aria-label={'关闭' + item.label + '标签'} title={'关闭' + item.label + '标签'} onClick={() => onCloseTab(tab)}><IconClose /></button>
              </div>]
            })}
          </div>
          <div ref={addRef} className="workspace-pane-add-wrap">
            <button type="button" className="workspace-pane-add" aria-label="添加工作区标签" aria-expanded={addMenu}
              title="添加标签" onClick={() => setAddMenu(value => !value)}><IconPlus /></button>
            {addMenu && <div className="workspace-pane-add-menu" role="menu">
              {RAIL_ITEMS.map(tab => {
                const { label, icon: Icon } = WORKSPACE_TABS[tab]
                return <button key={tab} type="button" role="menuitem" onClick={() => {
                  setAddMenu(false)
                  if (tab === 'chat' && onNewChat) onNewChat()
                  onSelect(tab)
                }}><Icon /><span>{tab === 'chat' ? '新建侧边对话' : label}</span></button>
              })}
            </div>}
          </div>
          <div className="workspace-pane-actions">
            <button type="button" title={maximized ? '还原分栏' : '展开工作区'} aria-label={maximized ? '还原分栏' : '展开工作区'} onClick={onMaximize}>{maximized ? <IconCollapse /> : <IconExpand />}</button>
            <button type="button" title="关闭右侧工作区" aria-label="关闭右侧工作区" onClick={onCollapse}><IconClose /></button>
          </div>
        </header>
        <div className="workspace-pane-content">
          {tabs.map(tab => <section key={tab} className="workspace-pane-view" role="tabpanel"
            aria-label={WORKSPACE_TABS[tab].label} hidden={active !== tab}>{renderPanel(tab)}</section>)}
        </div>
      </aside>
      </div>
      <nav className="research-workspace-rail" aria-label="右侧工作区工具" data-tour="project-rail-tabs">
        {(tabs.includes('preview') ? [...RAIL_ITEMS, 'preview' as const] : RAIL_ITEMS).map(tab => {
          const { label, icon: Icon } = WORKSPACE_TABS[tab]
          return <button key={tab} type="button" data-workspace-tab={tab} aria-label={label} title={label}
            aria-expanded={active === tab} aria-controls={paneId} data-active={active === tab}
            onClick={() => onToggle(tab)}><Icon /></button>
        })}
        {projectActions}
      </nav>
    </div>
  )
}
