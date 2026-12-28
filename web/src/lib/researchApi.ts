/** 研究项目 / 文件树 / 会话索引 API 客户端。 */

import type { AgentEvent, PermissionPreset } from './researchTypes'

export type { PermissionPreset } from './researchTypes'

export type ProjectKind = 'research' | 'review'

export interface ProjectSummary {
  id: string
  kind: ProjectKind
  name: string
  description: string
  archived: boolean
  /** 用户选择的本地工作文件夹；为空表示用项目自己的文件夹。 */
  rootPath: string
  createdAt: number
  updatedAt: number
  sessionCount: number
  running: boolean
}

export interface FsEntry {
  name: string
  /** 本机浏览时是绝对路径，项目浏览时是相对路径。 */
  path: string
  absolute?: string
  isDir: boolean
  size: number
  modifiedAt: number
  kind: 'folder' | 'file'
  mime?: string
}

export interface FsListing {
  path: string
  parent: string | null
  items: FsEntry[]
}

export interface ProjectListing {
  root: string
  path: string
  parent: string
  items: FsEntry[]
  offset?: number
  total?: number
  nextOffset?: number | null
  revision?: string
}

export interface ProjectExplorerOptions {
  offset?: number
  limit?: number
  q?: string
  revision?: string
  signal?: AbortSignal
}

export interface ProjectFile {
  id: string
  parentId: string | null
  kind: 'folder' | 'file' | 'paper' | 'note' | 'artifact'
  name: string
  path: string
  /** 电脑上可直接使用的绝对路径；后端无法解析时为空串。 */
  absolute?: string
  mime: string
  size: number
  refId: string | null
  meta: Record<string, unknown>
  addedAt: number
}

export interface ArtifactSummary {
  id: string
  projectId: string
  sessionId: string | null
  kind: string
  title: string
  path: string
  /** 产物文件的绝对路径。 */
  absolute?: string
  version: number
  createdAt: number
  meta: Record<string, unknown>
}

export interface ArtifactListing {
  items: ArtifactSummary[]
  /** 产物目录的绝对路径。 */
  root: string
}

export interface SessionSummary {
  id: string
  projectId: string
  title: string
  status: string
  model: string
  createdAt: number
  updatedAt: number
  lastTurnAt: number | null
  running: boolean
}

/** 父会话派生的子代理；id 就是子代理子会话 id，可直接订阅其事件。 */
export interface SessionSubagent {
  id: string
  mode: 'one-shot' | 'continuable' | string
  label: string
  activity: 'active' | 'inactive' | string
  hasChildren: boolean
  status: string
}

export type ReviewTemplateSource = 'default' | 'builtin' | 'upload' | 'paper'

export interface ReviewTemplateFigure {
  label: string
  caption: string
  page: number
  section: string
  type?: string
  purpose?: string
  context?: string
}

export interface ReviewTemplateSectionStat {
  title: string
  page: number
  pages: number
  chars: number
  figures: number
  tables: number
  images?: number
}

export interface ReviewTemplateStyleRow {
  term: string
  count: number
  per10k: number
}

export interface ReviewTemplateStyle {
  citationStyle: string
  sentenceUnit: string
  avgSentenceLength: number
  longSentenceRatio: number
  avgParagraphLength: number
  firstPersonPer10k: number
  connectives: ReviewTemplateStyleRow[]
  hedges: ReviewTemplateStyleRow[]
}

export interface ReviewTemplateFormat {
  pageSize?: string
  columns?: number
  bodyFontSize?: number
  titleFontSize?: number
  marginsMm?: Record<string, number>
  headingStyle?: string
  headingExample?: string
  captionSeparator?: string
  abstract?: boolean
  keywords?: boolean
  referenceHeading?: string
  citationStyle?: string
}

export interface ReviewTemplateGuide {
  paperId?: string
  title?: string
  sections?: string[]
  figures?: ReviewTemplateFigure[]
  tables?: ReviewTemplateFigure[]
  sectionStats?: ReviewTemplateSectionStat[]
  style?: ReviewTemplateStyle
  format?: ReviewTemplateFormat
  notes?: string[]
  markdown?: string
}

export type ReviewTemplateKind = 'paper' | 'review' | ''

