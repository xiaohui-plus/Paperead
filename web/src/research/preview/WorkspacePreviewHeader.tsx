import { useEffect, useRef, useState } from 'react'
import { IconChevronDown, IconCopy, IconDownload, IconExternalLink, IconSidebar } from '../../components/icons'
import { FileTypeIcon } from '../../components/fileTypeIcons'
import { researchApi, type LocalOpenOptions, type LocalOpenTarget } from '../../lib/researchApi'

interface Props {
  name: string
  path: string
  url: string
  mime?: string
  projectId: string
  target: LocalOpenTarget
  treeOpen: boolean
  onToggleTree: () => void
}


/** Native Shell PNGs only. No app-provided URL or remote image request. */
function LocalAppIcon({ iconDataUrl }: { iconDataUrl?: string }) {
  const [failed, setFailed] = useState<string | undefined>()
  const available = !!iconDataUrl && iconDataUrl !== failed && iconDataUrl.length < 24_000 &&
    /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(iconDataUrl)
  return <span className="workspace-open-app-icon" aria-hidden="true">
    {available ? <img src={iconDataUrl} alt="" draggable={false}
      onError={() => setFailed(iconDataUrl)} /> : <IconExternalLink />}
  </span>
}

export function WorkspacePreviewHeader({ name, path, url, mime, projectId, target, treeOpen, onToggleTree }: Props) {
  const [menu, setMenu] = useState(false)
  const [copied, setCopied] = useState(false)
  const [options, setOptions] = useState<LocalOpenOptions | null>(null)
  const [loading, setLoading] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const targetKey = `${projectId}:${target.kind}:${target.value}`
  const currentTarget = useRef(targetKey)
  currentTarget.current = targetKey
  useEffect(() => {
    generation.current++
    setMenu(false)
    setCopied(false)
    setOptions(null)
    setLoading(false)
    setOpening(null)
    setError('')
  }, [targetKey])
  useEffect(() => {
    if (!menu) return
    const close = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setMenu(false) }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key) }
  }, [menu])

  const loadApps = async () => {
    const key = targetKey
    const request = ++generation.current
    setLoading(true)
    setOptions(null)
    setError('')
    try {
      const result = await researchApi.listOpenWith(projectId, target)
      if (currentTarget.current !== key || generation.current !== request) return null
      setOptions(result)
      return result
    } catch (cause) {
      if (currentTarget.current === key && generation.current === request) {
        setError(cause instanceof Error ? cause.message : '无法识别本机应用')
        setMenu(true)
      }
      return null
    } finally {
      if (currentTarget.current === key && generation.current === request) setLoading(false)
    }
  }

  const launch = async (appId: string) => {
    const key = targetKey
    setOpening(appId)
    setError('')
    try {
      const result = await researchApi.openWith(projectId, target, appId)
      if (currentTarget.current !== key) return
      if (result.ok || result.cancelled) setMenu(false)
    } catch (cause) {
      if (currentTarget.current === key) {
        setError(cause instanceof Error ? cause.message : '无法在所选软件中打开文件')
        setMenu(true)
      }
    } finally {
      if (currentTarget.current === key) setOpening(null)
    }
  }

  const toggleMenu = () => {
    if (menu) { setMenu(false); return }
    setMenu(true)
    if (!loading && !opening) void loadApps()
  }

  const openDefault = async () => {
    if (loading || opening) return
    const result = options ?? await loadApps()
    if (currentTarget.current !== targetKey) return
    if (result?.defaultAvailable) await launch('default')
    else setMenu(true)
  }

  return <header className="workspace-document-head">
    <div className="workspace-document-heading" title={path || name}>
      <FileTypeIcon name={name} mime={mime} /><strong>{name}</strong>
    </div>
    <div className="workspace-document-actions">
      <div className="workspace-open-split" ref={ref}>
        <button type="button" className="workspace-open-primary" disabled={loading || !!opening}
          title="使用本机默认应用打开" onClick={() => void openDefault()}><IconExternalLink /><span>{opening ? '打开中' : '打开'}</span></button>
        <button type="button" aria-label="更多打开方式" aria-expanded={menu} onClick={toggleMenu}><IconChevronDown /></button>
        {menu && <div className="workspace-open-menu">
          <div className="workspace-open-caption">使用本机应用打开</div>
          {loading && <div className="workspace-open-note">正在识别本机应用…</div>}
          {error && <div role="alert" className="workspace-open-error">{error}</div>}
          {options?.defaultAvailable && <button type="button" disabled={!!opening} onClick={() => void launch('default')}
            title={options.defaultApp ? `系统默认应用：${options.defaultApp.name}` : '系统默认应用'}>
            <LocalAppIcon iconDataUrl={options.defaultApp?.iconDataUrl} />
            <span className="workspace-open-app-name">{options.defaultApp ? `系统默认 · ${options.defaultApp.name}` : '系统默认应用'}</span>
          </button>}
          {options && <div className="workspace-open-apps">
            {options.apps.map(app => <button key={app.id} type="button" disabled={!!opening} onClick={() => void launch(app.id)} title={app.name}>
              <LocalAppIcon iconDataUrl={app.iconDataUrl} /><span className="workspace-open-app-name">{app.name}</span>
              {opening === app.id && <small>打开中</small>}
            </button>)}
          </div>}
          {options?.pickerAvailable && <button type="button" disabled={!!opening} onClick={() => void launch('picker')}><IconExternalLink /><span>选择其他应用…</span></button>}
          {options && !options.defaultAvailable && !options.apps.length && <div className="workspace-open-note">没有适合此格式的本机应用</div>}
          <div className="workspace-open-divider" />
          <a href={url} download={name} onClick={() => setMenu(false)}><IconDownload />下载原文件</a>
          <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(path || name); setCopied(true) } catch { setCopied(false) } }}><IconCopy />{copied ? '路径已复制' : '复制文件路径'}</button>
        </div>}
      </div>
      <button type="button" className="workspace-preview-tree-toggle" aria-expanded={treeOpen} onClick={onToggleTree}
        title={treeOpen ? '收起文件树' : '展开文件树'} aria-label={treeOpen ? '收起文件树' : '展开文件树'}><IconSidebar /></button>
    </div>
  </header>
}
