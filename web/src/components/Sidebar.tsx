import { useSyncExternalStore, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import {
  BrandMark,
  IconBook,
  IconChevron,
  IconCompass,
  IconEdit,
  IconSearch,
  IconSettings,
  IconUpdate,
} from './icons'
import { isMobileShell } from '../lib/mobile'
import { useTabletWorkspace } from '../lib/tabletWorkspace'
import nutstoreLogo from '../assets/nutstore.png'
import zoteroLogo from '../assets/zotero.png'
import {zoteroCloudStatus,startZoteroCloud,ZOTERO_CLOUD_CHANGED} from '../lib/zoteroCloud'
import {nutstoreStatus,NUTSTORE_STATUS} from '../lib/nutstore'
import {syncV2GroupId,SYNC_V2_STATUS} from '../lib/syncV2'
import '../workspace-glass.css'
import { installUpdateInApp } from '../lib/update'
import {
  getUpdateCenterState,
  markUpdateInstalling,
  reportUpdateInstallError,
  subscribeUpdateCenter,
} from '../lib/updateCenter'

export type NavKey = 'library' | 'notes' | 'search' | 'research' | 'review' | 'nutstore' | 'zotero'

interface Props {
  active: NavKey
  /** 文献库条数；检索页不传就不显示角标 */
  count?: number
  onNav: (key: NavKey) => void
  onSettings: () => void
  settingsOpen?: boolean
  /** 研究/写综述时用它替换“文件夹”分区 */
  projectSection?: ReactNode
  /** 文献库用它渲染文件夹分区 */
  folderSection?: ReactNode
}

const NAV: { key: NavKey; label: string; icon: () => ReactElement }[] = [
  // 研究 / 写综述是本产品的智能体主入口，放在最前面
  { key: 'research', label: '科研助手', icon: IconCompass },
  { key: 'library', label: '文献库', icon: IconBook },
  { key: 'zotero', label: 'Zotero', icon: ()=> <img className="zotero-nav-logo" src={zoteroLogo} width={19} height={19} alt=""/> },
  { key: 'nutstore', label: '坚果云', icon: ()=> <img src={nutstoreLogo} width={18} height={18} alt="" style={{objectFit:'contain'}}/> },
  { key: 'notes', label: '笔记广场', icon: IconEdit },
  { key: 'search', label: '文献检索', icon: IconSearch },
]

const COMPACT_NAV_QUERY = '(max-width: 819px)'
const cloudAvailable=()=>nutstoreStatus().configured&&(!nutstoreStatus().group||nutstoreStatus().group===syncV2GroupId())
// Reading pages own their shell instance. Preserve the visual pill's actual
// position across route remounts so a fast second tap continues its motion.
let lastDockPosition: number | undefined


const COLLAPSE_KEY = 'paperead.sidebarCollapsed'

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1'
  } catch {
    return false
  }
}

