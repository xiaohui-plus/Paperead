import { useCallback, useEffect, useRef, useState } from 'react'
import { IconBot, IconChevron } from '../components/icons'
import { researchApi, type SessionSubagent } from '../lib/researchApi'
import type { SubagentAddressView } from './SubagentSessionView'

interface Props {
  parentSessionId: string
  open: boolean
  onClose: () => void
  embedded?: boolean
  /** 选中某个子代理：在主区域打开它的完整会话视图。 */
  onOpenSubagent?: (address: SubagentAddressView) => void
}

const POLL_MS = 3_000

interface CatalogState {
  items: SessionSubagent[]
  state: 'loading' | 'ready' | 'error'
  error?: string
}

function isRunning(item: SessionSubagent): boolean {
  return item.status === 'running' || item.activity === 'active'
}

function itemLabel(item: SessionSubagent): string {
  return item.label || (item.mode === 'continuable' ? '可继续子代理' : '一次性子代理') || item.id.slice(0, 8)
}

/**
 * 子代理导航树：以「可展开的多层级树」呈现父会话派生的子代理（对齐 DSH catalog）。
 *
 * 这里只负责浏览与导航：点任意一行即调用 onOpenSubagent，把该子代理作为完整
 * 会话在主区域打开（不再在面板里内嵌一个只读小容器）。每层按需
 * listSubagents(id) 懒加载，展开分支可见子代理派生的孙代理。
 */
export function SubagentPanel({ parentSessionId, open, onClose, onOpenSubagent, embedded = false }: Props) {
  const [catalogs, setCatalogs] = useState<Record<string, CatalogState>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())

  const catalogsRef = useRef(catalogs)
  useEffect(() => {
    catalogsRef.current = catalogs
  }, [catalogs])

  const loadCatalog = useCallback(async (parentId: string, silent = false) => {
    if (!silent) {
      setCatalogs((prev) => ({
        ...prev,
        [parentId]: { items: prev[parentId]?.items ?? [], state: 'loading' },
      }))
    }
    try {
      const rows = await researchApi.listSubagents(parentId)
      setCatalogs((prev) => ({ ...prev, [parentId]: { items: rows, state: 'ready' } }))
    } catch {
      setCatalogs((prev) => ({
        ...prev,
        [parentId]:
          prev[parentId]?.state === 'ready'
            ? prev[parentId]
            : { items: prev[parentId]?.items ?? [], state: 'error', error: '无法读取子代理' },
      }))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setExpanded(new Set())
    setCatalogs({})
    void loadCatalog(parentSessionId)
    const timer = window.setInterval(() => {
      const ids = new Set<string>([parentSessionId, ...Object.keys(catalogsRef.current)])
      ids.forEach((id) => void loadCatalog(id, true))
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [open, parentSessionId, loadCatalog])

  const toggle = useCallback(
    (id: string) => {
      const willExpand = !expanded.has(id)
      setExpanded((prev) => {
        const next = new Set(prev)
        if (willExpand) next.add(id)
        else next.delete(id)
        return next
      })
      if (willExpand && !catalogsRef.current[id]) void loadCatalog(id)
    },
    [expanded, loadCatalog],
  )

  const openChild = (parentId: string, item: SessionSubagent) => {
    onOpenSubagent?.({
      parentSessionId: parentId,
      childSessionId: item.id,
      mode: item.mode,
      label: itemLabel(item),
    })
    if (!embedded) onClose()
  }

  const renderCatalog = (parentId: string, level: number) => {
    const catalog = catalogs[parentId]
    const items = catalog?.items ?? []
    if (!catalog || (catalog.state === 'loading' && items.length === 0)) {
      return <p className="subagent-empty">加载中…</p>
    }
    if (catalog.state === 'error' && items.length === 0) {
      return <p className="subagent-error">{catalog.error}</p>
    }
    if (items.length === 0) {
      return level === 1 ? <p className="subagent-empty">当前会话还没有派生出的子代理。</p> : null
    }
    return items.map((item) => {
      const isExpanded = expanded.has(item.id)
      const running = isRunning(item)
      return (
        <div className="subagent-node" key={item.id}>
          <div
            className="subagent-row"
            data-level={level}
            role="treeitem"
            aria-level={level}
            aria-expanded={item.hasChildren ? isExpanded : undefined}
            tabIndex={0}
            onClick={() => openChild(parentId, item)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openChild(parentId, item)
              }
            }}
          >
            {item.hasChildren ? (
              <button
                type="button"
                className="subagent-disclosure"
                data-open={isExpanded || undefined}
                aria-label={isExpanded ? '收起子代理' : '展开子代理'}
                onClick={(event) => {
                  event.stopPropagation()
                  toggle(item.id)
                }}
              >
                <IconChevron />
              </button>
            ) : (
              <span className="subagent-disclosure-space" />
            )}
            <span className="subagent-dot" data-running={running || undefined} />
            <span className="subagent-label">{itemLabel(item)}</span>
            <span className="subagent-meta">{running ? '运行中' : '已结束'}</span>
            <span className="subagent-open-hint" aria-hidden="true">›</span>
          </div>
          {isExpanded && item.hasChildren && (
            <div className="subagent-children" role="group" aria-busy={!catalogs[item.id] || undefined}>
              {renderCatalog(item.id, level + 1)}
            </div>
          )}
        </div>
      )
    })
  }

  if (!open) return null

  const rootCount = catalogs[parentSessionId]?.items.length ?? 0

  return (
    <aside className={`subagent-panel${embedded ? " subagent-panel--embedded" : ""}`} aria-label="子代理">
      <header className="subagent-head">
        <IconBot />
        <strong>子代理</strong>
        <span className="subagent-count">{rootCount}</span>
        {!embedded && <button type="button" className="subagent-close" onClick={onClose} aria-label="关闭子代理">×</button>}
      </header>
      <div className="subagent-body subagent-body--tree">
        <nav className="subagent-list" role="tree" aria-label="子代理目录">
          {renderCatalog(parentSessionId, 1)}
        </nav>
      </div>
    </aside>
  )
}