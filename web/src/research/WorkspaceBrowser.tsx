import { useEffect, useId, useState, type FormEvent } from 'react'
import { IconBack, IconExternalLink, IconFileText, IconGlobe, IconRefresh } from '../components/icons'
import type { ProjectFile } from '../lib/researchApi'
import type { ResearchSource } from './workspaceSnapshot'
import './workspace-browser.css'

/** This is a browser UI, not a server-side proxy. Explicitly accept only web
 * addresses and reject credentials or local app/private-network endpoints. */
export function workspaceBrowserUrl(input: string): string | null {
  const value = input.trim()
  if (!value || /\s/.test(value)) return null
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.username || url.password) return null
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    if (url.origin === window.location.origin || !host.includes('.') || host.startsWith('[') ||
        host === 'localhost' || /\.(localhost|local|internal|lan|home)$/.test(host)) return null
    // URL normalizes unusual IPv4 spellings before this check.
    const ip = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
    if (ip) {
      const a = Number(ip[1]), b = Number(ip[2])
      if (a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)) return null
    }
    return url.href
  } catch { return null }
}

type Location = string | null
interface Navigation {
  entries: Location[]
  index: number
  generation: number
}
interface Props {
  sources: ResearchSource[]
  papers: ProjectFile[]
  onOpenFile: (file: ProjectFile) => void
}

const SHORTCUTS = [
  { label: 'arXiv', url: 'https://arxiv.org/' },
  { label: 'PubMed', url: 'https://pubmed.ncbi.nlm.nih.gov/' },
  { label: 'Crossref', url: 'https://www.crossref.org/' },
  { label: 'DOAJ', url: 'https://doaj.org/' },
]

