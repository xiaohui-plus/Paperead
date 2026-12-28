import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconBook,
  IconChevron,
  IconClipboard,
  IconCopy,
  IconEdit,
  IconFolder,
  IconRefresh,
  IconSearch,
  IconScissors,
  IconTrash,
} from '../components/icons'
import { FileTypeIcon } from '../components/fileTypeIcons'
import {
  researchApi,
  type FsEntry,
  type ProjectListing,
} from '../lib/researchApi'

import './workspace-file-tree.css'
import { WorkspaceTransferDialog } from './WorkspaceTransferDialog'

interface Props {
  projectId: string
  rootPath: string
  activeFile?: string | null
  onOpenFile: (entry: FsEntry) => void
  onError?: (message: string) => void
  compact?: boolean
  projectName?: string
  toolbarActions?: ReactNode
  onFileChanged?: (oldPath: string, newPath?: string) => void
}

type Clipboard = {
  path: string
  name: string
  isDir: boolean
  mode: 'copy' | 'cut'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '无法读取工作文件夹'
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

function iconFor(entry: FsEntry) {
  if (entry.isDir) return <IconFolder />
  return <FileTypeIcon name={entry.name} mime={entry.mime} />
}


/** 项目工作文件夹的 Jupyter 式浏览：双击文件预览，右键可改名、复制、剪切、删除。 */
export function WorkspaceFileTree({
  projectId,
  rootPath,
  activeFile,
  onOpenFile,
  onError,
  compact = false, projectName, toolbarActions, onFileChanged,
}: Props) {
  const [directories, setDirectories] = useState<Record<string, ProjectListing>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']))
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [path, setPath] = useState('')
  const requested = useRef(new Set<string>())
  const inFlight = useRef(new Map<string, AbortController>())
  const queryRef = useRef('')
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const epoch = useRef(0)
  const mounted = useRef(false)
  const [rootLabel, setRootLabel] = useState(rootPath)
  const normalizedActive = (activeFile || '').replace(/\\/g, '/')
  const normalizedRoot = rootLabel.replace(/\\/g, '/').replace(/\/$/, '')
  const rootMatches = normalizedRoot && normalizedActive.toLowerCase().startsWith(normalizedRoot.toLowerCase() + '/')
  const selectedPath = rootMatches ? normalizedActive.slice(normalizedRoot.length + 1) :
    /^(?:[a-z]:|\/)/i.test(normalizedActive) ? '' : normalizedActive
  const [actionError, setActionError] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ entry: FsEntry; x: number; y: number } | null>(
    null,
  )
  const [clipboard, setClipboard] = useState<Clipboard | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [transfer,setTransfer] = useState<{mode:'export'|'import';path?:string}|null>(null)

  const cancelDirectoryRequests = useCallback(() => {
    epoch.current++
    for (const controller of inFlight.current.values()) controller.abort()
    inFlight.current.clear()
    requested.current.clear()
  }, [])

  const load = useCallback(async (target: string, force = false, next?: ProjectListing) => {
    if (inFlight.current.has(target) || (requested.current.has(target) && !force && !next)) return
    const offset = next?.nextOffset ?? 0
    if (next && next.nextOffset == null) return
    requested.current.add(target)
    const generation = epoch.current
    const controller = new AbortController()
    inFlight.current.set(target, controller)
    setPending(prev => new Set(prev).add(target))
    setFailures(prev => { const updated = { ...prev }; delete updated[target]; return updated })
    try {
      const listing = await researchApi.projectExplorer(projectId, target, {
        offset, limit: 160, q: queryRef.current, revision: next?.revision, signal: controller.signal,
      })
      if (!mounted.current || generation !== epoch.current) return
      setDirectories(prev => {
        const previous = prev[target]
        if (!next || !previous) return { ...prev, [target]: listing }
        const seen = new Set(previous.items.map(entry => entry.path))
        return { ...prev, [target]: { ...listing, items: [...previous.items,
          ...listing.items.filter(entry => !seen.has(entry.path))] } }
      })
      if (listing.root) setRootLabel(listing.root)
    } catch (loadError) {
      if (!mounted.current || generation !== epoch.current || controller.signal.aborted) return
      requested.current.delete(target)
      setFailures(prev => ({ ...prev, [target]: errorText(loadError) }))
    } finally {
      if (mounted.current && generation === epoch.current) {
        inFlight.current.delete(target)
        setPending(prev => { const updated = new Set(prev); updated.delete(target); return updated })
      }
    }
  }, [projectId])

  useEffect(() => {
    mounted.current = true
    cancelDirectoryRequests()
    queryRef.current = ''
    setDirectories({})
    setFailures({})
    setPending(new Set())
    setRootLabel(rootPath)
    setPath('')
    setExpanded(new Set(['']))
    void load('')
    return () => { mounted.current = false; cancelDirectoryRequests() }
  }, [projectId, rootPath, load, cancelDirectoryRequests])

  // Filter each expanded directory on the server, including entries beyond the
  // first page. Never recursively scan unexpanded folders while typing.
  useEffect(() => {
    const query = search.trim()
    if (query === queryRef.current) return
    const timer = window.setTimeout(() => {
      if (!mounted.current || query === queryRef.current) return
      queryRef.current = query
      cancelDirectoryRequests()
      setDirectories({})
      setFailures({})
      setPending(new Set())
      for (const directory of expandedRef.current) void load(directory)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [search, load, cancelDirectoryRequests])

  // Reveal the selected file's ancestors without scanning the rest of the workspace.
  useEffect(() => {
    if (!selectedPath) return
    const segments = selectedPath.split('/').filter(Boolean)
    if (segments.some(segment => segment === '..' || segment === '.')) return
    const ancestors = segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join('/'))
    setExpanded(prev => new Set([...prev, '', ...ancestors]))
    for (const directory of ancestors) void load(directory)
  }, [selectedPath, load, rootPath])

  useEffect(() => {
    if (!menu) return
    const close = (event: MouseEvent) => {
      if (!(event.target as Element).closest('.project-tree-menu')) setMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)

    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])

  useEffect(() => {
    if (!renaming) return
    const input = inputRef.current
    input?.focus()
    input?.select()
  }, [renaming])

  const go = (target: string) => {
    setSelected(null)
    setPath(target)
    if (target && expanded.has(target)) {
      setExpanded(prev => { const next = new Set(prev); next.delete(target); return next })
    } else {
      setExpanded(prev => new Set(prev).add(target))
      void load(target)
    }
  }
  const refresh = () => {
    cancelDirectoryRequests()
    setPending(new Set())
    setDirectories({})
    setFailures({})
    for (const directory of expanded) void load(directory)
  }

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setActionError('')
    try {
      await work()
      refresh()
    } catch (workError) {
      const message = errorText(workError)
      setActionError(message)
      onError?.(message)
    } finally {
      setBusy(false)
    }
  }

  const openEntry = (entry: FsEntry) => {
    if (entry.isDir) go(entry.path)
    else {
      setSelected(entry.path)
      onOpenFile(entry)
    }
  }

  const copyText = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value)
    } catch {
      setActionError('复制失败，请检查剪贴板权限。')
    }
  }

  const cut = (entry: FsEntry) => {
    setClipboard({
      path: entry.path,
      name: entry.name,
      isDir: entry.isDir,
      mode: 'cut',
    })
    setSelected(entry.path)
    setMenu(null)
  }

  const copy = (entry: FsEntry) => {
    setClipboard({
      path: entry.path,
      name: entry.name,
      isDir: entry.isDir,
      mode: 'copy',
    })
    setSelected(entry.path)
    setMenu(null)
  }

  const paste = (targetDir: string) => {
    if (!clipboard) return
    setMenu(null)
    void run(async () => {
      const transferred = await researchApi.transferExplorerItem(
        projectId,
        clipboard.path,
        targetDir,
        clipboard.mode === 'cut' ? 'move' : 'copy',
      )
      if (clipboard.mode === 'cut') { onFileChanged?.(clipboard.path, transferred.path); setClipboard(null) }
    })
  }

  const remove = (entry: FsEntry) => {
    setMenu(null)
    const what = entry.isDir ? '文件夹及其中的所有文件' : '文件'
    if (!window.confirm(`确定删除${what}「${entry.name}」？删除后无法恢复。`)) {
      return
    }
    void run(async () => {
      await researchApi.deleteExplorerItem(projectId, entry.path)
      onFileChanged?.(entry.path)
      if (selected === entry.path) setSelected(null)
      if (clipboard?.path === entry.path) setClipboard(null)
    })
  }

  const startRename = (entry: FsEntry) => {
    setMenu(null)
    setRenaming(entry.path)
    setDraft(entry.name)
  }

  const commitRename = (entry: FsEntry) => {
    const name = draft.trim()
    setRenaming(null)
    if (!name || name === entry.name) return
    setSelected(null)
    void run(async () => {
      const renamed = await researchApi.renameExplorerItem(projectId, entry.path, name)
      onFileChanged?.(entry.path, renamed.path)
    })
  }

  const renderBranch = (directory: string, depth = 0): ReactNode => {
    if (depth > 40) return null
    const listing = directories[directory]
    const issue = failures[directory]
    return <>
      {pending.has(directory) && !listing && <p className="workspace-tree-message" style={{ paddingLeft: 12 + depth * 13 }}>正在读取…</p>}
      {issue && <div className="workspace-tree-message workspace-tree-error" style={{ paddingLeft: 12 + depth * 13 }}><span>{issue}</span><button className="project-retry" onClick={() => void load(directory, true)}>重试</button></div>}
      {listing && listing.items.length === 0 && <p className="workspace-tree-message" style={{ paddingLeft: 12 + depth * 13 }}>{search ? '没有匹配的文件' : '文件夹为空'}</p>}
      {listing?.items.filter(entry => entry.isDir || !search || entry.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(entry => <div key={entry.path} className="workspace-tree-node">
        <div className="project-explorer-row workspace-tree-row" data-file-path={entry.path}
          role="treeitem" tabIndex={0} aria-selected={selectedPath ? selectedPath === entry.path : selected === entry.path} aria-expanded={entry.isDir ? expanded.has(entry.path) : undefined}
          title={entry.path} data-active={selectedPath ? selectedPath === entry.path : selected === entry.path}
          style={{ paddingLeft: 6 + depth * 13 }}
          onClick={() => openEntry(entry)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openEntry(entry) } }}
          onContextMenu={event => { event.preventDefault(); setSelected(entry.path); setMenu({ entry, x: event.clientX, y: event.clientY }) }}>
          <i className="workspace-tree-chevron" data-open={expanded.has(entry.path)}>{entry.isDir && <IconChevron />}</i>
          {iconFor(entry)}
          {renaming === entry.path ? <input ref={inputRef} className="project-tree-input" value={draft}
            maxLength={180} onClick={event => event.stopPropagation()} onChange={event => setDraft(event.target.value)}
            onBlur={() => commitRename(entry)} onKeyDown={event => {
              event.stopPropagation()
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
              if (event.key === 'Escape') { event.preventDefault(); setRenaming(null) }
            }} /> : <span className="project-explorer-name">{entry.name}</span>}
          <button type="button" className="project-tree-more" title="更多操作" aria-label={entry.name + ' 的更多操作'}
            onClick={event => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); setMenu({ entry, x: rect.right - 4, y: rect.bottom + 2 }) }}>⋯</button>
        </div>
        {entry.isDir && expanded.has(entry.path) && renderBranch(entry.path, depth + 1)}
      </div>)}
      {listing?.nextOffset != null && !issue && <div className="workspace-tree-message" style={{ paddingLeft: 12 + depth * 13 }}>
        <button type="button" className="project-retry workspace-tree-load-more" disabled={pending.has(directory)}
          onClick={() => void load(directory, false, listing)}>
          {pending.has(directory) ? '正在读取…' : `显示更多（${listing.items.length}/${listing.total ?? listing.items.length}）`}
        </button>
      </div>}
    </>
  }

  return (
    <div className="project-explorer workspace-real-file-tree" data-compact={compact}>
      <div className="project-explorer-pathline">
        <nav className="project-explorer-path" aria-label="工作目录">
          <span className="workspace-tree-root" title={rootLabel}><IconFolder />{rootPath ? baseName(rootLabel) : projectName || '默认工作目录'}</span>
        </nav>
        {compact && <button type="button" className="workspace-tree-search-button" aria-label="筛选文件" title="筛选已展开目录中的文件" aria-expanded={searchOpen} onClick={() => { setSearchOpen(v => !v); setSearch('') }}><IconSearch /></button>}
        {!compact && toolbarActions}
        {!compact && <button type="button" className="icon-btn project-explorer-refresh" title="加密传输" aria-label="加密传输" onClick={()=>setTransfer({mode:'import'})}><IconClipboard /></button>}
        {clipboard && (
          <button
            className="icon-btn project-explorer-refresh"
            title={`粘贴${clipboard.mode === 'cut' ? '（移动）' : ''}「${clipboard.name}」到当前文件夹`}
            disabled={busy}
            onClick={() => paste(path)}
          >
            <IconClipboard />
          </button>
        )}
        {!compact && selected && (
          <button
            className="icon-btn project-explorer-refresh"
            title="删除所选"
            disabled={busy}
            onClick={() => {
              const entry = Object.values(directories).flatMap(listing => listing.items).find(item => item.path === selected)
              if (entry) remove(entry)
            }}
          >
            <IconTrash />
          </button>
        )}
        {!compact && <button className="icon-btn project-explorer-refresh" title="刷新" onClick={refresh}><IconRefresh /></button>}
        {compact && <details className="workspace-tree-more-menu"><summary title="目录操作" aria-label="目录操作">⋯</summary><div><button type="button" onClick={event => { refresh(); event.currentTarget.closest('details')?.removeAttribute('open') }}><IconRefresh />刷新目录</button><button type="button" onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');setTransfer({mode:'import'})}}><IconClipboard />加密传输</button>{toolbarActions && <div className="workspace-tree-menu-extra">{toolbarActions}</div>}</div></details>}
      </div>

      {compact && searchOpen && <div className="workspace-tree-search-input"><IconSearch /><input autoFocus value={search} onChange={event => setSearch(event.target.value)} placeholder="筛选已展开目录…" aria-label="筛选已展开目录" /></div>}
      {actionError && (
        <p className="project-explorer-error">
          {actionError}
          <button onClick={() => setActionError('')}>知道了</button>
        </p>
      )}

      <div className="project-explorer-list workspace-real-tree-list" role="tree" aria-label="项目工作目录" onScroll={() => setMenu(null)}>
        {renderBranch('')}
      </div>

      {transfer && <WorkspaceTransferDialog projectId={projectId} projectName={projectName||baseName(rootLabel)} initialMode={transfer.mode} initialPath={transfer.path} files={Object.values(directories).flatMap(listing=>listing.items.filter(entry=>!entry.isDir).map(entry=>entry.path))} onClose={()=>setTransfer(null)} onImported={refresh}/>}
      {menu && (
        <div
          className="project-tree-menu"
          style={{
            left: Math.min(menu.x, Math.max(8, window.innerWidth - 184)),
            top: Math.min(menu.y, Math.max(8, window.innerHeight - 380)),
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {!menu.entry.isDir && (
            <button
              type="button"
              onClick={() => {
                onOpenFile(menu.entry)
                setMenu(null)
              }}
            >
              <IconBook />
              打开预览
            </button>
          )}
          {!menu.entry.isDir && <button type="button" onClick={()=>{setTransfer({mode:'export',path:menu.entry.path});setMenu(null)}}><IconClipboard />生成加密传输文件</button>}
          <button type="button" onClick={() => startRename(menu.entry)}>
            <IconEdit />
            重命名
          </button>
          <div className="project-tree-menu-sep" />
          <button
            type="button"
            onClick={() => {
              void copyText(menu.entry.name)
              setMenu(null)
            }}
          >
            <IconCopy />
            复制文件名称
          </button>
          <button
            type="button"
            onClick={() => {
              void copyText(menu.entry.absolute || menu.entry.path)
              setMenu(null)
            }}
          >
            <IconCopy />
            复制文件路径
          </button>
          <div className="project-tree-menu-sep" />
          <button type="button" onClick={() => cut(menu.entry)}>
            <IconScissors />
            剪切
          </button>
          <button type="button" onClick={() => copy(menu.entry)}>
            <IconCopy />
            复制
          </button>
          {clipboard && menu.entry.isDir && (
            <button type="button" onClick={() => paste(menu.entry.path)}>
              <IconClipboard />
              粘贴到此处
            </button>
          )}
          <div className="project-tree-menu-sep" />
          <button
            type="button"
            className="is-danger"
            onClick={() => remove(menu.entry)}
          >
            <IconTrash />
            删除
          </button>
        </div>
      )}
    </div>
  )
}
