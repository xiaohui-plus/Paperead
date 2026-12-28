import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import './reader-tabs.css'
import { LibraryPage } from './components/LibraryPage'
import { isLocalMarkdown } from './lib/localPdfState'
import type { NavKey } from './components/Sidebar'
import type { ProjectOpenOptions } from './research/SidebarProjects'
import { researchApi, type ProjectKind, type SendMeta } from './lib/researchApi'
import { readProjectCache } from './research/researchCache'
import { prefetchDaily } from './lib/scholar'
import { listPlugins, startPairingWait } from './lib/plugins'
import { isMobileShell } from './lib/mobile'
import { isTabletWorkspace, useTabletWorkspace } from './lib/tabletWorkspace'
import './tablet-workspace.css'

const ZoteroCloudPage = lazy(() => import('./components/ZoteroCloudPage').then(m=>({default:m.ZoteroCloudPage})))
const NutstorePage = lazy(() => import('./components/NutstorePage').then(m=>({default:m.NutstorePage})))
const NotesPage = lazy(() => import('./components/NotesPage').then(m => ({ default: m.NotesPage })))
const ReaderView = lazy(() => import('./components/ReaderView').then(m => ({ default: m.ReaderView })))
const MarkdownReader = lazy(() => import('./components/MarkdownReader').then(m => ({ default: m.MarkdownReader })))
const ScholarPage = lazy(() => import('./components/ScholarPage').then(m => ({ default: m.ScholarPage })))
const pageLoading = <div className="research-project-loading" role="status">{'\u6b63\u5728\u52a0\u8f7d\u2026'}</div>
const SpikePage = lazy(()=>import('./research/SpikePage').then(m=>({default:m.SpikePage})))
const ResearchShell = lazy(()=>import('./research/ResearchShell').then(m=>({default:m.ResearchShell})))
const ResearchHome = lazy(()=>import('./research/ResearchHome').then(m=>({default:m.ResearchHome})))
const ProjectPage = lazy(()=>import('./research/ProjectPage').then(m=>({default:m.ProjectPage})))

/**
 * 极简路由：用 query 参数而不是 hash，把 hash 留给 `#b0013` 这种块级深链。
 *   /                       → 文献库
 *   /?v=search&q=...        → 文献检索
 *   /?p=demo                → 阅读页
 *   /?view=research         → 研究首页
 *   /?view=review           → 旧综述链接，统一解析为科研助手
 *   /?view=notes            → 外部论文笔记（本地导入）
 *   /?view=project&id=...   → 项目页（可带 sid / rename）
 *   /?research=spike        → A0 冒烟页（临时）
 * 阅读页优先于所有视图。
 */
type View = 'library' | 'notes' | 'search' | 'research' | 'review' | 'project' | 'nutstore' | 'zotero'

interface Route {
  view: View
  projectId: string | null
  sessionId: string | null
  rename: boolean
  projectKind?: ProjectKind
}

function readRoute(): Route {
  const params = new URLSearchParams(window.location.search)
  const raw = params.get('view')
  const projectId = params.get('id')
  const sessionId = params.get('sid')
  const rename = params.get('rename') === '1'
  const mobile = isMobileShell()
  if (raw === 'project' && projectId && !mobile) {
    const kind = params.get('kind')
    return { view: 'project', projectId, sessionId, rename, projectKind: kind === 'research' || kind === 'review' ? kind : undefined }
  }
  if ((raw === 'research' || raw === 'review') && !mobile) {
    return { view: 'research', projectId: null, sessionId: null, rename: false }
  }
  if(raw==='zotero')return {view:'zotero',projectId:null,sessionId:null,rename:false}
  if(raw==='nutstore')return {view:'nutstore',projectId:null,sessionId:null,rename:false}
  if (raw === 'notes') {
    return { view: 'notes', projectId: null, sessionId: null, rename: false }
  }
  if (params.get('v') === 'search') {
    return { view: 'search', projectId: null, sessionId: null, rename: false }
  }
  return { view: 'library', projectId: null, sessionId: null, rename: false }
}

function currentPaperId(): string | null {
  return new URLSearchParams(window.location.search).get('p')
}

function currentSpike(): boolean {
  return new URLSearchParams(window.location.search).get('research') === 'spike'
}

interface OpenPaper { id: string; title: string }

function rememberPaper(tabs: OpenPaper[], id: string): OpenPaper[] {
  return tabs.some(t => t.id === id) ? tabs : [...tabs, { id, title: id === 'demo' ? '示例论文' : '论文' }]
}