export function Sidebar({
  active,
  count,
  onNav,
  onSettings,
  settingsOpen = false,
  projectSection,
  folderSection,
}: Props) {
  const mobile = isMobileShell()
  const tabletLayout = useTabletWorkspace()
  const [cloud,setCloud]=useState(cloudAvailable)
  useEffect(()=>{const update=()=>setCloud(cloudAvailable());window.addEventListener(NUTSTORE_STATUS,update);window.addEventListener(SYNC_V2_STATUS,update);update();return()=>{window.removeEventListener(NUTSTORE_STATUS,update);window.removeEventListener(SYNC_V2_STATUS,update)}},[])
  const [zoteroConnected,setZoteroConnected]=useState(()=>zoteroCloudStatus().configured)
  useEffect(()=>{const update=()=>setZoteroConnected(zoteroCloudStatus().configured);window.addEventListener(ZOTERO_CLOUD_CHANGED,update);void startZoteroCloud().then(update);return()=>window.removeEventListener(ZOTERO_CLOUD_CHANGED,update)},[])
  const READING_TABS:NavKey[]=['library',...(zoteroConnected?['zotero' as const]:[]),...(cloud?['nutstore' as const]:[]),'notes','search']
  const [compactViewport, setCompact] = useState(() => window.matchMedia(COMPACT_NAV_QUERY).matches)
  const compact = compactViewport && !tabletLayout
  useEffect(() => {
    const query = window.matchMedia(COMPACT_NAV_QUERY)
    const update = () => setCompact(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [])
  // Compact library screens use the same reading-first dock, without
  // changing the desktop data backend or interrupting an open agent workspace.
  const compactNav = !mobile && compact && active !== 'research' && active !== 'review'
  const useReadingNav = mobile || compactNav
  const [collapsed, setCollapsed] = useState(() => !mobile && readCollapsed())
  const update = useSyncExternalStore(
    subscribeUpdateCenter,
    getUpdateCenterState,
    getUpdateCenterState,
  )
  const updateReady = update.stage === 'ready' && Boolean(update.version)
  const updateBusy = update.stage === 'installing' || update.stage === 'launching'
  const updateVisible = updateReady || updateBusy

  const activeDockIndex = settingsOpen ? READING_TABS.length : Math.max(0, READING_TABS.findIndex(key => key === active))
  const [dockPosition, setDockPosition] = useState(() => lastDockPosition ?? activeDockIndex)
  const readingNavRef = useRef<HTMLElement>(null)
  const pillRef = useRef<HTMLSpanElement>(null)
  const dockCount = READING_TABS.length + 1 + (updateVisible ? 1 : 0)
  const dockStyle = {
    '--dock-position': dockPosition,
    '--dock-slot-width': `calc((100% - ${(dockCount - 1) * 4}px) / ${dockCount})`,
  } as CSSProperties

  useLayoutEffect(() => {
    if (!useReadingNav || !compact) {
      lastDockPosition = activeDockIndex
      setDockPosition(activeDockIndex)
      return
    }
    lastDockPosition = activeDockIndex
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDockPosition(activeDockIndex)
      return
    }
    // Paint the outgoing position before moving the compositor-only transform.
    let secondFrame = 0
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => setDockPosition(activeDockIndex))
    })
    return () => { cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame) }
  }, [activeDockIndex, compact, useReadingNav])

  const navigateReading = (key: NavKey) => {
    if (key === active && !settingsOpen) return
    if (compact && readingNavRef.current && pillRef.current) {
      const buttons = readingNavRef.current.querySelectorAll('button[data-nav-key]')
      if (buttons.length >= 2) {
        const first = buttons[0].getBoundingClientRect().left
        const stride = buttons[1].getBoundingClientRect().left - first
        if (stride > 0) {
          const offset = (pillRef.current.getBoundingClientRect().left - first) / stride
          lastDockPosition = Math.max(0, Math.min(READING_TABS.length, offset))
        }
      }
    }
    onNav(key)
  }

  const installPrepared = () => {
    if (!updateReady || updateBusy) return
    markUpdateInstalling()
    void installUpdateInApp().catch((error) => {
      reportUpdateInstallError(
        typeof error === 'string' ? error : String((error as any)?.message || ''),
      )
    })
  }

  useEffect(() => {
    if (useReadingNav) {
      document.documentElement.removeAttribute('data-sidebar')
      return
    }
    document.documentElement.dataset.sidebar = collapsed ? 'collapsed' : 'expanded'
  }, [collapsed, useReadingNav])

  const toggle = () => {
    const next = !collapsed
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0')
    } catch {
      // 隐私模式下写不了本地存储，折叠仍对当前会话生效
    }
  }

  if (useReadingNav) return (
    <>
      <aside className="mobile-library-nav" data-tablet-layout={tabletLayout || undefined} data-compact-nav={compactNav ? true : undefined} aria-label="移动端导航">
        <div className="mobile-nav-brand"><BrandMark /><b>Paperead</b></div>
        <nav ref={readingNavRef} style={dockStyle}>
          <span className="mobile-dock-selection" ref={pillRef} aria-hidden="true" />
          {NAV.filter(item => READING_TABS.includes(item.key)).map(item => {
            const Icon = item.icon
            return <button key={item.key} type="button" data-nav-key={item.key} data-tour={`nav-${item.key}`} aria-current={!settingsOpen && active === item.key ? 'page' : undefined}
              data-active={!settingsOpen && active === item.key} onClick={() => navigateReading(item.key)}><Icon /><span>{item.key === 'library' ? '文献' : item.key === 'zotero' ? 'Zotero' : item.key === 'nutstore' ? '坚果云' : item.key === 'notes' ? '笔记' : '检索'}</span></button>
          })}
          {updateVisible && !compact && <button type="button" disabled={updateBusy} onClick={installPrepared}><IconUpdate /><span>更新</span></button>}
          <button type="button" data-nav-key="settings" data-tour="settings-entry" aria-current={settingsOpen ? 'page' : undefined} data-active={settingsOpen} onClick={onSettings}><IconSettings /><span>设置</span></button>
          {updateVisible && compact && <button type="button" disabled={updateBusy} onClick={installPrepared}><IconUpdate /><span>更新</span></button>}
        </nav>
      </aside>
    </>
  )

  return (
    <aside className="library-side" data-collapsed={collapsed}>
      <div className="library-brand">
        <BrandMark />
        <span className="brand-name">Paperead</span>
        {!mobile && (
          <button
            className="library-collapse"
            data-collapsed={collapsed}
            title={collapsed ? '展开侧栏' : '折叠侧栏'}
            aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
            aria-expanded={!collapsed}
            onClick={toggle}
          >
            <IconChevron />
          </button>
        )}
      </div>

      <div className="library-side-body">
        <nav className="library-nav">
        {NAV.filter(
          // 安卓端不提供研究与综述
          (item) => (item.key!=='nutstore'||cloud)&&(item.key!=='zotero'||zoteroConnected)&&(!mobile || (item.key !== 'research' && item.key !== 'review')),
        ).map((item) => {
          const Icon = item.icon
          return (
            <button
              key={item.key}
              className="library-nav-item"
              data-active={item.key === active}
              data-tour={`nav-${item.key}`}
              title={item.label}
              aria-label={item.label}
              onClick={() => onNav(item.key)}
            >
              <Icon />
              <span>{item.label}</span>
              {item.key === 'library' && count != null && <em>{count}</em>}
            </button>
          )
        })}
      </nav>

        {projectSection ?? folderSection ?? null}
      </div>

      {updateVisible && (
        <button
          className="library-update"
          title={updateBusy ? '正在安装更新…' : `安装新版本 v${update.version}`}
          aria-label={updateBusy ? '正在安装更新' : `安装新版本 v${update.version}`}
          disabled={updateBusy}
          onClick={installPrepared}
        >
          <IconUpdate />
        </button>
      )}

      <button className="library-settings" data-tour="settings-entry" onClick={onSettings}>
        <IconSettings />
        <span>设置</span>
      </button>
    </aside>
  )
}