export function WorkspaceBrowser({ sources, papers, onOpenFile }: Props) {
  const addressId = useId()
  const [navigation, setNavigation] = useState<Navigation>({ entries: [null], index: 0, generation: 0 })
  const current = navigation.entries[navigation.index]
  const [address, setAddress] = useState('')
  const [addressError, setAddressError] = useState('')
  const [loading, setLoading] = useState(false)
  const [slow, setSlow] = useState(false)
  const [frameError, setFrameError] = useState(false)

  const prepare = (next: Location) => {
    setAddress(next || '')
    setAddressError('')
    setLoading(Boolean(next))
    setSlow(false)
    setFrameError(false)
  }
  const go = (input: string) => {
    const url = workspaceBrowserUrl(input)
    if (!url) {
      setAddressError('请输入公开的 HTTP / HTTPS 网址，不能打开本机地址或含凭据的链接。')
      return
    }
    prepare(url)
    setNavigation(prev => {
      if (prev.entries[prev.index] === url) return { ...prev, generation: prev.generation + 1 }
      const entries = [...prev.entries.slice(0, prev.index + 1), url]
      // Keep an in-memory bounded history, never save browsing URLs to disk.
      const trimmed = entries.slice(-80)
      return { entries: trimmed, index: trimmed.length - 1, generation: prev.generation + 1 }
    })
  }
  const submit = (event: FormEvent) => { event.preventDefault(); go(address) }
  const step = (delta: -1 | 1) => {
    const index = navigation.index + delta
    if (index < 0 || index >= navigation.entries.length) return
    prepare(navigation.entries[index])
    setNavigation(prev => ({ ...prev, index, generation: prev.generation + 1 }))
  }
  const home = () => {
    if (current === null) { prepare(null); return }
    prepare(null)
    setNavigation(prev => {
      const entries = [...prev.entries.slice(0, prev.index + 1), null].slice(-80)
      return { entries, index: entries.length - 1, generation: prev.generation + 1 }
    })
  }
  const refresh = () => {
    if (!current) return
    prepare(current)
    setNavigation(prev => ({ ...prev, generation: prev.generation + 1 }))
  }
  useEffect(() => {
    if (!loading) return
    const timer = window.setTimeout(() => { setLoading(false); setSlow(true) }, 9000)
    return () => window.clearTimeout(timer)
  }, [loading, navigation.generation])

  const host = current ? new URL(current).hostname : ''
  return <div className="workspace-browser" data-browser-page={current ? 'web' : 'home'}>
    <div className="workspace-browser-toolbar">
      <div className="workspace-browser-nav" role="group" aria-label="浏览器导航">
        <button type="button" title="后退（工作区地址历史）" aria-label="后退" disabled={navigation.index === 0} onClick={() => step(-1)}><IconBack /></button>
        <button type="button" title="前进（工作区地址历史）" aria-label="前进" disabled={navigation.index === navigation.entries.length - 1} onClick={() => step(1)} className="workspace-browser-forward"><IconBack /></button>
        <button type="button" title="刷新网页" aria-label="刷新网页" disabled={!current} onClick={refresh}><IconRefresh /></button>
        <button type="button" title="浏览器主页" aria-label="浏览器主页" onClick={home}><IconGlobe /></button>
      </div>
      <form className="workspace-browser-address" onSubmit={submit}>
        <label htmlFor={addressId} className="workspace-browser-address-icon"><IconGlobe /><span className="workspace-browser-sr">网址</span></label>
        <input id={addressId} type="text" inputMode="url" autoComplete="off" spellCheck={false}
          placeholder="输入网址，例如 arxiv.org" value={address} aria-label="浏览器网址" aria-invalid={Boolean(addressError)}
          onChange={event => { setAddress(event.target.value); setAddressError('') }} />
        <button type="submit" disabled={!address.trim()} title="打开网址" aria-label="打开网址">打开</button>
      </form>
      <a href={current || undefined} target="_blank" rel="noopener noreferrer"
        aria-disabled={!current} tabIndex={current ? 0 : -1}
        className="workspace-browser-external" title="在系统浏览器中打开当前网址" aria-label="在系统浏览器中打开当前网址"><IconExternalLink /></a>
    </div>
    {addressError && <p className="workspace-browser-message is-error" role="alert">{addressError}</p>}
    {!current ? <div className="workspace-browser-home">
      <div className="workspace-browser-intro">
        <span className="workspace-browser-logo"><IconGlobe /></span>
        <h2>研究浏览器</h2>
        <p>在当前工作区浏览网页与研究资料，无需退出对话。</p>
      </div>
      <div className="workspace-browser-shortcuts" aria-label="常用研究网站">
        {SHORTCUTS.map(item => <button type="button" key={item.url} onClick={() => go(item.url)} title={item.url}><IconGlobe /><span>{item.label}</span></button>)}
      </div>
      {sources.length > 0 && <section className="workspace-browser-bookmarks">
        <header><h3>当前研究来源</h3><small>{sources.length}</small></header>
        {sources.map(source => <button key={source.url} type="button" onClick={() => go(source.url)} title={source.url}>
          <IconGlobe /><span><strong>{source.title}</strong><small>{source.url}</small></span><span className="workspace-browser-bookmark-arrow">›</span>
        </button>)}
      </section>}
      {papers.length > 0 && <section className="workspace-browser-bookmarks">
        <header><h3>项目文献</h3><small>{papers.length}</small></header>
        {papers.map(file => <button key={file.id} type="button" onClick={() => onOpenFile(file)}>
          <IconFileText /><span><strong>{file.name}</strong><small>在项目预览中打开</small></span><span className="workspace-browser-bookmark-arrow">›</span>
        </button>)}
      </section>}
      <p className="workspace-browser-home-hint">部分网站禁止嵌入页面。若网页不能在此显示，可点击右上角在系统浏览器打开。</p>
    </div> : <>
      <div className="workspace-browser-page">
        <iframe key={navigation.generation} src={current}
          title={'研究浏览器：' + host}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-forms"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; usb 'none'; serial 'none'; bluetooth 'none'"
          onLoad={() => { setLoading(false); setSlow(false) }}
          onError={() => { setLoading(false); setFrameError(true) }} />
        {loading && <div className="workspace-browser-loading" role="status"><span />正在加载网页…</div>}
        {(frameError || slow) && <div className="workspace-browser-frame-hint" role="status">
          <strong>{frameError ? '网页无法加载' : '网页加载时间较长'}</strong>
          <span>网站可能限制嵌入；可以刷新，或在系统浏览器中打开。</span>
          <a href={current} target="_blank" rel="noopener noreferrer">在系统浏览器打开 <IconExternalLink /></a>
        </div>}
      </div>
      <footer className="workspace-browser-status">
        <span title="地址栏与后退、前进记录工作区打开过的网址；跨域网页内部跳转无法读取。">{host} · 隔离浏览</span>
        <a href={current} target="_blank" rel="noopener noreferrer" title="若站点禁止嵌入，使用系统浏览器。">显示异常？外部打开 <IconExternalLink /></a>
      </footer>
    </>}
  </div>
}
