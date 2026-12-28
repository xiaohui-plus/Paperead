import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Folder, PaperRow } from '../lib/library'
import { isMobileShell } from '../lib/mobile'
import { readLocalMarkdown } from '../lib/offlineStore'
import { DocumentCover } from './DocumentCover'
import { MergeFolderPreview } from './MobileLibraryGrid'
import './document-cover.css'
import { isLocalLibraryDocument, isLocalMarkdown } from '../lib/localPdfState'
import { IconBack, IconChevron, IconFolder, IconMore } from './icons'
import pdfTypeIcon from '../assets/file-icons/pdf.svg'
import markdownTypeIcon from '../assets/file-icons/markdown.svg'

interface Props {
  paper: PaperRow
  view: 'grid' | 'list'
  onOpen: (id: string) => void
  onDelete: (paper: PaperRow) => void
  onReparse: (paper: PaperRow) => void
  /** 把论文 PDF 下载到本机 */
  onDownloadPdf?: (paper: PaperRow) => void
  downloading?: boolean
  draggable?: boolean
  dragging?: boolean
  /** 拖动排序时，这张卡片要显示「插到它前面 / 后面」的落点线 */
  insertPosition?: 'before' | 'after' | null
  mergeWith?: PaperRow | null
  landing?: 'preview' | 'pending' | 'done'
  onDragStart?: (paper: PaperRow) => void
  onDragEnd?: () => void
  /** 可选的目标文件夹；传入后菜单里出现「移动到文件夹」 */
  folders?: Folder[]
  onMoveToFolder?: (paper: PaperRow, folderId: string | null) => void
}

const STATUS_LABEL: Record<string, string> = {
  uploaded: '待解析',
  parsing: '解析中',
  ready: '已就绪',
  failed: '解析失败',
}

