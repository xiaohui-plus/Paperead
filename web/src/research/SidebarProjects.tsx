import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { researchApi, type ProjectKind, type ProjectSummary, type SessionSummary, type SendMeta } from '../lib/researchApi'
import { IconChevron, IconFolder, IconPlus, IconSearch } from '../components/icons'
import './research-workspace-shell.css'
import { NativeWorkspaceEntry } from './NativeWorkspaceEntry'

export interface ProjectOpenOptions {
  rename?: boolean
  sessionId?: string | null
  initialText?: string
  initialMeta?: SendMeta
  kind?: ProjectKind
}

interface Props {
  kind: ProjectKind
  projects: ProjectSummary[]
  activeId?: string | null
  activeSessionId?: string | null
  refreshVersion?: number
  loading: boolean
  error: string | null
  creating: boolean
  onCreate: () => void
  onOpen: (project: ProjectSummary, options?: ProjectOpenOptions) => void
  onRetry: () => void
  onMutation?: () => void
}

type SessionBucket = { items: SessionSummary[]; loading: boolean; error: string | null }
type RenameTarget = { project: ProjectSummary; session: SessionSummary; draft: string }

const expandedKey = (_kind: ProjectKind) => 'paperead:project-list-expanded:v3'
const HISTORY_KEY = 'paperead:project-history-expanded:v1'
const DEFAULT_OPEN_PROJECTS = 3
const RECENT_HISTORY_LIMIT = 3

function readHistoryExpanded(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}

function readExpanded(kind: ProjectKind): string[] | null {
  try {
    const raw = localStorage.getItem(expandedKey(kind))
    if (raw === null) return null
    const data: unknown = JSON.parse(raw)
    return Array.isArray(data) ? data.filter((item): item is string => typeof item === 'string') : null
  } catch {
    return null
  }
}
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试'

/** Persistent project/session tree. Children are loaded lazily and remain
 * expanded when a session opens, while the main workspace changes in place. */