export interface ReviewTemplateOutlineItem {
  title: string
  required?: boolean
  words?: string
  points: string[]
  checks: string[]
}

export interface ReviewTemplateOption {
  id: string
  name: string
  source: ReviewTemplateSource
  description: string
  sections: string[]
  kind?: ReviewTemplateKind
  outline?: ReviewTemplateOutlineItem[]
  guide?: ReviewTemplateGuide
}

export interface ReviewTemplateDetail extends ReviewTemplateOption {
  markdown: string
  error: string
}

export interface ReviewTemplatePaper {
  id: string
  title: string
  authors: string
  year: string | number
  pages: number
  status: string
  isReview: boolean
}

export interface ReviewTemplateState {
  selected: string
  templates: ReviewTemplateOption[]
  selectedDetail: ReviewTemplateDetail
  library: ReviewTemplatePaper[]
  uploaded?: ReviewTemplateOption
}

export interface PptTemplateItem {
  id: string
  name: string
  description: string
  source: 'builtin' | 'upload'
  size: number
  selected: boolean
}

export interface PptTemplateState {
  selected: string
  items: PptTemplateItem[]
}

export type ResearchMode = 'standard' | 'deep'
export type WorkspaceScope = 'workspace' | 'readonly'

export interface SendMeta {
  mode: ResearchMode
  scope: WorkspaceScope
  permission?: PermissionPreset
  sideChat?: boolean
  contextSessionId?: string
}

export interface ResearchCommand {
  name: string
  description: string
  input?: { hint: string }
}

export interface MessageRef {
  kind: 'file' | 'paper'
  name: string
  path?: string
  paperId?: string
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      (data as { detail?: string }).detail || `请求失败（HTTP ${res.status}）`,
    )
  }
  return data as T
}

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export type LocalOpenTarget = { kind: 'path' | 'item' | 'artifact'; value: string }
export interface LocalOpenApp { id: string; name: string; recommended: boolean; iconDataUrl?: string }
export interface LocalOpenOptions {
  apps: LocalOpenApp[]
  defaultAvailable: boolean
  defaultApp?: { name: string; iconDataUrl?: string }
  pickerAvailable: boolean
  platform: string
}