function sizeLabel(bytes: number): string {
  if (!bytes) return ''
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

/**
 * 拖拽时跟随鼠标的小卡片。用 DOM 手工搭而不是 innerHTML，避免标题里的特殊字符被当成标签。
 * 元素必须短暂挂在文档里，浏览器才能把它截成 drag image；调用方在下一帧移除。
 */
function buildDragGhost(paper: PaperRow): HTMLElement {
  const ghost = document.createElement('div')
  ghost.className = 'paper-drag-ghost'

  const cover = document.createElement('div')
  cover.className = 'paper-drag-ghost-cover'
  // 缩略图可能尚未解码，先垫一层「PDF」字样，图片加载完成后自然盖住
  const fallback = document.createElement('span')
  fallback.textContent = isLocalMarkdown(paper.id) ? 'MD' : 'PDF'
  cover.appendChild(fallback)
  if (paper.thumb_url) {
    const img = document.createElement('img')
    img.src = paper.thumb_url
    img.alt = ''
    cover.appendChild(img)
  }

  const body = document.createElement('div')
  body.className = 'paper-drag-ghost-body'
  const title = document.createElement('b')
  title.textContent = paper.title || paper.filename || '未命名'
  const meta = document.createElement('span')
  meta.textContent =
    [paper.authors, paper.pages ? `${paper.pages} 页` : '']
      .filter(Boolean)
      .join(' · ') || '文献'
  body.append(title, meta)

  const handle = document.createElement('i')
  handle.className = 'paper-drag-ghost-handle'
  handle.setAttribute('aria-hidden', 'true')

  ghost.append(cover, body, handle)
  document.body.appendChild(ghost)
  return ghost
}

export function PaperCard({
  paper,
  view,
  onOpen,
  onDelete,
  onReparse,
  onDownloadPdf,
  downloading = false,
  draggable = false,
  dragging = false,
  insertPosition = null,
  mergeWith = null,
  landing,
  onDragStart,
  onDragEnd,
  folders = [],
  onMoveToFolder,
}: Props) {
  const [menuView, setMenuView] = useState<'root' | 'move' | null>(null)
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const anchorRef = useRef<{ top: number; right: number; bottom: number } | null>(null)
  const busy = paper.status === 'parsing'
  // PDF 已存在时阅读不依赖后台解析，不让解析状态盖住可读文献。
  const hasPdf = Boolean(paper.file_url)
  const hasTranslation = paper.translated > 0
  const failed = paper.status === 'failed'
  const readPct = Math.min(100, Math.max(0, paper.read_pct ?? 0))
  const finished = readPct >= 95
  const compactGrid = isMobileShell() && view === 'grid'
  const compactList = isMobileShell() && view === 'list'
  const listMeta=[isLocalMarkdown(paper.id)?'Markdown':paper.pages?`${paper.pages} 页`:'PDF',paper.size?sizeLabel(paper.size):'',paper.offline&&!isLocalLibraryDocument(paper.id)?'已下载':!hasPdf&&!isLocalLibraryDocument(paper.id)?'待获取':'',failed?'解析失败':busy?'解析中':'',readPct>0?(finished?'已读':`读至 ${Math.round(readPct)}%`):''].filter(Boolean).join(' · ')

  const positionFor = (view: 'root' | 'move') => {
    const anchor = anchorRef.current
    if (!anchor) return null
    const zoom =
      Number.parseFloat(getComputedStyle(document.documentElement).zoom || '1') || 1
    const width = (view === 'move' ? 190 : 158) * zoom
    const rows =
      view === 'move'
        ? Math.max(1, folders.length + (paper.folder_id ? 1 : 0))
        : 4
    const height =
      view === 'move' ? Math.min(340, 54 + rows * 34) * zoom : 164 * zoom
    let left = anchor.right - width
    left = Math.max(8 * zoom, Math.min(left, window.innerWidth - width - 8 * zoom))
    let top = anchor.bottom + 4 * zoom
    if (top + height > window.innerHeight - 8 * zoom) {
      top = anchor.top - height - 4 * zoom
    }
    top = Math.max(8 * zoom, top)
    return { x: left / zoom, y: top / zoom }
  }

  const closeMenu = () => {
    setMenuView(null)
    setMenuPos(null)
  }

  const toggleMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (menuView) {
      closeMenu()
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    anchorRef.current = { top: rect.top, right: rect.right, bottom: rect.bottom }
    setMenuView('root')
    setMenuPos(positionFor('root'))
  }

  const switchMenuView = (view: 'root' | 'move') => {
    setMenuView(view)
    setMenuPos(positionFor(view))
  }

  useEffect(() => {
    if (!menuView) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || moreRef.current?.contains(target)) {
        return
      }
      closeMenu()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    const onViewportChange = () => closeMenu()
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [menuView])

  return (
    <article
      className={`paper-card ${view === 'list' ? 'is-list' : ''}`}
      data-paper-id={paper.id}
      data-insert={insertPosition ?? undefined}
      data-merge-ready={mergeWith ? true : undefined}
      data-folder-landing={landing}
      onClick={() => onOpen(paper.id)}
      tabIndex={0}
      aria-label={paper.title || paper.filename || '打开文献'}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen(paper.id)
        }
      }}
      title={paper.title}
      draggable={draggable}
      data-dragging={dragging}
      onDragStart={(event) => {
        if (!draggable) return
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', paper.id)
        // 换成紧凑的跟随卡片，让用户在拖动时仍能看清是哪篇文献
        const ghost = buildDragGhost(paper)
        try {
          event.dataTransfer.setDragImage(ghost, 26, 24)
        } catch {
          // 个别环境不支持自定义 drag image，退回浏览器默认截图
        }
        window.setTimeout(() => ghost.remove(), 0)
        onDragStart?.(paper)
      }}
      onDragEnd={() => onDragEnd?.()}
    >
      <div className="paper-cover">
        {view==='list'?<img className="mobile-paper-type-icon paper-file-type-icon" src={isLocalMarkdown(paper.id)?markdownTypeIcon:pdfTypeIcon} alt=""/>:<DocumentCover paper={paper} large={view==='grid'}/>}
        {paper.status !== 'ready' && (failed || !hasPdf) && (
          <span className="paper-status" data-status={paper.status}>
            {STATUS_LABEL[paper.status] ?? paper.status}
          </span>
        )}
        {paper.offline && !isLocalLibraryDocument(paper.id) && (
          <span className="paper-local-badge">
            {paper.local_source === 'storyreader' ? '导入' : '已下载'}
          </span>
        )}
      </div>

      <div className="paper-body">
        <h3>{paper.title || paper.filename}</h3>
        {compactGrid ? <div className="paper-meta compact-paper-meta">
          <span>{isLocalMarkdown(paper.id) ? 'MD' : paper.pages ? `${paper.pages} 页` : 'PDF'}</span>
          {readPct>0&&<span className="paper-read-label">{finished?'已读':Math.round(readPct)+'%'}</span>}
        </div> : compactList ? <div className="paper-meta mobile-paper-list-meta">{listMeta}</div> : <>
        <p className="paper-authors">{isLocalMarkdown(paper.id)?(paper.filename||'本机 Markdown'):paper.authors || '作者未知'}</p>
        <div className="paper-meta">
          {isLocalMarkdown(paper.id) ? 'Markdown 文档' : paper.pages ? `${paper.pages} 页` : '—'}
          {paper.size ? ` · ${sizeLabel(paper.size)}` : ''}
          {hasTranslation ? ` · ${paper.translated} 段已译` : ''}
          {readPct > 0 && (
            <span className="paper-read-label">
              {' · '}
              {finished ? '已读完' : `读至 ${Math.round(readPct)}%`}
            </span>
          )}
          {paper.annotation_count ? ` · ${paper.annotation_count} 条标注` : ''}
        </div>
        </>}
      </div>

      {readPct > 0 && (
        <div className="paper-read" aria-hidden>
          <i style={{ width: `${readPct}%` }} />
        </div>
      )}

      <div className="paper-actions" onClick={(e) => e.stopPropagation()}>
        <button
          ref={moreRef}
          type="button"
          className="paper-icon-btn paper-more-btn"
          onClick={toggleMenu}
          title="更多操作"
          aria-label="更多操作"
          aria-haspopup="menu"
          aria-expanded={Boolean(menuView)}
        >
          <IconMore />
        </button>
      </div>

      {menuView &&
        menuPos &&
        createPortal(
          <div
            className="paper-menu"
            ref={menuRef}
            role="menu"
            style={{ left: menuPos.x, top: menuPos.y }}
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {menuView === 'root' ? (
              <>
                {!paper.offline && !busy && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      closeMenu()
                      onReparse(paper)
                    }}
                  >
                    {failed ? '重新解析（上次失败）' : '重新解析'}
                  </button>
                )}
                {isLocalMarkdown(paper.id)&&<button role="menuitem" onClick={()=>{closeMenu();void readLocalMarkdown(paper.id).then(doc=>{
              if(!doc){window.alert('本机文件不存在');return}
              const url=URL.createObjectURL(doc.original),a=document.createElement('a');a.href=url;a.download=doc.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500)
            }).catch(()=>window.alert('Markdown 下载失败'))}}>下载原始 Markdown</button>}
                {!paper.offline && onDownloadPdf && (
                  <button
                    role="menuitem"
                    disabled={downloading}
                    onClick={() => {
                      if (downloading) return
                      closeMenu()
                      onDownloadPdf(paper)
                    }}
                  >
                    {downloading ? '正在下载 PDF…' : isMobileShell() ? '保存离线副本' : '下载 PDF 到本地'}
                  </button>
                )}
                {onMoveToFolder && (
                  <button
                    role="menuitem"
                    className="paper-menu-next"
                    onClick={() => switchMenuView('move')}
                  >
                    <span>移动到文件夹</span>
                    <IconChevron />
                  </button>
                )}
                <button
                  role="menuitem"
                  className="is-danger"
                  onClick={() => {
                    closeMenu()
                    onDelete(paper)
                  }}
                >
                  删除论文
                </button>
              </>
            ) : (
              <>
                <div className="paper-menu-head">
                  <button role="menuitem" onClick={() => switchMenuView('root')}>
                    <IconBack />
                    <span>移动到文件夹</span>
                  </button>
                </div>
                <div className="paper-menu-list">
                  {(isMobileShell()||isLocalMarkdown(paper.id)) && paper.folder_id && <button role="menuitem" className="paper-menu-folder" onClick={()=>{closeMenu();onMoveToFolder?.(paper,null)}}><IconFolder /><span>未归档</span></button>}
                  {folders.length === 0 && (
                    <p className="paper-menu-empty">还没有文件夹，先新建一个</p>
                  )}
                  {folders.map((folder) => {
                    const current = paper.folder_id === folder.id
                    return (
                      <button
                        key={folder.id}
                        role="menuitem"
                        className={`paper-menu-folder${current ? ' is-current' : ''}`}
                        onClick={() => {
                          closeMenu()
                          if (!current) onMoveToFolder?.(paper, folder.id)
                        }}
                      >
                        <IconFolder />
                        <span>{folder.name}</span>
                        {current ? (
                          <i className="paper-menu-check">当前</i>
                        ) : folder.paper_count > 0 ? (
                          <em>{folder.paper_count}</em>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </div>,
          document.body,
        )}

      {paper.status === 'failed' && paper.error && (
        <div className="paper-error" title={paper.error}>
          {paper.error}
        </div>
      )}
      {busy && !hasPdf && <div className="paper-progress" />}
      {landing && <span className="folder-card-status" role="status">{landing==='done'?'✓ 已移入':landing==='pending'?'正在移入…':'松手移入'}</span>}
      {mergeWith && <MergeFolderPreview papers={[paper,mergeWith]}/>}
    </article>
  )
}