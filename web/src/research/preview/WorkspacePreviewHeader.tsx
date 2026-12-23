import { useEffect, useRef, useState } from 'react'
import { IconChevronDown, IconCopy, IconDownload, IconExternalLink, IconSidebar } from '../../components/icons'
import { FileTypeIcon } from '../../components/fileTypeIcons'

interface Props {
  name: string
  path: string
  url: string
  mime?: string
  treeOpen: boolean
  onToggleTree: () => void
}

export function WorkspacePreviewHeader({ name, path, url, mime, treeOpen, onToggleTree }: Props) {
  const [menu, setMenu] = useState(false)
  const [copied, setCopied] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setMenu(false)
    setCopied(false)
  }, [url])
  useEffect(() => {
    if (!menu) return
    const close = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setMenu(false) }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key) }
  }, [menu])
  // HTML/SVG and arbitrary source are downloaded rather than executed inside
  // the local app origin. Safe PDF/raster/text formats can open in a new tab.
  const canOpen = /[.](pdf|png|jpe?g|gif|webp|txt|json|csv|log)$/i.test(name) &&
    !(mime || '').toLowerCase().includes('html')
  return <header className="workspace-document-head">
    <div className="workspace-document-heading" title={path || name}>
      <FileTypeIcon name={name} mime={mime} /><strong>{name}</strong>
    </div>
    <div className="workspace-document-actions">
      <div className="workspace-open-split" ref={ref}>
        <a href={url} target={canOpen ? '_blank' : undefined} rel={canOpen ? 'noopener noreferrer' : undefined}
          download={canOpen ? undefined : name} title={canOpen ? '在新标签页打开原文件' : '下载并打开原文件'}><IconExternalLink /><span>打开</span></a>
        <button type="button" aria-label="更多打开方式" aria-expanded={menu} onClick={() => setMenu(v => !v)}><IconChevronDown /></button>
        {menu && <div className="workspace-open-menu">
          <a href={url} download={name} onClick={() => setMenu(false)}><IconDownload />下载原文件</a>
          <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(path || name); setCopied(true) } catch { setCopied(false) } }}><IconCopy />{copied ? '路径已复制' : '复制文件路径'}</button>
        </div>}
      </div>
      <button type="button" className="workspace-preview-tree-toggle" aria-expanded={treeOpen} onClick={onToggleTree}
        title={treeOpen ? '收起文件树' : '展开文件树'} aria-label={treeOpen ? '收起文件树' : '展开文件树'}><IconSidebar /></button>
    </div>
  </header>
}
