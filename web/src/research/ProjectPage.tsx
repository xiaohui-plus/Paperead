import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  IconBack,
  IconChat,
  IconClose,
  IconCopy,
  IconEdit,
  IconFileText,
  IconFolder,
  IconPlus,
  IconTrash,
} from '../components/icons'
import { SettingsDialog } from '../components/SettingsDialog'
import {
  relativeTime,
  researchApi,
  type ArtifactSummary,
  type FsEntry,
  type ProjectFile,
  type ProjectKind,
  type ProjectSummary,
  type SessionSummary,
  type SendMeta,
} from '../lib/researchApi'
import type { OpenFileTarget } from '../lib/researchTypes'
import { pickNativeFolder } from '../lib/nativeFolderPicker'
import { Composer } from './Composer'
import { NativeWorkspaceEntry } from './NativeWorkspaceEntry'
import { WorkspaceWelcome } from './WorkspaceWelcome'
import { WorkspaceFileTree } from './WorkspaceFileTree'
import { ProjectFileTree } from './ProjectFileTree'
import { LocalFilePreview } from './preview/FilePreview'
import { WorkspacePreviewHeader } from './preview/WorkspacePreviewHeader'
import { SessionView } from './SessionView'
import { SubagentSessionView, type SubagentAddressView } from './SubagentSessionView'
import {
  dropProjectCache,
  readProjectCache,
  writeProjectCache,
} from './researchCache'
import { tourBus } from '../tour/tourBus'
import { ProjectWorkspaceDock, WORKSPACE_PANE_DEFAULT, clampWorkspacePane, type WorkspaceTab } from './ProjectWorkspaceDock'
import { WorkspaceEmpty, WorkspaceSourcesPanel, WorkspaceTaskPanel } from './WorkspacePanels'
import { WorkspaceSideChat } from './WorkspaceSideChat'
import { SubagentPanel } from './SubagentPanel'
import type { WorkspaceSessionSnapshot } from './workspaceSnapshot'
import './project-workspace.css'

interface PreviewDocument {
  id: string
  name: string
  path: string
  url: string
  size: number
  mime?: string
  managedId?: string
  artifactId?: string
  localPath?: string
}
interface PreviewState { documents: PreviewDocument[]; activeId: string | null }
function normalizePreviewPath(path: string) { return path.replace(/\\/g, '/') }
function previewBasename(path: string) { return normalizePreviewPath(path).split('/').at(-1) || path }
function removePreviewDocuments(state: PreviewState, remove: (document: PreviewDocument) => boolean): PreviewState {
  const documents = state.documents.filter(document => !remove(document))
  const oldIndex = state.documents.findIndex(document => document.id === state.activeId)
  const activeId = documents.some(document => document.id === state.activeId) ? state.activeId :
    documents[Math.max(0, Math.min(oldIndex, documents.length - 1))]?.id ?? null
  return { documents, activeId }
}

interface Props {
  projectId: string
  sessionId: string | null
  initialRename: boolean
  /** 首页或快捷动作带来的首条消息，交给新建的会话发送一次。 */
  initialText?: string | null
  initialMeta?: SendMeta
  onInitialTextConsumed?: () => void
  onBack: (kind: ProjectKind) => void
  onSelectSession: (sessionId: string | null) => void
  embedded?: boolean
  workspaceRevision?: number
  onWorkspaceChanged?: (project?: ProjectSummary) => void
  onInitialRenameConsumed?: () => void
}

type Tab = 'files' | 'sessions'

const RAIL_MIN = 220
const RAIL_MAX = 520
const RAIL_DEFAULT = 272
const RAIL_STORAGE_KEY = 'paperead:project-rail-width'

function clampRail(width: number): number {
  return Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(width)))
}

function initialRailWidth(): number {
  try {
    const saved = Number(localStorage.getItem(RAIL_STORAGE_KEY))
    if (Number.isFinite(saved) && saved > 0) return clampRail(saved)
  } catch {
    /* localStorage 不可用时用默认宽度 */
  }
  return RAIL_DEFAULT
}

const PANE_STORAGE_KEY = 'paperead:session-pane-width'

function initialPaneWidth(): number {
  try {
    const saved = Number(localStorage.getItem(PANE_STORAGE_KEY))
    if (Number.isFinite(saved) && saved > 0) return clampWorkspacePane(saved)
  } catch {
    /* localStorage 不可用时用默认宽度 */
  }
  return WORKSPACE_PANE_DEFAULT
}

/** 产物在资源管理器里挂在虚拟「产物」文件夹下，与普通文件共用同一棵树。 */
const ARTIFACT_FOLDER_ID = 'artifact-root'
const artifactNodeId = (artifactId: string) => `artifact:${artifactId}`

/** 取路径里的扩展名（含点），没有则返回空串。 */
function extensionOf(path: string): string {
  const base = path.split('/').pop() || ''
  const index = base.lastIndexOf('.')
  return index > 0 && index < base.length - 1 ? base.slice(index) : ''
}

/** 资源管理器里的文件都要带后缀；标题缺后缀时用磁盘路径补上。 */
function nameWithSuffix(name: string, path: string): string {
  const ext = extensionOf(path)
  if (!ext) return name
  return name.toLowerCase().includes(ext.toLowerCase()) ? name : `${name}${ext}`
}

function withSuffix(item: ProjectFile): ProjectFile {
  if (item.kind === 'folder') return item
  return { ...item, name: nameWithSuffix(item.name, item.path) }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请重试'
}