export function SidebarProjects({
  kind,
  projects,
  activeId = null,
  activeSessionId = null,
  refreshVersion = 0,
  loading,
  error,
  creating,
  onCreate,
  onOpen,
  onRetry,
  onMutation,
}: Props) {
  const initial = useRef(readExpanded(kind)).current
  const seeded = useRef(initial !== null)
  const [expanded, setExpanded] = useState<string[]>(initial ?? [])
  const [historyExpanded, setHistoryExpanded] = useState<string[]>(readHistoryExpanded)
  const [sectionOpen, setSectionOpen] = useState(true)
  const [buckets, setBuckets] = useState<Record<string, SessionBucket>>({})
  const bucketsRef = useRef<Record<string, SessionBucket>>({})
  const requestIds = useRef<Record<string, number>>({})
  const alive = useRef(true)
  const [menu, setMenu] = useState<string | null>(null)
  const [rename, setRename] = useState<RenameTarget | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [searchHits, setSearchHits] = useState<(SessionSummary & { snippet: string })[]>([])
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [fullText, setFullText] = useState(true)
  const searching = searchOpen && !!searchText.trim()
  useEffect(() => {
    const q = searchText.trim()
    setSearchHits([])
    setSearchError('')
    if (!searchOpen || !q) { setSearchBusy(false); return }
    const controller = new AbortController()
    setSearchBusy(true)
    const timer = window.setTimeout(() => {
      researchApi.searchSessions(q, controller.signal).then(result => {
        if (controller.signal.aborted) return
        setSearchHits(result.items)
        setFullText(result.fullText)
      }).catch(err => { if (!controller.signal.aborted) setSearchError(errorText(err)) })
        .finally(() => { if (!controller.signal.aborted) setSearchBusy(false) })
    }, 250)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [searchOpen, searchText])
  const treeRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLElement>(null)
  const lastAutoScroll = useRef('')
  const renameRef = useRef<HTMLInputElement>(null)
  const mutationBusy = useRef(false)
  const renameCancelled = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const storeBucket = useCallback((id: string, next: SessionBucket) => {
    if (!alive.current) return
    bucketsRef.current = { ...bucketsRef.current, [id]: next }
    setBuckets(bucketsRef.current)
  }, [])

  const loadSessions = useCallback(async (id: string, options?: { silent?: boolean; force?: boolean }) => {
    const old = bucketsRef.current[id]
    if (old?.loading && !options?.force) return
    const token = (requestIds.current[id] ?? 0) + 1
    requestIds.current[id] = token
    storeBucket(id, {
      items: old?.items ?? [],
      loading: true,
      error: options?.silent ? old?.error ?? null : null,
    })
    try {
      const rows = await researchApi.listSessions(id)
      if (!alive.current || requestIds.current[id] !== token) return
      storeBucket(id, { items: rows, loading: false, error: null })
    } catch (err) {
      if (!alive.current || requestIds.current[id] !== token) return
      storeBucket(id, { items: old?.items ?? [], loading: false, error: errorText(err) })
    }
  }, [storeBucket])

  // Only the newest three projects are expanded when the layout is first
  // used. The active project is kept visible and later explicit folds persist.
  useEffect(() => {
    if (!seeded.current && projects.length > 0) {
      seeded.current = true
      setExpanded(prev => [...new Set([...prev, ...projects.slice(0, DEFAULT_OPEN_PROJECTS).map(p => p.id), ...(activeId ? [activeId] : [])])])
    }
  }, [projects, activeId])
  useEffect(() => {
    if (!activeId) return
    setExpanded(prev => prev.includes(activeId) ? prev : [...prev, activeId])
  }, [activeId])
  useEffect(() => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(historyExpanded)) } catch { /* private windows */ }
  }, [historyExpanded])

  // Reveal a selected older session only within this list. Do not yank the
  // scroll position during routine title polling or while the user scrolls.
  useEffect(() => {
    if (!activeId || !sectionOpen || searching) return
    const key = activeId + ':' + (activeSessionId || '')
    if (lastAutoScroll.current === key) return
    const list = listRef.current
    if (!list) return
    const node = activeSessionId
      ? Array.from(list.querySelectorAll<HTMLElement>('[data-session-id]')).find(el => el.dataset.sessionId === activeSessionId)
      : Array.from(list.querySelectorAll<HTMLElement>('[data-project-id]')).find(el => el.dataset.projectId === activeId)?.querySelector<HTMLElement>('.research-project-row')
    if (!node) return
    lastAutoScroll.current = key
    const row = node.getBoundingClientRect(), frame = list.getBoundingClientRect()
    if (row.top < frame.top) list.scrollTop -= frame.top - row.top + 4
    else if (row.bottom > frame.bottom) list.scrollTop += row.bottom - frame.bottom + 4
  }, [activeId, activeSessionId, buckets, expanded, sectionOpen, searching])

  useEffect(() => {
    if (!seeded.current) return
    try { localStorage.setItem(expandedKey(kind), JSON.stringify(expanded)) } catch { /* private windows */ }
    for (const id of expanded) {
      if (projects.some(project => project.id === id) && !bucketsRef.current[id]) {
        void loadSessions(id)
      }
    }
  }, [expanded, projects, kind, loadSessions])

  const previousRefresh = useRef(refreshVersion)
  useEffect(() => {
    if (previousRefresh.current === refreshVersion) return
    previousRefresh.current = refreshVersion
    for (const id of expanded) if (projects.some(p => p.id === id)) {
      void loadSessions(id, { silent: true, force: true })
    }
  }, [refreshVersion, expanded, projects, loadSessions])

  // Running and selected sessions can change title/status outside the tree.
  // Poll only expanded projects that matter now, rather than every project.
  useEffect(() => {
    const ids = expanded.filter(id => id === activeId || projects.some(p => p.id === id && p.running))
    if (!ids.length) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      for (const id of ids) void loadSessions(id, { silent: true })
    }, 7000)
    return () => window.clearInterval(timer)
  }, [expanded, activeId, projects, loadSessions])

  useEffect(() => {
    if (rename) renameRef.current?.focus()
  }, [rename?.session.id])
  useEffect(() => {
    if (!menu) return
    const outside = (event: PointerEvent) => {
      if (!treeRef.current?.contains(event.target as Node)) {
        setMenu(null); setConfirmDelete(null)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setMenu(null); setConfirmDelete(null) }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [menu])

  const toggle = (id: string) => {
    seeded.current = true
    setExpanded(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }
  const ensureExpanded = (id: string) => {
    seeded.current = true
    setExpanded(prev => prev.includes(id) ? prev : [...prev, id])
  }
  const openProject = (project: ProjectSummary, options?: ProjectOpenOptions) => {
    ensureExpanded(project.id)
    setMenu(null)
    setConfirmDelete(null)
    onOpen(project, options)
  }
  const toggleMenu = (key: string) => {
    setMenu(prev => prev === key ? null : key)
    setConfirmDelete(null)
    setActionError('')
  }
  const patchSession = (projectId: string, fn: (items: SessionSummary[]) => SessionSummary[]) => {
    const bucket = bucketsRef.current[projectId] ?? { items: [], loading: false, error: null }
    requestIds.current[projectId] = (requestIds.current[projectId] ?? 0) + 1
    storeBucket(projectId, { ...bucket, items: fn(bucket.items), loading: false })
  }
  const commitRename = async (event?: FormEvent) => {
    event?.preventDefault()
    const target = rename, name = target?.draft.trim()
    if (!target || renameCancelled.current || mutationBusy.current) return
    if (!name || name === target.session.title) { setRename(null); return }
    mutationBusy.current = true
    setBusyId(target.session.id)
    setActionError('')
    try {
      const updated = await researchApi.renameSession(target.session.id, name)
      patchSession(target.project.id, rows => rows.map(row => row.id === updated.id ? updated : row))
      setRename(null)
      onMutation?.()
    } catch (err) {
      setActionError(errorText(err))
    } finally {
      mutationBusy.current = false
      setBusyId(null)
    }
  }
  const deleteSession = async (project: ProjectSummary, session: SessionSummary) => {
    if (mutationBusy.current) return
    mutationBusy.current = true
    setBusyId(session.id)
    setActionError('')
    try {
      await researchApi.deleteSession(session.id)
      patchSession(project.id, rows => rows.filter(row => row.id !== session.id))
      setMenu(null)
      setConfirmDelete(null)
      if (activeSessionId === session.id) onOpen(project, { sessionId: null })
      onMutation?.()
    } catch (err) {
      setActionError(errorText(err))
    } finally {
      mutationBusy.current = false
      setBusyId(null)
    }
  }

  return (
    <div ref={treeRef} className="library-folders project-section research-project-tree" data-kind={kind} data-searching={searching}>
      <div className="folders-head research-project-heading">
        <button type="button" className="research-section-toggle" aria-expanded={sectionOpen} aria-controls="research-project-list"
          title={sectionOpen ? '折叠项目列表' : '展开项目列表'} onClick={() => { setSectionOpen(v => !v); setSearchOpen(false); setSearchText('') }}>
          <span>项目</span><IconChevron />
        </button>
        <div className="research-heading-actions">
          <button type="button" className="icon-btn research-heading-action" title="搜索会话" aria-label="搜索会话" aria-expanded={searchOpen}
            onClick={() => { setSearchOpen(v => !v); setSectionOpen(true); setSearchText('') }}><IconSearch /></button>
          <button type="button" className="icon-btn research-heading-action" title="新建项目" aria-label="新建项目" disabled={creating}
            onClick={() => { setSectionOpen(true); setSearchOpen(false); setSearchText(''); onCreate() }}><IconPlus /></button>
        </div>
      </div>
      {sectionOpen && searchOpen && <div className="research-session-search">
        <input autoFocus aria-label="搜索科研会话" placeholder="搜索会话内容" value={searchText} onChange={e => setSearchText(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { setSearchOpen(false); setSearchText('') } }} />
        {searchText.trim() && <div className="research-session-search-hits" aria-live="polite" title={!fullText ? "离线时仅检索可用会话" : undefined}>
          {searchBusy ? <small>搜索中…</small> : searchError ? <small>{searchError}</small> : <>
            {searchHits.map(hit => {
              const project = projects.find(p => p.id === hit.projectId)
              if (!project) return null
              return <button key={hit.id} onClick={() => { openProject(project, { sessionId: hit.id }); setSearchOpen(false); setSearchText('') }}><strong>{hit.title || '未命名会话'}</strong><span>{project.name}{hit.snippet ? ' · ' + hit.snippet : ''}</span></button>
            })}
            {!searchHits.length && <small>没有匹配的会话</small>}
          </>}
        </div>}
      </div>}
      {sectionOpen && loading && projects.length === 0 && (
        <div className="project-skeleton" aria-label="正在加载项目"><span /><span /><span /></div>
      )}
      {error && (
        <div className="research-tree-error" role="status">
          <span>{error}</span><button type="button" className="project-retry" onClick={onRetry}>重试</button>
        </div>
      )}
      {actionError && <p className="research-tree-error" role="alert">{actionError}</p>}
      {sectionOpen && !searching && projects.length > 0 && (
        <nav ref={listRef} id="research-project-list" className="project-list" aria-label="项目及会话">
          {projects.map(project => {
            const open = expanded.includes(project.id)
            const bucket = buckets[project.id]
            const sessions = bucket?.items ?? []
            const showHistory = historyExpanded.includes(project.id)
            const recent = sessions.slice(0, RECENT_HISTORY_LIMIT)
            // Keep the selected older conversation and an active rename visible
            // even after folding; the remaining older rows stay collapsed.
            const pinned = sessions.filter(session =>
              ((project.id === activeId && session.id === activeSessionId) || session.id === rename?.session.id)
              && !recent.some(row => row.id === session.id))
            const visibleSessions = showHistory ? sessions : [...recent, ...pinned]
            const hiddenCount = sessions.length - visibleSessions.length
            const projectKey = 'p:' + project.id
            return (
              <div className="research-project-node" data-project-id={project.id} key={project.id} data-active={project.id === activeId}>
                <div className="research-project-row" data-root-active={project.id === activeId && !activeSessionId}>
                  <button type="button" className="research-project-expand" title={open ? '折叠项目' : '展开项目'}
                    aria-label={(open ? '折叠 ' : '展开 ') + project.name} aria-expanded={open}
                    aria-controls={'project-sessions-'+project.id} onClick={()=>toggle(project.id)}>
                    <span className="research-folder-glyph" aria-hidden="true">
                      {open ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round"><path d="M3 18V6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v1"/><path d="M3 18l3-8h16l-3.5 9H5a2 2 0 0 1-2-1Z"/></svg> : <IconFolder />}
                    </span>
                    <span className="research-folder-chevron" aria-hidden="true"><IconChevron /></span>
                  </button>
                  <button type="button" className="research-project-link" title={project.name}
                    aria-current={project.id === activeId && !activeSessionId ? 'page' : undefined}
                    onClick={() => openProject(project, { sessionId: null })}>
                    <span>{project.name}</span>
                    {project.running && <i className="project-running" title="有会话正在运行"/>}
                  </button>
                  <button type="button" className="research-project-new-session" title="新建会话" aria-label={project.name+' 新建会话'}
                    onClick={() => openProject(project, { sessionId: null })}><IconPlus/></button>
                  <button type="button" className="research-tree-more" title="项目操作" aria-label={project.name+' 项目操作'}
                    aria-expanded={menu === projectKey} onClick={() => toggleMenu(projectKey)}>···</button>
                </div>
                {menu === projectKey && (
                  <div className="research-tree-actions">
                    <button type="button" onClick={()=>openProject(project,{rename:true,sessionId:project.id===activeId?activeSessionId:null})}>重命名</button>
                    <button type="button" onClick={()=>openProject(project,{sessionId:null})}>新建会话</button>
                  </div>
                )}
                {open && (
                  <div className="research-project-sessions" id={'project-sessions-'+project.id}>
                    {bucket?.loading && !bucket.items.length && <span className="research-tree-loading" role="status">加载会话…</span>}
                    {bucket?.error && <div className="research-tree-error" role="status"><span>{bucket.error}</span><button type="button" onClick={()=>void loadSessions(project.id,{force:true})}>重试</button></div>}
                    <div id={'project-history-'+project.id} className="research-history-rows">
                    {visibleSessions.map(session => {
                      const sessionKey = 's:' + session.id
                      const current = project.id === activeId && session.id === activeSessionId
                      return <div key={session.id} data-session-id={session.id} data-active={current} className="research-session-node">
                        <div className="research-session-row">
                          {rename?.session.id === session.id ? (
                            <form className="research-session-rename" onSubmit={commitRename}>
                              <input ref={renameRef} value={rename.draft} maxLength={100} aria-label="重命名会话"
                                disabled={busyId === session.id} onChange={e=>setRename(prev=>prev?{...prev,draft:e.target.value}:prev)}
                                onBlur={()=>void commitRename()}
                                onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();renameCancelled.current=true;setRename(null)}}}/>
                            </form>
                          ) : (
                            <button type="button" className="research-session-link" aria-current={current?'page':undefined}
                              title={session.title || '新会话'}
                              onClick={() => openProject(project, { sessionId: session.id })}>
                              <span>{session.title || '新会话'}</span>
                              {session.running && <i className="project-running" title="正在运行"/>}
                            </button>
                          )}
                          <button type="button" className="research-tree-more research-session-menu" title="会话操作"
                            aria-label={(session.title||'新会话')+' 会话操作'} aria-expanded={menu===sessionKey}
                            onClick={()=>toggleMenu(sessionKey)}>···</button>
                        </div>
                        {menu === sessionKey && (
                          <div className="research-tree-actions">
                            {confirmDelete === session.id ? (
                              <>
                                <span>确认删除会话？</span>
                                <button type="button" className="is-danger" disabled={busyId===session.id} onClick={()=>void deleteSession(project,session)}>删除</button>
                                <button type="button" onClick={()=>setConfirmDelete(null)}>取消</button>
                              </>
                            ) : (
                              <>
                                <button type="button" onClick={()=>{renameCancelled.current=false;setRename({project,session,draft:session.title});setMenu(null)}}>重命名</button>
                                <NativeWorkspaceEntry sessionId={session.id} onClose={()=>setMenu(null)} onError={setActionError} />
                                <button type="button" className="is-danger" onClick={()=>setConfirmDelete(session.id)}>删除会话</button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    })}
                    </div>
                    {(hiddenCount > 0 || (showHistory && sessions.length > RECENT_HISTORY_LIMIT)) && (
                      <button type="button" className="research-history-toggle"
                        aria-expanded={showHistory} aria-controls={'project-history-'+project.id}
                        title={showHistory ? '收起较早历史记录' : '展开较早历史记录'}
                        onClick={() => setHistoryExpanded(prev => showHistory ? prev.filter(id => id !== project.id) : [...prev, project.id])}>
                        <IconChevron /><span>{showHistory ? '收起历史' : hiddenCount > 0 ? '更多历史 · ' + hiddenCount : '展开历史'}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </nav>
      )}
    </div>
  )
}