export default function App() {
  const tabletWorkspace = useTabletWorkspace()
  const [paperId, setPaperId] = useState<string | null>(currentPaperId)
  const [openPapers, setOpenPapers] = useState<OpenPaper[]>(() => {
    const id = currentPaperId()
    return id ? rememberPaper([], id) : []
  })
  const namePaper = useCallback((id: string, title: string) => {
    if (!title.trim()) return
    setOpenPapers(tabs => tabs.map(tab => tab.id === id && tab.title !== title ? { ...tab, title } : tab))
  }, [])
  const tabStrip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    tabStrip.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [paperId, openPapers.length])
  const [spike, setSpike] = useState(currentSpike)
  const [route, setRoute] = useState<Route>(readRoute)
  // Normal in-app navigation already knows the project's kind. Old deep
  // links carry only the ID, so resolve metadata before choosing the shell.
  const [projectKinds, setProjectKinds] = useState<Record<string, ProjectKind>>({})
  const [kindLookupError, setKindLookupError] = useState<{ id: string; message: string } | null>(null)
  const cachedProjectKind = route.projectId ? readProjectCache(route.projectId)?.project?.kind : undefined
  const knownProjectKind = route.projectId ? projectKinds[route.projectId] ?? cachedProjectKind : undefined
  useEffect(() => {
    if (route.view !== 'project' || !route.projectId || knownProjectKind) return
    const id = route.projectId
    let alive = true
    setKindLookupError(null)
    void researchApi.getProject(id).then(project => {
      if (alive) setProjectKinds(prev => ({ ...prev, [id]: project.kind }))
    }).catch(error => {
      if (alive) setKindLookupError({ id, message: error instanceof Error ? error.message : '项目加载失败' })
    })
    return () => { alive = false }
  }, [route.view, route.projectId, knownProjectKind])

  // 笔记广场无独立首页：从侧栏再次进入时重挂载，回到默认会议/领域。
  const [notesEpoch, setNotesEpoch] = useState(0)
  // 首页发出的首条消息：不进 URL（刷新不应重发），只随本次导航传给会话页。
  const [initialText, setInitialText] = useState<string | null>(null)
  const [initialMeta, setInitialMeta] = useState<SendMeta | undefined>()

  useEffect(() => {
    const onPop = () => {
      const id = currentPaperId()
      setPaperId(id)
      if (id) setOpenPapers(tabs => isMobileShell() && !isTabletWorkspace() ? rememberPaper([], id) : rememberPaper(tabs, id))
      setSpike(currentSpike())
      setRoute(readRoute())
      setInitialText(null); setInitialMeta(undefined)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    if (isMobileShell()) return
    const timer = window.setTimeout(() => void prefetchDaily().catch(() => undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [])

  // 自动为浏览器扩展开一个配对窗口：扩展后台会轮询认领。
  // 用户装好扩展后不需要再点「连接」或输入配对码。
  useEffect(() => {
    if (isMobileShell() || sessionStorage.getItem('paperead:pair-wait')) return
    const timer = window.setTimeout(() => {
      sessionStorage.setItem('paperead:pair-wait', '1')
      void listPlugins()
        .then((plugins) => (plugins.length ? undefined : startPairingWait()))
        .catch(() => undefined)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [])

  // 站内页面（文献库/检索/研究/综述/项目）在窄屏取消 120% 缩放，阅读页保持原样。
  useEffect(() => {
    if (paperId) delete document.documentElement.dataset.surface
    else document.documentElement.dataset.surface = 'app'
  }, [paperId])

  const navigatePaper = (id: string | null) => {
    if (id && id === paperId) return
    if (isMobileShell() && !tabletWorkspace && !id) setOpenPapers([])
    const url = new URL(window.location.href)
    if (id) {
      url.searchParams.set('p', id)
      setOpenPapers(tabs => isMobileShell() && !isTabletWorkspace() ? rememberPaper([], id) : rememberPaper(tabs, id))
    }
    else url.searchParams.delete('p')
    // 视图模式属于「当前这篇论文」：打开新论文时不能继承上一篇的
    // 原版 PDF / 全文翻译双栏，否则顶栏会带上上一篇的翻译图标。
    url.searchParams.delete('view')
    url.searchParams.delete('full')
    url.hash = ''
    url.searchParams.delete('tab')
    url.searchParams.delete('ask')
    window.history.pushState({}, '', url)
    setPaperId(id)
    setRoute(readRoute())
    setInitialText(null); setInitialMeta(undefined)
    if (id) window.scrollTo(0, 0)
  }

  const closePaper = (id: string) => {
    const index = openPapers.findIndex(tab => tab.id === id)
    const rest = openPapers.filter(tab => tab.id !== id)
    setOpenPapers(rest)
    if (paperId === id) navigatePaper(rest[Math.min(index, rest.length - 1)]?.id ?? null)
  }

  const goView = (view: Exclude<View, 'project'>) => {
    // 安卓端已裁掉研究与综述，误入时统一回到文献库
    if (view === 'review') view = 'research'
    if (isMobileShell() && view === 'research') view = 'library'
    const url = new URL(window.location.href)
    url.searchParams.delete('p')
    url.searchParams.delete('id')
    url.searchParams.delete('sid')
    url.searchParams.delete('rename')
    url.searchParams.delete('kind')
    url.hash = ''
    if (view === 'search') {
      url.searchParams.set('v', 'search')
      url.searchParams.delete('view')
      url.searchParams.delete('pid')
    } else if (view === 'library') {
      url.searchParams.delete('v')
      url.searchParams.delete('view')
    } else if (view === 'notes') {
      // 笔记广场的首页就是领域页：入口不带上次的详情与筛选。
      url.searchParams.set('view', 'notes')
      url.searchParams.delete('v')
      url.searchParams.delete('note')
      url.searchParams.delete('conference')
      url.searchParams.delete('field')
      setNotesEpoch((value) => value + 1)
    } else {
      url.searchParams.set('view', view)
      url.searchParams.delete('v')
    }
    window.history.pushState({}, '', url)
    setPaperId(null)
    setRoute(readRoute())
    setInitialText(null); setInitialMeta(undefined)
  }

  const openProject = (
    projectId: string,
    options?: ProjectOpenOptions & { kind?: ProjectKind },
  ) => {
    const url = new URL(window.location.href)
    url.searchParams.set('view', 'project')
    url.searchParams.set('id', projectId)
    url.searchParams.delete('v')
    url.searchParams.delete('p')
    url.hash = ''
    const kind = options?.kind ?? projectKinds[projectId] ?? readProjectCache(projectId)?.project?.kind
    if (kind) {
      url.searchParams.set('kind', kind)
      setProjectKinds(prev => prev[projectId] === kind ? prev : { ...prev, [projectId]: kind })
    } else {
      url.searchParams.delete('kind')
    }
    if (options?.sessionId) url.searchParams.set('sid', options.sessionId)
    else url.searchParams.delete('sid')
    if (options?.rename) url.searchParams.set('rename', '1')
    else url.searchParams.delete('rename')
    // A selected row is not a new history entry unless its destination
    // changes. Back/forward still moves between distinct project sessions.
    const changed = url.href !== window.location.href
    if (!changed && options?.initialText === undefined) return
    if (changed) window.history.pushState({}, '', url)
    setPaperId(null)
    setRoute(readRoute())
    setInitialText(options?.initialText ?? null)
    setInitialMeta(options?.initialMeta)
  }

  const selectSession = (sessionId: string | null) => {
    const url = new URL(window.location.href)
    if (sessionId) url.searchParams.set('sid', sessionId)
    else url.searchParams.delete('sid')
    url.searchParams.delete('rename')
    if (url.href === window.location.href) return
    window.history.pushState({}, '', url)
    setRoute(readRoute())
    setInitialText(null); setInitialMeta(undefined)
  }

  const consumeRename = () => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has('rename')) return
    url.searchParams.delete('rename')
    window.history.replaceState({}, '', url)
    setRoute(readRoute())
  }

  const onNav = (key: NavKey) => {
    if (key === 'library') goView('library')
    else if (key === 'notes') goView('notes')
    else if (key === 'search') goView('search')
    else goView(key)
  }

  // Native mobile starts in its own library. Connection and pairing are optional settings.

  const renderHome = () => {
  if (spike && !isMobileShell()) {
    return <Suspense fallback={<div className="research-project-loading">正在加载…</div>}><SpikePage /></Suspense>
  }

  if (route.view === 'research' || route.view === 'review' ||
      (route.view === 'project' && route.projectId)) {
    const visitingProject = route.view === 'project' && Boolean(route.projectId)
    const awaitingKind = visitingProject && !knownProjectKind && !route.projectKind && kindLookupError?.id !== route.projectId
    return (
      <Suspense fallback={<div className="research-project-loading" role="status">正在加载工作区…</div>}>
      <ResearchShell
        kind="research"
        active="research"
        activeProjectId={visitingProject ? route.projectId : null}
        activeSessionId={visitingProject ? route.sessionId : null}
        onNav={onNav}
        onOpenProject={(id, options) => openProject(id, options)}
      >
        {(projects, start, createProject, openSettings, workspace) => (
          visitingProject && route.projectId ? (
            awaitingKind ? (
              <div className="research-project-loading" role="status">正在加载项目…</div>
            ) : (
              <ProjectPage
                key={route.projectId}
                embedded
                projectId={route.projectId}
                sessionId={route.sessionId}
                initialRename={route.rename}
                initialText={initialText}
                initialMeta={initialMeta}
                onInitialTextConsumed={() => { setInitialText(null); setInitialMeta(undefined) }}
                onInitialRenameConsumed={consumeRename}
                onBack={() => goView('research')}
                onSelectSession={selectSession}
                workspaceRevision={workspace.revision}
                onWorkspaceChanged={workspace.onWorkspaceChanged}
              />
            )
          ) : (
            <ResearchHome
              kind="research"
              projects={projects}
              onStart={start}
              onCreateProject={createProject}
              onOpenSettings={openSettings}
            />
          )
        )}
      </ResearchShell>
      </Suspense>
    )
  }

  if(route.view==='zotero')return <Suspense fallback={pageLoading}><ZoteroCloudPage onNav={onNav} onOpenPaper={id=>navigatePaper(id)}/></Suspense>
  if(route.view==='nutstore')return <Suspense fallback={pageLoading}><NutstorePage onNav={onNav} onOpenPaper={id=>navigatePaper(id)}/></Suspense>
  if (route.view === 'notes') {
    return (
      <Suspense fallback={pageLoading}>
      <NotesPage
        key={notesEpoch}
        onNav={onNav}
        onOpenPaper={(id) => navigatePaper(id)}
      />
      </Suspense>
    )
  }

  if (route.view === 'search') {
    return (
      <Suspense fallback={pageLoading}>
      <ScholarPage
        onOpenPaper={(id) => navigatePaper(id)}
        onNav={onNav}
      />
      </Suspense>
    )
  }

  return (
    <LibraryPage
      onOpenPaper={(id) => navigatePaper(id)}
      onNav={onNav}
    />
  )
  }

  // Mobile keeps only the visible document mounted, avoiding invisible PDF
  // workers and model requests on memory-constrained devices.
  if (isMobileShell() && !tabletWorkspace) {
    return paperId ? <Suspense fallback={pageLoading}>{isLocalMarkdown(paperId) ? <MarkdownReader key={paperId} paperId={paperId} active onTitle={namePaper} onBack={() => navigatePaper(null)} /> : <ReaderView key={paperId} paperId={paperId} active onTitle={namePaper} onBack={() => navigatePaper(null)} />}</Suspense> : renderHome()
  }
  if (!openPapers.length) return renderHome()
  return (
    <div className={"paper-session" + (tabletWorkspace ? " tablet-paper-session" : "")}>
      <nav className="paper-session-tabs" aria-label="已打开的论文">
        <button className="paper-session-home" type="button" aria-label="返回主页" title="返回主页，保留全部论文" aria-current={!paperId ? 'page' : undefined} onClick={() => navigatePaper(null)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/></svg>
          <span>主页</span>
        </button>
        <div className="paper-session-strip" ref={tabStrip} role="tablist" onWheel={event => {
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY
        }}>
          {openPapers.map(tab => (
            <div key={tab.id} className="paper-session-tab" data-selected={paperId === tab.id}>
              <button type="button" className="paper-session-select" role="tab" aria-selected={paperId === tab.id} title={tab.title} onClick={() => navigatePaper(tab.id)}>
                <span>{tab.title}</span>
              </button>
              <button type="button" className="paper-session-close" aria-label={'关闭 ' + tab.title} title="关闭论文" onClick={() => closePaper(tab.id)}>×</button>
            </div>
          ))}
        </div>
      </nav>
      <div className="paper-session-stage">
        {!paperId && <div className="paper-session-homeview">{renderHome()}</div>}
        {openPapers.map(tab => (
          <section className="paper-session-reader" data-active={paperId === tab.id} aria-hidden={paperId !== tab.id} inert={paperId !== tab.id} key={tab.id}>
            <Suspense fallback={pageLoading}>
            {isLocalMarkdown(tab.id) ? <MarkdownReader paperId={tab.id} active={paperId === tab.id} onTitle={namePaper} onBack={() => navigatePaper(null)} /> : <ReaderView paperId={tab.id} active={paperId === tab.id} onTitle={namePaper} onBack={() => navigatePaper(null)} />}
            </Suspense>
          </section>
        ))}
      </div>
    </div>
  )

}