/** 首屏空状态下的紧凑快捷入口，参考 TRAE 底部那排图标胶囊。 */
/** 项目页：全局侧栏在此隐藏，左栏为文件 / 会话。 */
export function ProjectPage({
  projectId,
  sessionId,
  initialRename,
  initialText,
  initialMeta,
  onInitialTextConsumed,
  onBack,
  onSelectSession,
  embedded = false,
  workspaceRevision = 0,
  onWorkspaceChanged,
  onInitialRenameConsumed,
}: Props) {
  /** 上次离开时的项目快照：命中的话项目页与会话正文都能直接显示。 */
  const snapshot = useRef(readProjectCache(projectId)).current
  const [project, setProject] = useState<ProjectSummary | null>(
    snapshot?.project ?? null,
  )
  const [files, setFiles] = useState<ProjectFile[]>(snapshot?.files ?? [])
  const [artifacts, setArtifacts] = useState<ArtifactSummary[]>(
    snapshot?.artifacts ?? [],
  )
  /** 产物目录的绝对路径：产物区是虚拟节点，路径要单独保存才能复制。 */
  const [artifactsRoot, setArtifactsRoot] = useState('')
  const [sessions, setSessions] = useState<SessionSummary[]>(
    snapshot?.sessions ?? [],
  )
  const [loading, setLoading] = useState(!snapshot)
  const [error, setError] = useState<string | null>(null)
  const [sessionTitle, setSessionTitle] = useState<string | null>(
    snapshot?.sessions.find((item) => item.id === sessionId)?.title ?? null,
  )

  const [tab, setTab] = useState<Tab>('sessions')
  // 手机端：文件/会话栏是抽屉，默认收起，把高度留给会话正文
  const [railOpen, setRailOpen] = useState(false)
  const [railWidth, setRailWidth] = useState(initialRailWidth)
  const resizeStart = useRef<{ x: number; width: number } | null>(null)
  const [previewState, setPreviewState] = useState<PreviewState>({ documents: [], activeId: null })
  const activePreview = previewState.documents.find(document => document.id === previewState.activeId)
  /** 当前在主区域打开的子代理会话；为空时显示父会话。 */
  const [subagentView, setSubagentView] = useState<SubagentAddressView | null>(null)
  const [paneWidth, setPaneWidth] = useState(initialPaneWidth)
  const [activePane, setActivePane] = useState<WorkspaceTab | null>(null)
  const [previewTreeOpen, setPreviewTreeOpen] = useState(() => window.innerWidth > 600)
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 600px)')
    const changed = (event: MediaQueryListEvent) => {
      // Crossing to mobile width should never cover the reading viewport with
      // an explorer that was open on desktop; the user can reopen it explicitly.
      if (event.matches) setPreviewTreeOpen(false)
    }
    narrow.addEventListener('change', changed)
    return () => narrow.removeEventListener('change', changed)
  }, [])

  const [paneTabs, setPaneTabs] = useState<WorkspaceTab[]>([])
  const [sideChatRequest, setSideChatRequest] = useState(0)
  const [paneMaximized, setPaneMaximized] = useState(false)
  const [fileScope, setFileScope] = useState<'workspace' | 'library'>('workspace')
  const [workspaceSnapshot, setWorkspaceSnapshot] = useState<WorkspaceSessionSnapshot | null>(null)
  const workspaceChangedRef = useRef(onWorkspaceChanged)
  const notifyWorkspace = useCallback((updated?: ProjectSummary) => workspaceChangedRef.current?.(updated), [])
  const revisionRef = useRef(workspaceRevision)
  const renameRequested = useRef(false)
  const [pickingWorkspace, setPickingWorkspace] = useState(false)
  const workspacePickerRequest = useRef(0)
  const workspacePickerProject = useRef(projectId)
  const workspacePickerMounted = useRef(true)
  const autoWorkspacePrompted = useRef('')
  useEffect(() => {
    workspacePickerMounted.current = true
    return () => { workspacePickerMounted.current = false }
  }, [])
  useEffect(() => {
    if (workspacePickerProject.current !== projectId) {
      workspacePickerProject.current = projectId
      workspacePickerRequest.current += 1
      setPickingWorkspace(false)
    }
  }, [projectId])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [selectedFiles, setSelectedFiles] = useState<string[]>([])
  const [folderParent, setFolderParent] = useState<string | null | undefined>(undefined)
  const [folderName, setFolderName] = useState('')
  const [uploading, setUploading] = useState(false)

  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [sessionMenu, setSessionMenu] = useState<{
    session: SessionSummary
    x: number
    y: number
  } | null>(null)
  const [sessionRenaming, setSessionRenaming] = useState<string | null>(null)
  const [sessionDraft, setSessionDraft] = useState('')
  const [pendingText, setPendingText] = useState<string | null>(
    initialText ?? null,
  )
  const [pendingMeta, setPendingMeta] = useState<SendMeta | undefined>(initialMeta)
  const [sending, setSending] = useState(false)
  const [draftSeed, setDraftSeed] = useState<{ key: number; text: string } | null>(null)

  useEffect(() => { workspaceChangedRef.current = onWorkspaceChanged }, [onWorkspaceChanged])

  const renameRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)

  // webkitdirectory 不在 React 的 input 类型里，挂载后手动加
  useEffect(() => {
    const el = folderRef.current
    if (!el) return
    el.setAttribute('webkitdirectory', '')
    el.setAttribute('directory', '')
  }, [])

  useEffect(() => {
    let alive = true
    if (!snapshot) setLoading(true)
    setError(null)
    Promise.all([
      researchApi.getProject(projectId),
      researchApi.listFiles(projectId),
      researchApi.listSessions(projectId),
      researchApi.listArtifacts(projectId),
    ])
      .then(([loadedProject, loadedFiles, loadedSessions, loadedArtifacts]) => {
        if (!alive) return
        setProject(loadedProject)
        setFiles(loadedFiles)
        setSessions(loadedSessions)
        setArtifacts(loadedArtifacts.items)
        setArtifactsRoot(loadedArtifacts.root)
        setDraftName(loadedProject.name)
        setFileScope('workspace')
      })
      .catch((loadError) => {
        if (alive) setError(errorText(loadError))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [projectId])

  // Outer sidebar mutations refresh metadata, never remount the active transcript.
  useEffect(() => {
    if (revisionRef.current === workspaceRevision) return
    revisionRef.current = workspaceRevision
    let alive = true
    void Promise.all([researchApi.getProject(projectId), researchApi.listSessions(projectId)])
      .then(([nextProject, nextSessions]) => {
        if (!alive) return
        setProject(nextProject)
        setSessions(nextSessions)
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [projectId, workspaceRevision])

  useEffect(() => {
    if (!initialRename) { renameRequested.current = false; return }
    if (!project || project.id !== projectId || renameRequested.current) return
    renameRequested.current = true
    setDraftName(project.name)
    setRenaming(true)
    onInitialRenameConsumed?.()
  }, [project?.id, projectId, initialRename, onInitialRenameConsumed])

  useEffect(() => {
    if (!sessionId || loading || sessions.some(item => item.id === sessionId)) return
    let alive = true
    void researchApi.listSessions(projectId).then(items => { if (alive) setSessions(items) }).catch(() => undefined)
    return () => { alive = false }
  }, [projectId, sessionId, loading])


  // 切到别的会话时先用列表标题占位，正文加载后会由 SessionView 上报更准确
  // 的标题；列表后续的 running 更新不覆盖它。
  useEffect(() => {
    setSessionTitle(
      sessions.find((item) => item.id === sessionId)?.title ?? null,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // 保留最近一次的项目快照，切回文献库/阅读页再回来时不必重新等接口。
  useEffect(() => {
    if (loading || !project) return
    writeProjectCache(projectId, { project, files, sessions, artifacts })
  }, [projectId, loading, project, files, sessions, artifacts])

  useEffect(() => {
    if (!renaming) return
    const input = renameRef.current
    if (input) {
      input.focus()
      input.select()
    }
  }, [renaming])

  useEffect(() => {
    tourBus.emit('project:tab-changed', { tab })
  }, [tab])

  useEffect(() => {
    if (!sessionMenu) return
    const close = (event: MouseEvent) => {
      if (!(event.target as Element).closest('.project-tree-menu')) {
        setSessionMenu(null)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSessionMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [sessionMenu])

  useEffect(() => {
    if (!railOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRailOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [railOpen])

  // 同一项目内再次从首页发起时，props 会给出新的首条消息。
  useEffect(() => {
    if (initialText) { setPendingText(initialText); setPendingMeta(initialMeta) }
  }, [initialText, initialMeta])

  // 刚创建的项目先让用户选择工作文件夹，取消则继续用项目默认文件夹。
  useEffect(() => {
    if (!initialRename || !project || project.rootPath || autoWorkspacePrompted.current === project.id) return
    autoWorkspacePrompted.current = project.id
    void pickWorkspaceFolder()
  }, [initialRename, project?.id, project?.rootPath])

  // agent 写产物不会触发前端刷新；切回「文件」时重新拉一次。
  const refreshArtifacts = useCallback(async () => {
    try {
      const [nextFiles, nextArtifacts] = await Promise.all([
        researchApi.listFiles(projectId),
        researchApi.listArtifacts(projectId),
      ])
      setFiles(nextFiles)
      setArtifacts(nextArtifacts.items)
      setArtifactsRoot(nextArtifacts.root)
    } catch {
      // 刷新失败保留旧列表即可，不打断用户。
    }
  }, [projectId])

  const showPane = useCallback((pane: WorkspaceTab, refreshMetadata = true) => {
    setPaneTabs(prev => prev.includes(pane) ? prev : [...prev, pane])
    setActivePane(pane)
    setTab(pane === 'files' ? 'files' : 'sessions')
    if (refreshMetadata && ((pane === 'files' && fileScope === 'library') || pane === 'task' || pane === 'sources')) {
      void refreshArtifacts()
    }
  }, [refreshArtifacts, fileScope])

  useEffect(() => {
    if (fileScope === 'library') void refreshArtifacts()
  }, [fileScope, refreshArtifacts])

  const collapsePane = () => {
    setActivePane(null)
    setPaneMaximized(false)
    setTab('sessions')
  }
  const clearPreview = useCallback(() => {
    setPreviewState({ documents: [], activeId: null })
  }, [])
  const openDocument = useCallback((document: PreviewDocument) => {
    setPreviewState(state => {
      const existing = state.documents.find(item => item.id === document.id ||
        (!!document.localPath && item.localPath === document.localPath))
      if (!existing) return { documents: [...state.documents, document], activeId: document.id }
      return { documents: state.documents.map(item => item.id === existing.id ? { ...item, ...document, id: existing.id } : item), activeId: existing.id }
    })
    showPane('preview')
  }, [showPane])
  const selectPreviewDocument = (id: string) => {
    setPreviewState(state => state.documents.some(document => document.id === id) ? { ...state, activeId: id } : state)
  }
  const closePaneTab = (pane: WorkspaceTab) => {
    const remaining = paneTabs.filter(item => item !== pane)
    setPaneTabs(remaining)
    if (pane === 'preview') clearPreview()
    if (pane === 'agents') setSubagentView(null)
    if (activePane === pane) {
      const next = remaining.at(-1) ?? null
      setActivePane(next)
      setTab(next === 'files' ? 'files' : 'sessions')
      if (!next) setPaneMaximized(false)
    }
  }

  const closePreviewDocument = (id: string) => {
    if (previewState.documents.length === 1 && previewState.documents[0]?.id === id) {
      closePaneTab('preview')
      return
    }
    setPreviewState(state => removePreviewDocuments(state, document => document.id === id))
  }
  const openFileTarget = useCallback((target: OpenFileTarget) => {
    if (target.kind === 'artifact') {
      const name = nameWithSuffix(target.title || previewBasename(target.path), target.path)
      openDocument({ id: 'artifact:' + target.artifactId, artifactId: target.artifactId, name,
        path: target.path, url: researchApi.artifactContentUrl(projectId, target.artifactId), size: 0,
        mime: /[.][a-z0-9]+$/i.test(name) ? undefined : 'text/markdown' })
    } else {
      const path = normalizePreviewPath(target.path)
      openDocument({ id: 'local:' + path, localPath: path, name: previewBasename(path), path,
        size: 0, url: researchApi.projectExplorerFileUrl(projectId, path) })
    }
  }, [openDocument, projectId])
  const openSubagent = useCallback((address: SubagentAddressView) => {
    setSubagentView(address)
    showPane('agents')
  }, [showPane])
  const selectArtifact = (artifact: ArtifactSummary) => {
    const name = nameWithSuffix(artifact.title, artifact.path)
    openDocument({ id: 'artifact:' + artifact.id, artifactId: artifact.id, name, path: artifact.path,
      url: researchApi.artifactContentUrl(projectId, artifact.id), size: 0,
      mime: /[.][a-z0-9]+$/i.test(name) ? undefined : 'text/markdown' })
  }
  const selectFile = (file: ProjectFile) => {
    setSelectedFiles([])
    setRailOpen(false)
    if (file.kind === 'artifact') {
      const artifact = artifacts.find(item => item.id === file.refId)
      if (artifact) selectArtifact(artifact)
      return
    }
    openDocument({ id: 'file:' + file.id, managedId: file.id, localPath: normalizePreviewPath(file.path),
      name: file.name, path: file.path, url: researchApi.fileContentUrl(projectId, file.id), size: file.size, mime: file.mime })
  }

  const selectedSession = sessions.find((item) => item.id === sessionId) ?? null
  const currentSnapshot = workspaceSnapshot?.sessionId === sessionId ? workspaceSnapshot : null
  useEffect(() => { setSubagentView(null) }, [sessionId])


  // 产物与文件项存放在不同表里，这里合并成一棵树，保证资源管理器里都能看到。
  const artifactItems: ProjectFile[] =
    artifacts.length === 0
      ? []
      : [
          {
            id: ARTIFACT_FOLDER_ID,
            parentId: null,
            kind: 'folder',
            name: '产物',
            path: '',
            absolute: artifactsRoot,
            mime: '',
            size: 0,
            refId: null,
            meta: { readOnly: true, defaultOpen: true },
            addedAt: 0,
          },
          ...artifacts.map((artifact) =>
            withSuffix({
              id: artifactNodeId(artifact.id),
              parentId: ARTIFACT_FOLDER_ID,
              kind: 'artifact' as const,
              name: artifact.title,
              path: artifact.path,
              absolute: artifact.absolute,
              mime: '',
              size: 0,
              refId: artifact.id,
              meta: { readOnly: true, artifactKind: artifact.kind },
              addedAt: artifact.createdAt,
            }),
          ),
        ]
  const treeItems =
    artifactItems.length > 0
      ? [...files.map(withSuffix), ...artifactItems]
      : files.map(withSuffix)

  const workspaceLabel = (() => {
    const root = (project?.rootPath || '').replace(/[\\/]+$/, '')
    return root.split(/[\\/]/).filter(Boolean).pop() || project?.name || ''
  })()

  const back = () => onBack(project?.kind ?? 'research')

  const commitName = async () => {
    if (!project) {
      setRenaming(false)
      return
    }
    const name = draftName.trim() || '新项目'
    setRenaming(false)
    if (name === project.name) return
    try {
      const updated = await researchApi.renameProject(project.id, name)
      setProject(updated)
      setDraftName(updated.name)
      notifyWorkspace()
    } catch (renameError) {
      setError(errorText(renameError))
    }
  }

  const archive = async () => {
    if (!project) return
    setMenuOpen(false)
    try {
      await researchApi.archiveProject(project.id)
      dropProjectCache(project.id)
      notifyWorkspace()
      onBack(project.kind)
    } catch (archiveError) {
      setError(errorText(archiveError))
    }
  }

  const purge = async () => {
    if (!project) return
    setMenuOpen(false)
    const ok = window.confirm(
      `删除项目「${project.name}」？\n\n` +
        '该项目下的所有文件、会话和产物都会被永久删除，无法恢复。',
    )
    if (!ok) return
    try {
      await researchApi.purgeProject(project.id)
      dropProjectCache(project.id)
      notifyWorkspace()
      onBack(project.kind)
    } catch (purgeError) {
      setError(errorText(purgeError))
    }
  }

  const openComposer = () => {
    setSubagentView(null)
    onSelectSession(null)
    setTab('sessions')
    setRailOpen(false)
  }

  const applyRoot = async (path: string, request: number) => {
    if (path === project?.rootPath) return
    const updated = await researchApi.setProjectRoot(projectId, path)
    if (!workspacePickerMounted.current || request !== workspacePickerRequest.current) return
    setProject(updated)
    clearPreview()
    setActiveFolderId(null)
    setFileScope('workspace')
    showPane('files', false)
    // The PATCH already returned the new project metadata. No full file or
    // sidebar history re-fetch is required just to change a directory pointer.
    notifyWorkspace(updated)
  }

  /** 本机浏览器与桌面端都使用操作系统的文件夹选择窗口。 */
  const pickWorkspaceFolder = async () => {
    if (pickingWorkspace) return
    const request = ++workspacePickerRequest.current
    setError(null)
    setPickingWorkspace(true)
    try {
      const picked = await pickNativeFolder(project?.rootPath || '', '选择工作文件夹')
      if (workspacePickerMounted.current && request === workspacePickerRequest.current && picked) {
        await applyRoot(picked, request)
      }
    } catch (pickError) {
      if (workspacePickerMounted.current && request === workspacePickerRequest.current) setError(errorText(pickError))
    } finally {
      if (workspacePickerMounted.current && request === workspacePickerRequest.current) setPickingWorkspace(false)
    }
  }

  const openLocalFile = (entry: FsEntry) => {
    setRailOpen(false)
    const path = normalizePreviewPath(entry.path)
    openDocument({ id: 'local:' + path,
      localPath: path, name: entry.name, path, url: researchApi.projectExplorerFileUrl(projectId, path),
      mime: entry.mime, size: entry.size })
  }
  const updateLocalPreviewPath = (old: string, replacement?: string) => {
    const before = normalizePreviewPath(old)
    const after = replacement && normalizePreviewPath(replacement)
    const matches = (document: PreviewDocument) => document.localPath === before || document.localPath?.startsWith(before + '/')
    setPreviewState(state => {
      if (!after) return removePreviewDocuments(state, document => !!matches(document))
      return { ...state, documents: state.documents.map(document => {
        if (!matches(document) || !document.localPath) return document
        const path = after + document.localPath.slice(before.length)
        return { ...document, path, localPath: path, name: previewBasename(path), url: researchApi.projectExplorerFileUrl(projectId, path) }
      }) }
    })
  }

  const send = async (text: string, meta?: SendMeta) => {
    const value = text.trim()
    if (!value || sending) return
    setSending(true)
    try {
      const session = await researchApi.createSession(
        projectId,
        value.slice(0, 40),
      )
      registerSession(session)
      setPendingText(value)
      setPendingMeta(meta)
      onSelectSession(session.id)
    } catch (sendError) {
      setError(errorText(sendError))
    } finally {
      setSending(false)
    }
  }

  const registerSession = useCallback((session: SessionSummary) => {
    setSessions(prev => [session, ...prev.filter(item => item.id !== session.id)])
    notifyWorkspace()
  }, [notifyWorkspace])

  const updateSessionById = useCallback(
    (id: string, patch: { title?: string; running?: boolean }) => {
      setSessions(prev => prev.map(item => item.id === id ? {
        ...item,
        title: patch.title ?? item.title,
        running: patch.running ?? item.running,
        status: patch.running === undefined ? item.status : patch.running ? 'running' : 'idle',
        updatedAt: patch.running === undefined || patch.running === item.running ? item.updatedAt : Math.floor(Date.now() / 1000),
      } : item))
      notifyWorkspace()
    },
    [notifyWorkspace],
  )
  const updateSessionMeta = useCallback((patch: { title?: string; running?: boolean }) => {
    if (sessionId) updateSessionById(sessionId, patch)
  }, [sessionId, updateSessionById])
  const appendFiles = useCallback((items: ProjectFile[]) => {
    setFiles(prev => [...prev, ...items.filter(item => !prev.some(existing => existing.id === item.id))])
  }, [])

  const startFolder = () => {
    setFolderParent(activeFolderId)
    setFolderName('')
    setTab('files')
  }

  const createFolder = async () => {
    const name = folderName.trim()
    if (!name) return
    try {
      const folder = await researchApi.createFolder(
        projectId,
        name,
        folderParent ?? null,
      )
      setFiles((prev) => [...prev, folder])
      setFolderParent(undefined)
      setFolderName('')
      setActiveFolderId(folder.id)
    } catch (folderError) {
      setError(errorText(folderError))
    }
  }

  const upload = async (list: FileList | null) => {
    if (!list || list.length === 0) return
    setUploading(true)
    try {
      const uploaded: ProjectFile[] = []
      for (const file of Array.from(list)) {
        uploaded.push(
          await researchApi.uploadFile(projectId, file, activeFolderId),
        )
      }
      setFiles((prev) => [...prev, ...uploaded])
    } catch (uploadError) {
      setError(errorText(uploadError))
    } finally {
      setUploading(false)
    }
  }

  const uploadFolder = async (list: FileList | null) => {
    if (!list || list.length === 0) return
    setUploading(true)
    try {
      const entries = Array.from(list).map((file) => ({
        file,
        path:
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
          file.name,
      }))
      const result = await researchApi.uploadFolder(
        projectId,
        entries,
        activeFolderId,
      )
      applyItems(result.items)
      setTab('files')
      if (result.errors.length) {
        setError(`部分文件没有导入：${result.errors.join('；')}`)
      }
    } catch (uploadError) {
      setError(errorText(uploadError))
    } finally {
      setUploading(false)
    }
  }

  const applyItems = (next: ProjectFile[]) => {
    setFiles(next)
    setPreviewState(state => {
      const updated = removePreviewDocuments(state, document => !!document.managedId && !next.some(item => item.id === document.managedId))
      return { ...updated, documents: updated.documents.map(document => {
        if (!document.managedId) return document
        const item = next.find(file => file.id === document.managedId)
        if (!item) return document
        const file = withSuffix(item)
        return { ...document, name: file.name, path: file.path, localPath: normalizePreviewPath(file.path),
          url: researchApi.fileContentUrl(projectId, file.id), mime: file.mime, size: file.size }
      }) }
    })
    setActiveFolderId((prev) =>
      prev && next.some((item) => item.id === prev) ? prev : null,
    )
    setSelectedFiles((prev) =>
      prev.filter((id) => next.some((item) => item.id === id)),
    )
  }

  const renameFile = async (item: ProjectFile, name: string) => {
    try {
      applyItems(await researchApi.renameItem(projectId, item.id, name))
    } catch (renameError) {
      setError(errorText(renameError))
    }
  }

  const moveFile = async (item: ProjectFile, parentId: string | null) => {
    try {
      if (item.kind === 'artifact') {
        if (!item.refId) return
        applyItems(
          await researchApi.moveArtifact(projectId, item.refId, parentId),
        )
        setArtifacts((prev) => prev.filter((entry) => entry.id !== item.refId))
        setPreviewState(state => removePreviewDocuments(state, document => document.artifactId === item.refId))
        return
      }
      applyItems(await researchApi.moveItem(projectId, item.id, parentId))
    } catch (moveError) {
      setError(errorText(moveError))
    }
  }

  const copyFile = async (item: ProjectFile, parentId: string | null) => {
    try {
      if (item.kind === 'artifact') {
        if (!item.refId) return
        applyItems(
          await researchApi.copyArtifact(projectId, item.refId, parentId),
        )
        return
      }
      applyItems(await researchApi.copyItem(projectId, item.id, parentId))
    } catch (copyError) {
      setError(errorText(copyError))
    }
  }

  const deleteFile = async (item: ProjectFile) => {
    if (item.kind === 'artifact') {
      if (!item.refId) return
      if (!window.confirm(`确定删除产物「${item.name}」？文件会被删除，无法恢复。`)) {
        return
      }
      try {
        await researchApi.deleteArtifact(projectId, item.refId)
        setArtifacts((prev) => prev.filter((entry) => entry.id !== item.refId))
        setPreviewState(state => removePreviewDocuments(state, document => document.artifactId === item.refId))
      } catch (deleteError) {
        setError(errorText(deleteError))
      }
      return
    }
    const what = item.kind === 'folder' ? '文件夹及其中的所有文件' : '文件'
    if (!window.confirm(`确定删除${what}「${item.name}」？删除后无法恢复。`)) return
    try {
      applyItems(await researchApi.deleteItem(projectId, item.id))
    } catch (deleteError) {
      setError(errorText(deleteError))
    }
  }

  const addToLibrary = async (item: ProjectFile) => {
    try {
      const result = await researchApi.addItemToLibrary(projectId, item.id)
      window.alert(result.already ? '这篇论文已经在文献库里了。' : '已加入文献库。')
    } catch (libraryError) {
      setError(errorText(libraryError))
    }
  }

  const deleteSelected = async () => {
    if (selectedFiles.length === 0) return
    if (
      !window.confirm(
        `确定删除选中的 ${selectedFiles.length} 项？\n\n文件夹里的文件会一起删除，删除后无法恢复。`,
      )
    ) {
      return
    }
    let next = files
    try {
      for (const id of selectedFiles) {
        next = await researchApi.deleteItem(projectId, id)
      }
    } catch (deleteError) {
      setError(errorText(deleteError))
    } finally {
      applyItems(next)
      setSelectedFiles([])
    }
  }

  const copyPath = async (item: ProjectFile) => {
    // 普通文件/文件夹用后端解析出的绝对路径；虚拟节点在磁盘上没有独立目录时
    // 才退回相对路径，避免把「资料/a.pdf」这种片段写进剪贴板。
    const value = item.absolute || item.path || item.name
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value)
      } else {
        const area = document.createElement('textarea')
        area.value = value
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
    } catch {
      setError('复制路径失败，请检查剪贴板权限后重试。')
    }
  }

  const openSession = (session: SessionSummary) => {
    setSubagentView(null)
    setRailOpen(false)
    onSelectSession(session.id)
  }

  const startSessionRename = (session: SessionSummary) => {
    setSessionMenu(null)
    setSessionRenaming(session.id)
    setSessionDraft(session.title)
  }

  const commitSessionRename = async (session: SessionSummary) => {
    const title = sessionDraft.trim()
    setSessionRenaming(null)
    if (!title || title === session.title) return
    try {
      const updated = await researchApi.renameSession(session.id, title)
      setSessions((prev) =>
        prev.map((item) => (item.id === session.id ? updated : item)),
      )
      if (session.id === sessionId) setSessionTitle(updated.title)
      notifyWorkspace()
    } catch (renameError) {
      setError(errorText(renameError))
    }
  }

  const deleteSession = async (session: SessionSummary) => {
    setSessionMenu(null)
    if (
      !window.confirm(
        `确定删除会话「${session.title}」？\n\n该会话的对话记录会被删除，无法恢复。`,
      )
    ) {
      return
    }
    try {
      await researchApi.deleteSession(session.id)
      setSessions((prev) => prev.filter((item) => item.id !== session.id))
      if (session.id === sessionId) onSelectSession(null)
      notifyWorkspace()
    } catch (deleteError) {
      setError(errorText(deleteError))
    }
  }

  const copySessionValue = (value: string) => {
    void navigator.clipboard?.writeText(value)
  }

  const toggleSelected = (id: string) => {
    setSelectedFiles((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  useEffect(() => {
    try {
      localStorage.setItem(RAIL_STORAGE_KEY, String(railWidth))
    } catch {
      /* 隐私模式等场景下只保留本次会话内的宽度 */
    }
  }, [railWidth])

  const beginRailResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    resizeStart.current = { x: event.clientX, width: railWidth }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* 合成事件或指针已失效时仍靠 pointermove 更新 */
    }
    document.body.classList.add('is-resizing-rail')
  }

  const moveRailResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = resizeStart.current
    if (!start) return
    setRailWidth(clampRail(start.width + event.clientX - start.x))
  }

  const endRailResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizeStart.current) return
    resizeStart.current = null
    document.body.classList.remove('is-resizing-rail')
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已释放 */
    }
  }

  const nudgeRail = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const delta = event.key === 'ArrowLeft' ? -16 : 16
      setRailWidth((width) => clampRail(width + delta))
    } else if (event.key === 'Home') {
      event.preventDefault()
      setRailWidth(RAIL_DEFAULT)
    }
  }

  // 右侧预览栏宽度持久化 + 拖拽（右栏在会话右侧，向左拖变宽）。
  useEffect(() => {
    try {
      localStorage.setItem(PANE_STORAGE_KEY, String(paneWidth))
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }, [paneWidth])

  const emptyKind: ProjectKind = project?.kind ?? 'research'

  const treeScopeActions = (event: ReactMouseEvent<HTMLButtonElement>, scope?: 'workspace' | 'library') => {
    event.currentTarget.closest('details')?.removeAttribute('open')
    if (scope) setFileScope(scope)
    else void pickWorkspaceFolder()
  }
  const scopeMenu = <>
    <button type="button" onClick={event => treeScopeActions(event, fileScope === 'workspace' ? 'library' : 'workspace')}><IconFolder />{fileScope === 'workspace' ? '项目资料' : '工作目录'}</button>
    <button type="button" disabled={pickingWorkspace} onClick={event => treeScopeActions(event)}><IconFolder />{project?.rootPath ? '更改工作目录' : '打开本地目录'}</button>
  </>
  const renderFiles = (compact = false) => (
    <div className="project-file-panel workspace-file-panel">
      {!compact && <div className="workspace-files-head">
        <div className="workspace-file-scope" role="group" aria-label="文件范围">
          <button type="button" aria-pressed={fileScope === 'library'} onClick={() => setFileScope('library')}>项目资料</button>
          <button type="button" aria-pressed={fileScope === 'workspace'} onClick={() => setFileScope('workspace')}>工作目录</button>
        </div>
        <button className="workspace-small-button" disabled={pickingWorkspace} onClick={() => void pickWorkspaceFolder()} title={project?.rootPath ? '更改本地工作目录' : '打开本地工作目录'}>
          <IconFolder />{project?.rootPath ? '更改目录' : '打开目录'}
        </button>
      </div>}
      {fileScope === 'workspace' ? (
        <WorkspaceFileTree key={`${projectId}:${project?.rootPath || ''}`} projectId={projectId} rootPath={project?.rootPath || ''}
          activeFile={activePreview?.localPath ?? null} onOpenFile={openLocalFile} onError={setError}
          compact={compact} projectName={project?.name} toolbarActions={compact ? scopeMenu : undefined} onFileChanged={updateLocalPreviewPath} />
      ) : (
        <>
          {compact && <div className="workspace-tree-compact-menu"><strong className="workspace-tree-root">项目资料</strong><details className="workspace-tree-more-menu"><summary aria-label="目录操作" title="目录操作">⋯</summary><div>{scopeMenu}</div></details></div>}
          {folderParent !== undefined && <form className="project-folder-form" onSubmit={event => { event.preventDefault(); void createFolder() }}>
            <input autoFocus value={folderName} placeholder="文件夹名称" onChange={event => setFolderName(event.target.value)}
              onKeyDown={event => { if (event.key === 'Escape') setFolderParent(undefined) }} />
            <button type="submit">确定</button>
          </form>}
          {uploading && <p className="project-rail-empty">正在上传…</p>}
          <ProjectFileTree items={treeItems} activeFolderId={activeFolderId}
            activeFileId={activePreview?.managedId ?? (activePreview?.artifactId ? artifactNodeId(activePreview.artifactId) : null)} selectedFiles={selectedFiles}
            onFolder={folder => { setSelectedFiles([]); if (folder.id !== ARTIFACT_FOLDER_ID) setActiveFolderId(folder.id) }}
            onFile={selectFile} onRefresh={() => void refreshArtifacts()} onUpload={() => uploadRef.current?.click()}
            onUploadFolder={() => folderRef.current?.click()} onCreateFolder={startFolder}
            onRename={renameFile} onDelete={item => void deleteFile(item)} onMove={moveFile} onCopy={copyFile}
            onCopyPath={copyPath} onAddToLibrary={item => void addToLibrary(item)} onMultiSelect={toggleSelected}
            onDeleteSelected={() => void deleteSelected()} />
        </>
      )}
    </div>
  )

  const renderPreview = () => activePreview ? (
    <div className="workspace-preview-shell">
      <WorkspacePreviewHeader name={activePreview.name} path={activePreview.path} url={activePreview.url} mime={activePreview.mime}
        projectId={projectId} target={activePreview.artifactId ? { kind: 'artifact', value: activePreview.artifactId }
          : activePreview.managedId ? { kind: 'item', value: activePreview.managedId }
          : { kind: 'path', value: activePreview.localPath || activePreview.path }}
        treeOpen={previewTreeOpen} onToggleTree={() => setPreviewTreeOpen(value => !value)} />
      <div className="workspace-preview-with-tree" data-tree-open={previewTreeOpen}>
        <section className="workspace-preview-document">
          <LocalFilePreview key={activePreview.id + ':' + activePreview.url} url={activePreview.url} file={activePreview}
            onClose={() => closePreviewDocument(activePreview.id)} hideHeader />
        </section>
        {previewTreeOpen && <aside className="workspace-preview-tree" aria-label="预览文件树">{renderFiles(true)}</aside>}
      </div>
    </div>
  ) : <WorkspaceEmpty icon={<IconFileText />} title="没有打开的文件" description="从文件面板或会话中的文件引用打开预览。" />

  const renderPane = (pane: WorkspaceTab) => {
    if (pane === 'files') return renderFiles()
    if (pane === 'preview') return renderPreview()
    if (pane === 'task') return <WorkspaceTaskPanel project={project} session={selectedSession} snapshot={currentSnapshot}
      fileCount={files.filter(item => item.kind !== 'folder').length} artifacts={artifacts} onOpenArtifact={selectArtifact} onOpenFiles={() => showPane('files')} />
    if (pane === 'sources') return <WorkspaceSourcesPanel snapshot={currentSnapshot} papers={files.filter(item => item.kind === 'paper' || /\.pdf$/i.test(item.name)).map(withSuffix)} onOpenFile={selectFile} />
    if (pane === 'chat') return <WorkspaceSideChat projectId={projectId} mainSessionId={sessionId} sessions={sessions} kind={emptyKind} newChatRequest={sideChatRequest}
      workspaceName={workspaceLabel || undefined} onPickWorkspace={() => void pickWorkspaceFolder()} onCreated={registerSession}
      onSessionMeta={updateSessionById} onFilesUploaded={appendFiles} onOpenSettings={() => setSettingsOpen(true)}
      onOpenFile={openFileTarget} onOpenSubagent={openSubagent} />
    if (subagentView) return <SubagentSessionView key={`sub:${subagentView.childSessionId}`} address={subagentView} projectId={projectId} onBack={() => setSubagentView(null)} onOpenFile={openFileTarget} />
    if (selectedSession) return <SubagentPanel key={selectedSession.id} parentSessionId={selectedSession.id}
      embedded open={activePane === 'agents'} onClose={collapsePane} onOpenSubagent={openSubagent} />
    return <WorkspaceEmpty icon={<IconChat />} title="暂无子代理" description="先开始一段研究会话；实际派生出来的子代理会显示在这里。" />
  }

  const projectActions = (
    <div className={"project-head-actions" + (embedded ? " project-rail-actions" : "")}>
          <button className="icon-btn" title="项目操作" aria-label="项目操作" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}>···</button>
          {menuOpen && <div className="project-menu">
            <button onClick={() => { setMenuOpen(false); setDraftName(project?.name ?? ''); setRenaming(true) }}>重命名项目</button>
            <button disabled={pickingWorkspace} onClick={() => { setMenuOpen(false); void pickWorkspaceFolder() }}>设置工作目录</button>
            <button onClick={() => void archive()}>归档项目</button>
            <button className="is-danger" onClick={() => void purge()}>删除项目</button>
          </div>}
        </div>
  )

  return (
    <div className="project-page" data-embedded={embedded}
      style={{ '--project-rail-width': `${railWidth}px` } as CSSProperties}>
      {!embedded && <header className="project-head">
        {!embedded && <button className="project-back" onClick={back} title="返回"><IconBack />返回</button>}
        {renaming ? (
          <input ref={renameRef} className="project-title-input" value={draftName} maxLength={80}
            onChange={event => setDraftName(event.target.value)} onBlur={() => void commitName()}
            onKeyDown={event => {
              if (event.key === 'Enter') void commitName()
              if (event.key === 'Escape') { setDraftName(project?.name ?? ''); setRenaming(false) }
            }} />
        ) : (
          <button className="project-title" onClick={() => setRenaming(true)} title={project?.name || '点击重命名'}>
            {project?.name ?? '新项目'}
          </button>
        )}
        {!embedded && <button className="icon-btn project-rail-toggle" title="会话" aria-label="会话" aria-expanded={railOpen}
          onClick={() => setRailOpen(open => !open)}><IconChat /></button>}
        {selectedSession && sessionTitle && sessionTitle !== project?.name && <div className="project-head-session">
          {selectedSession.running && <i className="project-running" />}
          <span className="project-head-title" title={sessionTitle}>{sessionTitle}</span>
        </div>}
        {projectActions}
      </header>}
      {embedded && renaming && <div className="project-rename-backdrop" onClick={() => setRenaming(false)}>
        <form className="project-rename-dialog" role="dialog" aria-modal="true" aria-label="重命名项目"
          onClick={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); void commitName() }}
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setRenaming(false) } }}>
          <label htmlFor="embedded-project-name">重命名项目</label>
          <input id="embedded-project-name" ref={renameRef} className="project-title-input" value={draftName} maxLength={80}
            onChange={event => setDraftName(event.target.value)} />
          <div><button type="button" className="btn" onClick={() => setRenaming(false)}>取消</button>
            <button type="submit" className="btn primary">保存</button></div>
        </form>
      </div>}
      {error && <div className="project-error"><span>{error}</span><button aria-label="关闭错误提示" onClick={() => setError(null)}><IconClose /></button></div>}
      <input ref={uploadRef} type="file" multiple hidden onChange={event => { void upload(event.target.files); event.target.value = '' }} />
      <input ref={folderRef} type="file" multiple hidden onChange={event => { void uploadFolder(event.target.files); event.target.value = '' }} />
      <div className="project-body">
        {!embedded && <>
          {railOpen && <button className="project-rail-scrim" aria-label="关闭会话" onClick={() => setRailOpen(false)} />}
          <aside className="project-rail" data-open={railOpen}>
            <div className="project-rail-head"><div className="project-rail-tabs"><button data-active="true">会话</button></div>
              <div className="project-rail-actions"><button className="icon-btn" title="新建会话" aria-label="新建会话" onClick={openComposer}><IconPlus /></button></div>
            </div>
            <>
              <div className="project-session-list">
              {sessions.length === 0 ? (
                <p className="project-rail-empty">还没有会话</p>
              ) : (
                sessions.map((session) => (
                  <div
                    key={session.id}
                    className="project-session-row"
                    role="button"
                    tabIndex={0}
                    data-active={session.id === sessionId}
                    onClick={() => openSession(session)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') openSession(session)
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      setSessionMenu({
                        session,
                        x: event.clientX,
                        y: event.clientY,
                      })
                    }}
                  >
                    {sessionRenaming === session.id ? (
                      <input
                        autoFocus
                        className="project-session-input"
                        value={sessionDraft}
                        maxLength={80}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => setSessionDraft(event.target.value)}
                        onBlur={() => void commitSessionRename(session)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            event.currentTarget.blur()
                          }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            setSessionRenaming(null)
                          }
                        }}
                      />
                    ) : (
                      <span className="project-session-name">{session.title}</span>
                    )}
                    <em>{relativeTime(session.updatedAt)}</em>
                    {session.running && <i className="project-running" />}
                    <button
                      type="button"
                      className="project-tree-more"
                      title="会话操作：重命名、复制、删除"
                      aria-label={`${session.title} 的会话操作`}
                      onClick={(event) => {
                        event.stopPropagation()
                        const rect = event.currentTarget.getBoundingClientRect()
                        setSessionMenu({
                          session,
                          x: rect.right - 4,
                          y: rect.bottom + 2,
                        })
                      }}
                    >
                      ⋯
                    </button>
                  </div>
                ))
              )}
            </div>
            {sessionMenu && (
              <div
                className="project-tree-menu"
                style={{
                  left: Math.min(
                    sessionMenu.x,
                    Math.max(8, window.innerWidth - 184),
                  ),
                  top: Math.min(
                    sessionMenu.y,
                    Math.max(8, window.innerHeight - 240),
                  ),
                }}
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => {
                    openSession(sessionMenu.session)
                    setSessionMenu(null)
                  }}
                >
                  <IconChat />
                  打开会话
                </button>
                <NativeWorkspaceEntry sessionId={sessionMenu.session.id} onClose={() => setSessionMenu(null)} onError={setError} />
                <button
                  type="button"
                  onClick={() => startSessionRename(sessionMenu.session)}
                >
                  <IconEdit />
                  重命名
                </button>
                <div className="project-tree-menu-sep" />
                <button
                  type="button"
                  onClick={() => {
                    copySessionValue(sessionMenu.session.title)
                    setSessionMenu(null)
                  }}
                >
                  <IconCopy />
                  复制名称
                </button>
                <button
                  type="button"
                  onClick={() => {
                    copySessionValue(sessionMenu.session.id)
                    setSessionMenu(null)
                  }}
                >
                  <IconCopy />
                  复制会话 ID
                </button>
                <div className="project-tree-menu-sep" />
                <button
                  type="button"
                  className="is-danger"
                  onClick={() => void deleteSession(sessionMenu.session)}
                >
                  <IconTrash />
                  删除
                </button>
              </div>
            )}
          </>
                    <div
          className="project-rail-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整文件与会话栏宽度"
          title="拖动调整宽度，双击复位"
          aria-valuemin={RAIL_MIN}
          aria-valuemax={RAIL_MAX}
          aria-valuenow={railWidth}
          tabIndex={0}
          onPointerDown={beginRailResize}
          onPointerMove={moveRailResize}
          onPointerUp={endRailResize}
          onPointerCancel={endRailResize}
          onDoubleClick={() => setRailWidth(RAIL_DEFAULT)}
          onKeyDown={nudgeRail}
        />

          </aside>
        </>}
        <section className="project-main">
          <ProjectWorkspaceDock active={activePane} tabs={paneTabs} previewTabs={previewState.documents} activePreviewId={previewState.activeId} onSelectPreview={selectPreviewDocument} onClosePreview={closePreviewDocument} paneWidth={paneWidth} maximized={paneMaximized}
            onToggle={pane => activePane === pane ? collapsePane() : showPane(pane)}
            onSelect={showPane} onCloseTab={closePaneTab} onCollapse={collapsePane} onNewChat={() => setSideChatRequest(value => value + 1)}
            onMaximize={() => setPaneMaximized(value => !value)} onWidth={setPaneWidth} renderPanel={renderPane} projectActions={embedded ? projectActions : undefined}>
            {loading ? <div className="project-loading">正在加载项目…</div> : selectedSession ? (
              <SessionView key={selectedSession.id} session={selectedSession} initialText={pendingText} initialMeta={pendingMeta}
                onInitialTextConsumed={() => { setPendingText(null); setPendingMeta(undefined); onInitialTextConsumed?.() }}
                onMeta={updateSessionMeta} onTitle={setSessionTitle} kind={emptyKind}
                onOpenSettings={() => setSettingsOpen(true)} workspaceName={workspaceLabel || undefined}
                onPickWorkspace={() => void pickWorkspaceFolder()} onFilesUploaded={appendFiles}
                onOpenFile={openFileTarget} onOpenSubagent={openSubagent}
                hideSubagentToggle onWorkspaceSnapshot={setWorkspaceSnapshot} />
            ) : (
              <WorkspaceWelcome kind={emptyKind} onShortcut={example => setDraftSeed({ key: Date.now(), text: example.text })}>
                <Composer autoFocus variant="home" running={false} submitting={sending} kind={emptyKind} projectId={projectId} seed={draftSeed ?? undefined}
                  hint={sending ? '正在创建会话…' : undefined}
                  onUploaded={file => appendFiles([file])} onSend={(text, meta) => void send(text, meta)} onStop={() => undefined}
                  onOpenSettings={() => setSettingsOpen(true)} workspaceName={workspaceLabel || undefined} onPickWorkspace={() => void pickWorkspaceFolder()} />
              </WorkspaceWelcome>
            )}
          </ProjectWorkspaceDock>
        </section>
      </div>
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  )
}