export const researchApi = {
  listOpenWith(projectId: string, target: LocalOpenTarget): Promise<LocalOpenOptions> {
    const query = new URLSearchParams(target)
    return jsonFetch(`/api/research/projects/${encodeURIComponent(projectId)}/open-with?${query}`)
  },
  openWith(projectId: string, target: LocalOpenTarget, appId: string): Promise<{ ok: boolean; cancelled: boolean }> {
    return jsonFetch(`/api/research/projects/${encodeURIComponent(projectId)}/open-with`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Paperead-Local-Action': 'open-with' },
      body: JSON.stringify({ ...target, appId }),
    })
  },

  async listProjects(kind?: ProjectKind): Promise<ProjectSummary[]> {
    const data = await jsonFetch<{ items: ProjectSummary[] }>(
      kind ? `/api/research/projects?kind=${kind}` : '/api/research/projects',
    )
    return data.items
  },

  createProject(
    kind: ProjectKind,
    name?: string,
    rootPath?: string,
  ): Promise<ProjectSummary> {
    return jsonFetch<ProjectSummary>(
      '/api/research/projects',
      json('POST', { kind, name: name ?? '', rootPath: rootPath ?? '' }),
    )
  },

  setProjectRoot(projectId: string, path: string): Promise<ProjectSummary> {
    return jsonFetch<ProjectSummary>(
      `/api/research/projects/${projectId}/root`,
      json('PATCH', { path }),
    )
  },

  pickNativeFolder(path = ''): Promise<{ path: string | null; cancelled: boolean }> {
    return jsonFetch('/api/research/fs/pick-folder', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Paperead-Local-Action': 'pick-folder',
      },
      body: JSON.stringify({ path }),
    })
  },

  browseFs(path = ''): Promise<FsListing> {
    return jsonFetch<FsListing>(
      `/api/research/fs/list?path=${encodeURIComponent(path)}`,
    )
  },

  async fsRoots(): Promise<FsEntry[]> {
    const data = await jsonFetch<{ items: FsEntry[] }>('/api/research/fs/roots')
    return data.items
  },

  checkFsFolder(path: string): Promise<{ path: string }> {
    return jsonFetch(`/api/research/fs/check?path=${encodeURIComponent(path)}`)
  },

  projectExplorer(projectId: string, path = '', options: ProjectExplorerOptions = {}): Promise<ProjectListing> {
    const query = new URLSearchParams({ path })
    if (options.offset !== undefined) query.set('offset', String(options.offset))
    if (options.limit !== undefined) query.set('limit', String(options.limit))
    if (options.q) query.set('q', options.q)
    if (options.revision) query.set('revision', options.revision)
    return jsonFetch<ProjectListing>(
      `/api/research/projects/${projectId}/explorer?${query}`,
      { signal: options.signal },
    )
  },

  projectExplorerFileUrl(projectId: string, path: string): string {
    return `/api/research/projects/${projectId}/explorer/file?path=${encodeURIComponent(path)}`
  },

  renameExplorerItem(
    projectId: string,
    path: string,
    name: string,
  ): Promise<{ path: string }> {
    return jsonFetch<{ path: string }>(
      `/api/research/projects/${projectId}/explorer`,
      json('PATCH', { path, name }),
    )
  },

  transferExplorerItem(
    projectId: string,
    path: string,
    target: string,
    mode: 'copy' | 'move',
  ): Promise<{ path: string }> {
    return jsonFetch<{ path: string }>(
      `/api/research/projects/${projectId}/explorer/transfer`,
      json('POST', { path, target, mode }),
    )
  },

  async deleteExplorerItem(projectId: string, path: string): Promise<void> {
    await jsonFetch(
      `/api/research/projects/${projectId}/explorer?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    )
  },

  getProject(projectId: string): Promise<ProjectSummary> {
    return jsonFetch<ProjectSummary>(`/api/research/projects/${projectId}`)
  },

  renameProject(projectId: string, name: string): Promise<ProjectSummary> {
    return jsonFetch<ProjectSummary>(
      `/api/research/projects/${projectId}`,
      json('PATCH', { name }),
    )
  },

  archiveProject(projectId: string): Promise<ProjectSummary> {
    return jsonFetch<ProjectSummary>(`/api/research/projects/${projectId}`, {
      method: 'DELETE',
    })
  },

  /** 永久删除项目及其全部文件、会话和产物。 */
  async purgeProject(projectId: string): Promise<void> {
    await jsonFetch(`/api/research/projects/${projectId}/purge`, {
      method: 'DELETE',
    })
  },

  async listFiles(projectId: string): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/files`,
    )
    return data.items
  },

  createFolder(
    projectId: string,
    name: string,
    parentId: string | null,
  ): Promise<ProjectFile> {
    return jsonFetch<ProjectFile>(
      `/api/research/projects/${projectId}/folders`,
      json('POST', { name, parentId }),
    )
  },

  async uploadFile(
    projectId: string,
    file: File,
    parentId: string | null,
  ): Promise<ProjectFile> {
    const form = new FormData()
    form.append('file', file)
    if (parentId) form.append('parentId', parentId)
    return jsonFetch<ProjectFile>(`/api/research/projects/${projectId}/files`, {
      method: 'POST',
      body: form,
    })
  },

  /**
   * 导入用户自己的文件夹：paths 与 entries 一一对应，
   * 后端会按 `/` 拆分并保留子目录结构。
   */
  async uploadFolder(
    projectId: string,
    entries: { file: File; path: string }[],
    parentId: string | null,
  ): Promise<{ items: ProjectFile[]; added: number; errors: string[] }> {
    const form = new FormData()
    entries.forEach((entry) => form.append('files', entry.file))
    form.append('paths', JSON.stringify(entries.map((entry) => entry.path)))
    if (parentId) form.append('parentId', parentId)
    return jsonFetch(`/api/research/projects/${projectId}/folder`, {
      method: 'POST',
      body: form,
    })
  },

  fileContentUrl(projectId: string, itemId: string): string {
    return `/api/research/projects/${projectId}/files/${itemId}/content`
  },

  async renameItem(
    projectId: string,
    itemId: string,
    name: string,
  ): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/items/${itemId}`,
      json('PATCH', { name }),
    )
    return data.items
  },

  async moveItem(
    projectId: string,
    itemId: string,
    parentId: string | null,
  ): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/items/${itemId}`,
      json('PATCH', { parentId }),
    )
    return data.items
  },

  async copyItem(
    projectId: string,
    itemId: string,
    parentId: string | null,
  ): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/items/${itemId}/copy`,
      json('POST', { parentId }),
    )
    return data.items
  },

  async deleteItem(projectId: string, itemId: string): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/items/${itemId}`,
      { method: 'DELETE' },
    )
    return data.items
  },

  addItemToLibrary(
    projectId: string,
    itemId: string,
  ): Promise<{ ok: boolean; already: boolean; paperId: string }> {
    return jsonFetch<{ ok: boolean; already: boolean; paperId: string }>(
      `/api/research/projects/${projectId}/items/${itemId}/to-library`,
      { method: 'POST' },
    )
  },

  async listArtifacts(projectId: string): Promise<ArtifactListing> {
    return jsonFetch<ArtifactListing>(
      `/api/research/projects/${projectId}/artifacts`,
    )
  },

  async copyArtifact(
    projectId: string,
    artifactId: string,
    parentId: string | null,
  ): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/artifacts/${artifactId}/copy`,
      json('POST', { parentId }),
    )
    return data.items
  },

  async moveArtifact(
    projectId: string,
    artifactId: string,
    parentId: string | null,
  ): Promise<ProjectFile[]> {
    const data = await jsonFetch<{ items: ProjectFile[] }>(
      `/api/research/projects/${projectId}/artifacts/${artifactId}/move`,
      json('POST', { parentId }),
    )
    return data.items
  },

  async deleteArtifact(projectId: string, artifactId: string): Promise<void> {
    await jsonFetch(
      `/api/research/projects/${projectId}/artifacts/${artifactId}`,
      { method: 'DELETE' },
    )
  },

  artifactContentUrl(projectId: string, artifactId: string): string {
    return `/api/research/projects/${projectId}/artifacts/${artifactId}/content`
  },

  searchSessions(q: string, signal?: AbortSignal): Promise<{ items: (SessionSummary & { snippet: string })[]; fullText: boolean }> {
    return jsonFetch('/api/research/session-search?' + new URLSearchParams({ q }), { signal })
  },
  async listSessions(projectId: string): Promise<SessionSummary[]> {
    const data = await jsonFetch<{ items: SessionSummary[] }>(
      `/api/research/projects/${projectId}/sessions`,
    )
    return data.items
  },

  createSession(projectId: string, title?: string): Promise<SessionSummary> {
    return jsonFetch<SessionSummary>(
      `/api/research/projects/${projectId}/sessions`,
      json('POST', { title: title ?? '' }),
    )
  },

  renameSession(sessionId: string, title: string): Promise<SessionSummary> {
    return jsonFetch<SessionSummary>(
      `/api/research/sessions/${sessionId}`,
      json('PATCH', { title }),
    )
  },

  async deleteSession(sessionId: string): Promise<void> {
    await jsonFetch(`/api/research/sessions/${sessionId}`, { method: 'DELETE' })
  },

  async sendMessage(
    sessionId: string,
    text: string,
    meta?: SendMeta,
  ): Promise<void> {
    await jsonFetch<{ ok: boolean }>(
      `/api/research/sessions/${sessionId}/messages`,
      json('POST', {
        text,
        mode: meta?.mode ?? 'standard',
        scope: meta?.scope ?? 'workspace',
        ...(meta?.sideChat ? { sideChat: true, contextSessionId: meta.contextSessionId } : {}),
      }),
    )
  },

  async listCommands(sessionId: string): Promise<ResearchCommand[]> {
    const data = await jsonFetch<{ items: ResearchCommand[] }>(
      `/api/research/sessions/${sessionId}/commands`,
    )
    return data.items
  },

  async listSubagents(sessionId: string): Promise<SessionSubagent[]> {
    const data = await jsonFetch<{ subagents: SessionSubagent[] }>(
      `/api/research/sessions/${sessionId}/subagents`,
    )
    return Array.isArray(data.subagents) ? data.subagents : []
  },

  runCommand(
    sessionId: string,
    line: string,
  ): Promise<{ ok: boolean; event: AgentEvent }> {
    return jsonFetch<{ ok: boolean; event: AgentEvent }>(
      `/api/research/sessions/${sessionId}/commands`,
      json('POST', { line }),
    )
  },

  async cancelSession(sessionId: string): Promise<void> {
    await jsonFetch<{ ok: boolean }>(
      `/api/research/sessions/${sessionId}/cancel`,
      { method: 'POST' },
    )
  },

  async respondApproval(
    sessionId: string,
    requestId: string,
    outcome: 'allowed-once' | 'rejected',
  ): Promise<void> {
    await jsonFetch<{ ok: boolean }>(
      `/api/research/sessions/${sessionId}/approvals/${encodeURIComponent(requestId)}`,
      json('POST', { outcome }),
    )
  },

  /** 停止一个子代理的当前轮次（子代理不落产品库，直接透传 agent）。 */
  async cancelSubagent(subagentId: string): Promise<void> {
    await jsonFetch<{ ok: boolean }>(
      `/api/research/subagents/${encodeURIComponent(subagentId)}/cancel`,
      { method: 'POST' },
    )
  },

  /** 把用户对子代理一次权限申请的答复送回 agent。 */
  async respondSubagentApproval(
    subagentId: string,
    requestId: string,
    outcome: 'allowed-once' | 'rejected',
  ): Promise<void> {
    await jsonFetch<{ ok: boolean }>(
      `/api/research/subagents/${encodeURIComponent(subagentId)}/approvals/${encodeURIComponent(requestId)}`,
      json('POST', { outcome }),
    )
  },

  getReviewTemplate(): Promise<ReviewTemplateState> {
    return jsonFetch<ReviewTemplateState>('/api/research/review-templates')
  },

  selectReviewTemplate(id: string): Promise<ReviewTemplateState> {
    return jsonFetch<ReviewTemplateState>(
      '/api/research/review-templates/select',
      json('POST', { id }),
    )
  },

  async uploadReviewTemplate(file: File): Promise<ReviewTemplateState> {
    const form = new FormData()
    form.append('file', file)
    return jsonFetch<ReviewTemplateState>('/api/research/review-templates/upload', {
      method: 'POST',
      body: form,
    })
  },

  deleteReviewTemplateUpload(name: string): Promise<ReviewTemplateState> {
    return jsonFetch<ReviewTemplateState>(
      `/api/research/review-templates/uploads/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    )
  },

  getPptTemplates(): Promise<PptTemplateState> {
    return jsonFetch<PptTemplateState>('/api/research/ppt-templates')
  },

  selectPptTemplate(id: string): Promise<PptTemplateState> {
    return jsonFetch<PptTemplateState>(
      '/api/research/ppt-templates/select',
      json('POST', { id }),
    )
  },

  async uploadPptTemplate(file: File): Promise<PptTemplateState> {
    const form = new FormData()
    form.append('file', file)
    return jsonFetch<PptTemplateState>('/api/research/ppt-templates/upload', {
      method: 'POST',
      body: form,
    })
  },

  deletePptTemplate(name: string): Promise<PptTemplateState> {
    return jsonFetch<PptTemplateState>(
      `/api/research/ppt-templates/uploads/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    )
  },

  previewReviewTemplatePaper(
    paperId: string,
    refresh = false,
  ): Promise<ReviewTemplateOption & { error: string }> {
    const suffix = refresh ? '?refresh=true' : ''
    return jsonFetch<ReviewTemplateOption & { error: string }>(
      `/api/research/review-templates/paper/${encodeURIComponent(paperId)}${suffix}`,
    )
  },
}

export function relativeTime(seconds: number | null | undefined): string {
  if (!seconds) return ''
  const delta = Math.max(0, Math.floor(Date.now() / 1000) - seconds)
  if (delta < 60) return '刚刚'
  if (delta < 3600) return `${Math.floor(delta / 60)} 分钟前`
  if (delta < 86400) return `${Math.floor(delta / 3600)} 小时前`
  if (delta < 86400 * 2) return '昨天'
  if (delta < 86400 * 30) return `${Math.floor(delta / 86400)} 天前`
  const date = new Date(seconds * 1000)
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

export function formatSize(bytes: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
