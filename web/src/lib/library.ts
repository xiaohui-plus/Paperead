/** 文献库 API 客户端。后端没启动时自动回落到内置示例。 */

import { mediaUrl, isMobileShell } from './mobile'
import { isLocalPdf, readLocalPdfState, addLocalAnnotation, updateLocalAnnotation, deleteLocalAnnotation, saveLocalPdfProgress } from './localPdfState'

export type PaperStatus = 'uploaded' | 'parsing' | 'ready' | 'failed'

export interface PaperRow {
  id: string
  title: string
  authors: string
  filename: string
  pages: number
  size: number
  created_at: number
  status: PaperStatus
  error: string
  translated: number
  blocks: number
  thumb_url: string | null
  file_url: string
  folder_id?: string | null
  /** 读到哪里：百分比 0–100、块 id、页码；没读过时为空 */
  read_pct?: number
  read_block?: string
  read_page?: number
  read_at?: number
  annotation_count?: number
  /** 本机离线副本：下载到手机的论文，或从 StoryReader 导入的书 */
  offline?: boolean
  local_cover_revision?: number
  local_source?: 'paper' | 'storyreader' | 'markdown'
}

export interface Folder {
  id: string
  name: string
  created_at: number
  paper_count: number
}

export interface LLMConfigPayload {
  base_url: string
  api_key: string
  model: string
}

/** 带状态码与业务 code 的接口错误；翻译入口靠 code 区分「引擎未就绪」。 */
export class ApiError extends Error {
  status: number
  code: string

  constructor(message: string, status: number, code = '') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiError(
      (data as any).detail || `HTTP ${res.status}`,
      res.status,
      res.headers.get('X-Translation-Code') || '',
    )
  }
  return data as T
}

export async function listPapers(signal?:AbortSignal): Promise<PaperRow[]> {
  const data = await jsonFetch<{ papers: PaperRow[] }>('/api/papers',{signal})
  return data.papers.map((paper) => ({
    ...paper,
    thumb_url: paper.thumb_url ? mediaUrl(paper.thumb_url) : null,
    file_url: mediaUrl(paper.file_url),
  }))
}

export async function listFolders(signal?:AbortSignal): Promise<Folder[]> {
  const data = await jsonFetch<{ folders: Folder[] }>('/api/folders',{signal})
  return data.folders
}

export async function createFolder(name: string): Promise<Folder> {
  return jsonFetch('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function renameFolder(id: string, name: string): Promise<Folder> {
  return jsonFetch(`/api/folders/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function deleteFolder(
  id: string,
): Promise<{ ok: boolean; moved: number }> {
  return jsonFetch(`/api/folders/${id}`, { method: 'DELETE' })
}

export async function movePaperToFolder(
  paperId: string,
  folderId: string | null,
): Promise<PaperRow> {
  return jsonFetch(`/api/papers/${paperId}/folder`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder_id: folderId }),
  })
}

export async function uploadPapers(
  files: File[],
  folderId: string | null = null,
  vision?: LLMConfigPayload | null,
): Promise<{ added: PaperRow[]; failed: { filename: string; error: string }[] }> {
  const fd = new FormData()
  files.forEach((f) => fd.append('files', f))
  if (folderId) fd.append('folder_id', folderId)
  if (vision) fd.append('vision_config', JSON.stringify(vision))
  return jsonFetch('/api/papers/upload', { method: 'POST', body: fd })
}

/** Convert using the connected computer without adding a server library row. */
export async function convertDocxToPdf(file: File): Promise<File> {
  const fd = new FormData()
  fd.append('file', file)
  const response = await fetch('/api/papers/convert-docx', { method: 'POST', body: fd })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new ApiError(error.detail || 'DOCX 转换失败', response.status)
  }
  if (!response.headers.get('content-type')?.includes('application/pdf')) {
    throw new Error('电脑端没有返回有效 PDF，请更新电脑端 Paperead')
  }
  const blob = await response.blob()
  return new File([blob], file.name.replace(/\.docx$/i, '.pdf'), { type: 'application/pdf' })
}

/** 桌面壳拖入的是本地路径：直接让后端从磁盘导入，避免大文件再走 multipart。 */
export async function importPaperByPath(
  path: string,
  folderId: string | null = null,
  vision?: LLMConfigPayload | null,
): Promise<{ added: PaperRow[]; failed: { filename: string; error: string }[] }> {
  return jsonFetch('/api/papers/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, folder_id: folderId, vision_config: vision ?? null }),
  })
}

export async function deletePaper(id: string): Promise<void> {
  await jsonFetch(`/api/papers/${id}`, { method: 'DELETE' })
}

export async function reparsePaper(
  id: string,
  vision?: LLMConfigPayload | null,
): Promise<void> {
  await jsonFetch(`/api/papers/${id}/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vision_config: vision ?? null }),
  })
}

export interface FormulaRecognizeResult {
  total: number
  recognized: number
  failed: number
  items: { block_id: string; latex: string }[]
}

/** 给已有论文补齐公式 LaTeX：不重新解析版面，只识别公式裁图并回写 blocks。 */
export async function recognizePaperFormulas(
  id: string,
  config: LLMConfigPayload,
  force = false,
): Promise<FormulaRecognizeResult> {
  return jsonFetch(`/api/papers/${id}/formulas/recognize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, force }),
  })
}


export interface TextTranslation {
  ok: boolean
  translation: string
  target_lang: string
  target_name: string
}

/** 划词翻译：只翻选中的一小段文字，不写回论文。 */
export async function translateText(
  text: string,
  config: LLMConfigPayload,
  targetLang = 'zh-Hans',
): Promise<TextTranslation> {
  return jsonFetch<TextTranslation>('/api/translate/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, config, target_lang: targetLang }),
  })
}

/** 逐条读取 SSE `data:` 事件；翻译与问答共用。 */
async function readSSE<T>(res: Response, onEvent: (event: T) => void): Promise<void> {
  const reader = res.body?.getReader()
  if (!reader) throw new Error('无法读取响应流')

  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let sep = buffer.indexOf('\n\n')
    while (sep >= 0) {
      const chunk = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data:')) continue
        try {
          onEvent(JSON.parse(line.slice(5).trim()) as T)
        } catch {
          // 半行/坏行直接忽略
        }
      }
      sep = buffer.indexOf('\n\n')
    }
  }
}

/**
 * 按页流式翻译：服务端每翻完一段推一条 `block` 事件，前端逐段渲染。
 * 首段通常 2–3 秒出现，不用等整页翻完。
 */
export type TranslationBlockStatus = 'done' | 'pending' | 'failed' | 'skipped'

export interface TranslationBlockState {
  id: string
  page: number
  status: TranslationBlockStatus
  /** skipped / failed 的原因码 */
  reason?: string
  code?: string
  message?: string
}

export interface TranslationPageReport {
  page: number
  eligible: number
  translated: number
  failed: number
  coverage: number
}

export interface TranslationFailure {
  block_id: string
  page: number
  code: string
  message: string
  attempts: number
}

export interface TranslationReport {
  paper_id: string
  lang: string
  parse_hash: string
  status: 'succeeded' | 'partial' | 'failed' | 'blocked'
  started_at: number
  finished_at: number
  elapsed_ms: number
  total: number
  translated: number
  new_translated: number
  failed: number
  skipped: number
  pending: number
  coverage: number
  excluded: Record<string, number>
  failures: TranslationFailure[]
  pages: TranslationPageReport[]
  usage: Record<string, number>
}

/** 可译清单：前端判断 pending / 失败 / 跳过都以它为准。 */
export interface TranslationManifest {
  paper_id: string
  lang: string
  parse_hash: string
  page_count: number
  blocks_total: number
  eligible_total: number
  eligible_ids: string[]
  translated: number
  failed: number
  pending: number
  skipped: number
  coverage: number
  status_counts: Record<string, number>
  excluded: Record<string, number>
  blocks: TranslationBlockState[]
  report?: TranslationReport | null
}

export interface TranslateEvent {
  type: 'start' | 'block' | 'done' | 'error' | 'reset' | 'highlights'
  block?: Record<string, unknown>
  page?: number
  total?: number
  translated?: number
  /** 本次实际新翻完的块数 */
  new?: number
  failed?: number
  skipped?: number
  eligible?: number
  coverage?: number
  status?: string
  /** error 事件的稳定错误码（auth / rate_limit / network…） */
  code?: string
  /** error 事件的原始异常摘要，仅供排查，不直接展示给用户 */
  detail?: string
  report?: TranslationReport
  pages?: number[] | null
  message?: string
  /** reset 事件带上新的目标语言 */
  target_lang?: string
  /** highlights 事件带上这一页自动提取的研究重点 */
  highlights?: ReadingHighlight[]
}

export type TranslationJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelled'

/** 服务端持久化任务：HTTP 断开后仍继续，重连时用 since 游标补块。 */
export interface TranslationJob {
  job_id: string
  paper_id: string
  lang: string
  status: TranslationJobStatus
  pages: number[] | null
  total: number
  done: number
  failed: number
  skipped: number
  pending: number
  eligible: number
  current_page: number
  /** 外部翻译引擎的阶段（parse / translate / typeset / save / done） */
  stage?: string
  /** 引擎阶段内已完成的数量（如已翻译段落数） */
  stage_done?: number
  /** 引擎阶段内的总数；translate 阶段即整篇段落数 */
  stage_total?: number
  coverage: number
  created_at: number
  updated_at: number
  started_at: number
  finished_at: number
  error: { code: string; message: string } | null
  report: TranslationReport | null
  resume_available: boolean
  concurrency: number
  next_cursor: number
  blocks: Record<string, unknown>[]
}

export async function startTranslationJob(
  id: string,
  config: LLMConfigPayload,
  pages: number[],
  targetLang = 'zh-Hans',
  autoHighlights = true,
  resumeJobId?: string,
  blockIds?: string[],
  rebuildPdf = false,
): Promise<TranslationJob> {
  return jsonFetch(`/api/papers/${encodeURIComponent(id)}/translation/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      config,
      pages,
      target_lang: targetLang,
      auto_highlights: autoHighlights,
      resume_job_id: resumeJobId,
      block_ids: blockIds,
      rebuild_pdf: rebuildPdf,
    }),
  })
}

export async function getTranslationJob(
  id: string,
  jobId: string,
  since = 0,
  signal?: AbortSignal,
): Promise<TranslationJob> {
  return jsonFetch(
    `/api/papers/${encodeURIComponent(id)}/translation/jobs/${encodeURIComponent(jobId)}?since=${since}`,
    { signal, cache: 'no-store' },
  )
}

export async function getActiveTranslationJob(
  id: string,
  lang = 'zh-Hans',
): Promise<TranslationJob | null> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(id)}/translation/jobs/active?lang=${encodeURIComponent(lang)}`,
  )
  if (res.status === 404) return null
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as any).detail || `HTTP ${res.status}`)
  return data as TranslationJob
}

export async function resumeTranslationJob(
  id: string,
  jobId: string,
  config: LLMConfigPayload,
): Promise<TranslationJob> {
  return jsonFetch(
    `/api/papers/${encodeURIComponent(id)}/translation/jobs/${encodeURIComponent(jobId)}/resume`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config }),
    },
  )
}

export async function cancelTranslationJob(
  id: string,
  jobId: string,
): Promise<TranslationJob> {
  return jsonFetch(
    `/api/papers/${encodeURIComponent(id)}/translation/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: 'POST' },
  )
}

export async function fetchTranslationManifest(
  id: string,
  lang = 'zh-Hans',
): Promise<TranslationManifest> {
  return jsonFetch(
    `/api/papers/${encodeURIComponent(id)}/translation/manifest?lang=${encodeURIComponent(lang)}`,
  )
}

export async function fetchTranslationReport(
  id: string,
  lang = 'zh-Hans',
): Promise<TranslationReport | null> {
  const res = await fetch(
    `/api/papers/${encodeURIComponent(id)}/translation/report?lang=${encodeURIComponent(lang)}`,
  )
  if (res.status === 404) return null
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as any).detail || `HTTP ${res.status}`)
  return data as TranslationReport
}

/** 翻译前探活：一次最小调用，把 Key / 地址 / 网络问题在长任务前暴露出来。 */
export async function probeModel(
  config: LLMConfigPayload,
): Promise<{ ok: boolean; ms: number; reply: string }> {
  return jsonFetch('/api/ping', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config }),
  })
}

export async function translateStream(
  id: string,
  config: LLMConfigPayload,
  pages: number[],
  onEvent: (e: TranslateEvent) => void,
  signal?: AbortSignal,
  targetLang = 'zh-Hans',
  autoHighlights = true,
  blockIds?: string[],
): Promise<void> {
  const res = await fetch(`/api/papers/${id}/translate/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      config,
      pages,
      target_lang: targetLang,
      auto_highlights: autoHighlights,
      block_ids: blockIds,
    }),
    signal,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as any).detail || `HTTP ${res.status}`)
  }
  await readSSE<TranslateEvent>(res, onEvent)
}

// ── Zotero 导入 ─────────────────────────────────────────

export interface ZoteroStatus {
  ok: boolean
  status?: number
  version?: string
  data_dir?: string
  error?: string
}

export interface ZoteroCollection {
  key: string
  name: string
  items: number
}

export interface ZoteroItem {
  key: string
  title: string
  authors: string
  year: number | null
  item_type: string
  publication: string
  doi: string
  url: string
  date_added: string
  pdf: { key: string; filename: string } | null
  imported: boolean
  thumb_url?: string | null
}

export interface ZoteroPage {
  items: ZoteroItem[]
  total: number
  start: number
  limit: number
  has_more: boolean
}

export async function zoteroStatus(): Promise<ZoteroStatus> {
  return jsonFetch('/api/zotero/status')
}

export async function zoteroCollections(): Promise<ZoteroCollection[]> {
  const data = await jsonFetch<{ collections: ZoteroCollection[] }>(
    '/api/zotero/collections',
  )
  return data.collections
}

export async function zoteroItems(params: {
  collection?: string
  q?: string
  limit?: number
  start?: number
}): Promise<ZoteroPage> {
  const search = new URLSearchParams()
  if (params.collection) search.set('collection', params.collection)
  if (params.q) search.set('q', params.q)
  search.set('limit', String(params.limit ?? 50))
  search.set('start', String(params.start ?? 0))
  return jsonFetch<ZoteroPage>(`/api/zotero/items?${search.toString()}`)
}

export async function importZotero(
  keys: string[],
): Promise<{ imported: number; skipped: number; errors: string[]; papers: PaperRow[] }> {
  return jsonFetch('/api/zotero/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keys }),
  })
}

/** Zotero 条目的 PDF 原文地址：拉取前预览用，免 Key 直接读本机库。 */
export function zoteroPdfUrl(key: string): string {
  return mediaUrl(`/api/zotero/pdf?key=${encodeURIComponent(key)}`)
}

export interface ZoteroSyncResult {
  imported: number
  skipped: number
  scanned: number
  errors: string[]
  papers: PaperRow[]
}

/** 一键增量同步：把分类（或全部）里所有带 PDF 的条目导入，已在库中的自动跳过。 */
export async function syncZotero(collection = ''): Promise<ZoteroSyncResult> {
  return jsonFetch('/api/zotero/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collection }),
  })
}

export interface StorageInfo {
  path: string
  configured: boolean
  configured_path: string
  /** 新路径已保存、等待重启生效（迁移刚完成，不是路径失效） */
  pending?: boolean
  fallback: boolean
  writable: boolean
}

export async function getStorageInfo(): Promise<StorageInfo> {
  return jsonFetch('/api/storage')
}

export interface StorageRelocateResult {
  ok: boolean
  path: string
  previous: string
  files: number
  bytes: number
}

export type StorageRelocatePhase =
  | 'starting'
  | 'scanning'
  | 'copying'
  | 'finalizing'
  | 'done'
  | 'failed'

export interface StorageRelocateJob {
  job_id: string
  phase: StorageRelocatePhase
  target: string
  files_done: number
  files_total: number
  bytes_done: number
  bytes_total: number
  /** 扫描阶段已统计的文件/字节，复制阶段沿用最后一次结果 */
  files_scanned?: number
  bytes_scanned?: number
  /** 正在复制的文件（相对文献库根目录的路径） */
  current: string
  error: string
  elapsed: number
  /** 复制阶段耗时（不含扫描） */
  copy_elapsed?: number
  /** 复制阶段平均速度，字节/秒 */
  speed: number
  /** 最近两秒的实时速度，字节/秒 */
  instant_speed?: number
  /** 预计剩余秒数 */
  eta?: number
  result?: StorageRelocateResult
}

export const RELOCATE_ACTIVE_PHASES: StorageRelocatePhase[] = [
  'starting',
  'scanning',
  'copying',
  'finalizing',
]

/** 启动后台迁移；立即返回任务号，进度用 getRelocateStorageJob 轮询。 */
export async function startRelocateStorage(
  path: string,
): Promise<{ job_id: string; status: StorageRelocateJob }> {
  return jsonFetch('/api/storage/relocate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  })
}

export async function getRelocateStorageJob(jobId: string): Promise<StorageRelocateJob> {
  return jsonFetch(`/api/storage/relocate/${encodeURIComponent(jobId)}`)
}

/** 当前是否有正在进行的迁移；切换界面后重新挂载时用它恢复进度。 */
export async function getActiveRelocateJob(): Promise<StorageRelocateJob | null> {
  const data = await jsonFetch<{ job: StorageRelocateJob | null }>(
    '/api/storage/relocate/active',
  )
  return data.job ?? null
}

// ── Zotero Web API 双向同步 ─────────────────────────────

export interface ZoteroWebReport {
  ok?: boolean
  started_at: number
  finished_at: number
  added: number
  updated: number
  pushed: number
  pdf_uploaded: number
  pdf_downloaded: number
  collections_pulled: number
  collections_pushed: number
  membership_pushed: number
  membership_pulled: number
  remote_deleted: number
  skipped: number
  errors: string[]
}

export interface ZoteroWebStatus {
  configured: boolean
  api_key_masked: string
  user_id: string
  username: string
  auth: 'oauth' | '' | string
  can_write?: boolean
  library_type: 'user' | 'group'
  group_id: string
  last_sync: number
  last_report: ZoteroWebReport | null
}

export interface ZoteroOAuthInfo {
  configured: boolean
  callback: string
  pending: number
}

export interface ZoteroOAuthStatus {
  ok: boolean
  oauth: ZoteroOAuthInfo
  web: ZoteroWebStatus
}

/** 登录状态：OAuth 应用是否已配置 + 是否已经拿到 Key。 */
export async function getZoteroOAuthStatus(): Promise<ZoteroOAuthStatus> {
  return jsonFetch('/api/zotero/oauth/status')
}

/** 申请临时 token，返回需要在系统浏览器打开的 Zotero 授权地址。 */
export async function startZoteroOAuth(): Promise<{
  ok: boolean
  authorize_url: string
  callback: string
}> {
  return jsonFetch('/api/zotero/oauth/start', { method: 'POST' })
}

export async function disconnectZoteroOAuth(): Promise<{
  ok: boolean
  web: ZoteroWebStatus
}> {
  return jsonFetch('/api/zotero/oauth/disconnect', { method: 'POST' })
}

/** 登录后分页列出 Zotero 云端条目。 */
export async function zoteroWebItems(params: {
  q?: string
  limit?: number
  start?: number
  refresh?: boolean
}): Promise<ZoteroPage> {
  const search = new URLSearchParams()
  if (params.q) search.set('q', params.q)
  search.set('limit', String(params.limit ?? 100))
  search.set('start', String(params.start ?? 0))
  if (params.refresh) search.set('refresh', '1')
  return jsonFetch<ZoteroPage>(`/api/zotero/web/items?${search.toString()}`)
}

/** 勾选云端条目拉进文献库；``all`` 表示全部可拉取条目。 */
export async function pullZoteroWebItems(
  keys: string[],
  all = false,
): Promise<{ ok: boolean; imported: number; skipped: number; errors: string[]; papers: PaperRow[] }> {
  return jsonFetch('/api/zotero/web/pull', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keys, all }),
  })
}

/** 云端条目的 PDF 原文地址：登录后拉取前预览用。 */
export function zoteroWebPdfUrl(key: string): string {
  return mediaUrl(`/api/zotero/web/pdf?key=${encodeURIComponent(key)}`)
}

export interface ZoteroWebConfigPayload {
  api_key: string
  user_id: string
  library_type: 'user' | 'group'
  group_id: string
}

export async function getZoteroWebStatus(): Promise<ZoteroWebStatus> {
  return jsonFetch('/api/zotero/web')
}

export async function saveZoteroWebConfig(
  payload: ZoteroWebConfigPayload,
): Promise<ZoteroWebStatus & { username?: string }> {
  return jsonFetch('/api/zotero/web', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function testZoteroWeb(): Promise<{
  ok: boolean
  user_id: string
  username: string
  access?: Record<string, unknown>
}> {
  return jsonFetch('/api/zotero/web/test', { method: 'POST' })
}

export async function runZoteroWebSync(): Promise<ZoteroWebReport> {
  return jsonFetch('/api/zotero/web/sync', { method: 'POST' })
}

/** 只推送选中的本地论文（空数组表示全部），同时拉取远端更新。 */
export async function pushZoteroWeb(paperIds: string[]): Promise<ZoteroWebReport> {
  return jsonFetch('/api/zotero/web/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paper_ids: paperIds }),
  })
}

// ── 导读 ────────────────────────────────────────────────

export interface GuidePaper {
  index: number
  title: string
  year: number | null
  raw: string
}

export interface GuidePrereq {
  concept: string
  en: string
  why: string
  paper: GuidePaper
}

export interface GuideStep {
  kind: 'ref' | 'paper'
  title: string
  year?: number | null
  concept?: string
  minutes: number
  why?: string
  order?: string
  gain: string
}

export interface GuideGlossary {
  en: string
  zh: string
  kind: string
  explain: string
  where: string
}

export interface GuideOutline {
  section: string
  what: string
  focus: string
}

export interface GuideOverview {
  problem?: string
  approach?: string
  contributions?: string[]
  findings?: string[]
  limitations?: string[]
}

export interface Guide {
  version?: number
  status: string
  summary: string
  oneliner?: string
  domains: string[]
  difficulty: { stars?: number; minutes?: number; math?: string; terms?: string }
  overview?: GuideOverview
  glossary?: GuideGlossary[]
  outline?: GuideOutline[]
  questions?: string[]
  prereqs: GuidePrereq[]
  path: GuideStep[]
  concepts?: { name: string; en: string; kind: string }[]
  degraded?: boolean
}

export async function getGuide(id: string): Promise<Guide | null> {
  const res = await fetch(`/api/papers/${id}/guide`)
  if (res.status === 404) return null
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as any).detail || `HTTP ${res.status}`)
  return data as Guide
}

export async function makeGuide(
  id: string,
  config: LLMConfigPayload,
  refresh = false,
): Promise<Guide> {
  return jsonFetch(`/api/papers/${id}/guide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, refresh }),
  })
}

// ── 问答 ────────────────────────────────────────────────

export interface AskSource {
  type: 'paper' | 'ref' | 'web'
  label: string
  page?: number
  blockId?: string
  snippet?: string
  index?: number
  title?: string
  url?: string
  /** 网络来源的搜索引擎：tavily / bing / duckduckgo / openalex */
  engine?: string
}

/** 联网过程的结构化结果，用于告诉用户「搜了没有 / 搜到几条」。 */
export interface AskWebStatus {
  attempted: boolean
  coverage?: 'web' | 'public-knowledge'
  engines?: string[]
  engine?: string
  count: number
  /** deep：论文材料不足时额外抓过网页正文；search：只用了搜索摘要 */
  depth?: 'search' | 'deep'
  /** 实际抓取成功的正文篇数 */
  fetched?: number
  /** 论文档案已能回答、主动未联网 */
  skipped?: boolean
  /** 未联网原因 */
  reason?: string
  /** 本次联网要补的缺口（检索目的） */
  goal?: string
}

/** 工具卡片里的一条结果：论文段落可跳转，网页可打开外链。 */
export interface AskToolItem {
  label: string
  title?: string
  url?: string
  page?: number
  blockId?: string
  snippet?: string
  engine?: string
}

/** 与研究页 ToolCall 同构的阅读页工具调用，用于渲染 DSH 风格的工具卡片。 */
export interface AskToolCall {
  callId: string
  name: string
  status: 'running' | 'done' | 'error'
  input?: { query?: string; keywords?: string[] }
  summary?: string
  items?: AskToolItem[]
  error?: string
  meta?: {
    elapsedMs?: number
    count?: number
    hits?: number
    engines?: string[]
  }
  startedAt?: number
  endedAt?: number
}

export interface AskResult {
  answer: string
  sources: AskSource[]
  usedWeb: boolean
  webStatus?: AskWebStatus
  tools?: AskToolCall[]
  latency: number
}

export async function askPaper(
  id: string,
  config: LLMConfigPayload,
  question: string,
  web = true,
): Promise<AskResult> {
  return jsonFetch(`/api/papers/${id}/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, question, web }),
  })
}

export interface AskStreamEvent {
  type: 'status' | 'sources' | 'delta' | 'done' | 'error' | 'tool'
  stage?: string
  /** status 阶段是否开启联网 */
  web?: boolean
  sources?: AskSource[]
  usedWeb?: boolean
  webStatus?: AskWebStatus
  tools?: AskToolCall[]
  text?: string
  latency?: number
  message?: string
  /** tool 事件的增量字段：phase=start 表示开始，phase=end 表示结束 */
  phase?: 'start' | 'end'
  callId?: string
  name?: string
  status?: 'running' | 'done' | 'error'
  input?: { query?: string; keywords?: string[] }
  summary?: string
  items?: AskToolItem[]
  meta?: AskToolCall['meta']
  error?: string
  startedAt?: number
  endedAt?: number
}

/** 问答附件：上传到当前论文的附件目录，随问题一起发送。 */
export interface PaperAttachment {
  name: string
  size: number
  suffix: string
  url: string
  createdAt?: number
  /** 已抽取的文本字符数；0 表示只能按文件名参考（图片/扫描件等） */
  textChars?: number
}

export async function listPaperAttachments(
  id: string,
): Promise<PaperAttachment[]> {
  const res = await fetch(`/api/papers/${id}/attachments`)
  if (!res.ok) throw new Error(`读取附件失败（HTTP ${res.status}）`)
  const data = (await res.json()) as { items?: PaperAttachment[] }
  return (data.items ?? []).map((item) => ({ ...item, url: mediaUrl(item.url) }))
}

export async function deletePaperAttachment(
  id: string,
  name: string,
): Promise<void> {
  const res = await fetch(
    `/api/papers/${id}/attachments/${encodeURIComponent(name)}`,
    { method: 'DELETE' },
  )
  if (!res.ok) throw new Error(`删除附件失败（HTTP ${res.status}）`)
}

export async function uploadPaperAttachment(
  id: string,
  file: File,
): Promise<PaperAttachment> {
  const body = new FormData()
  body.append('file', file)
  const res = await fetch(`/api/papers/${id}/attachments`, {
    method: 'POST',
    body,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as any).detail || `上传失败（HTTP ${res.status}）`)
  }
  return res.json()
}

/**
 * 流式问答：`status`（检索中）→ `sources`（出处）→ `delta`×N → `done` / `error`。
 * 出错时已经收到的增量仍然有效，调用方保留即可。
 */
export async function askPaperStream(
  id: string,
  config: LLMConfigPayload,
  question: string,
  web: boolean,
  onEvent: (event: AskStreamEvent) => void,
  clientId?: string,
  signal?: AbortSignal,
  attachments: string[] = [],
  blockIds: string[] = [],
  quotes: {
    text: string
    page?: number
    blockId?: string
    source?: string
  }[] = [],
): Promise<void> {
  const res = await fetch(`/api/papers/${id}/ask/direct/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      config,
      question,
      web,
      direct_context:true,
      attachments,
      block_ids: blockIds,
      quotes: quotes.map((q) => ({
        text: q.text,
        page: q.page ?? null,
        block_id: q.blockId ?? null,
        source: q.source ?? '',
      })),
      ...(clientId ? { client_id: clientId } : {}),
    }),
    signal,
  })
  if (res.status === 404) throw new Error('电脑端尚未支持全文阅读问答，请更新电脑端后重试。')
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as any).detail || `HTTP ${res.status}`)
  }
  await readSSE<AskStreamEvent>(res, onEvent)
}

/** 后端按「一轮问答」给出的历史记录，用于刷新后恢复对话。 */
export interface ChatTurn {
  id: string
  question: string
  answer: string
  sources: AskSource[]
  usedWeb: boolean
  tools?: AskToolCall[]
  latency?: number
  at?: number
}

/** 分页读取历史对话：`before` 传上一页第一轮的 id，往前翻。 */
export async function getChat(
  id: string,
  before?: string,
  limit = 50,
): Promise<{ turns: ChatTurn[]; hasMore: boolean }> {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (before) qs.set('before', before)
  return jsonFetch<{ turns: ChatTurn[]; hasMore: boolean }>(
    `/api/papers/${id}/chat?${qs.toString()}`,
  )
}

// ── 思路来源图 ──────────────────────────────────────────

export interface LineageNode {
  id: number
  title: string
  year: number | null
  role: string
  roleLabel: string
  borrow: string
  improve: string
  evidence: string
  confidence?: 'high' | 'medium' | 'low' | string
  cites: number
  marker: string
}

export interface Lineage {
  version?: number
  self: { title: string; year: number | null }
  nodes: LineageNode[]
  edges: { from: number; to: string; relation: string; weight: number }[]
  yearRange: [number, number]
  stats?: {
    references: number
    uniqueCitations: number
    candidates: number
    kept?: number
    source: 'text' | 'superscript' | 'paren'
  }
}

export async function getLineage(id: string): Promise<Lineage | null> {
  const res = await fetch(`/api/papers/${id}/lineage`)
  if (res.status === 404) return null
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as any).detail || `HTTP ${res.status}`)
  return data as Lineage
}

export async function makeLineage(
  id: string,
  config: LLMConfigPayload,
  refresh = false,
): Promise<Lineage> {
  return jsonFetch(`/api/papers/${id}/lineage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, refresh }),
  })
}

/**
 * 后端同一篇论文只允许一个生成任务，重复请求会返回“正在生成中”。
 * 这时不要报错，轮询缓存接口等它落盘；超时返回 null。
 */
export async function waitForGenerated<T>(
  load: () => Promise<T | null>,
  alive: () => boolean = () => true,
  timeoutMs = 180000,
  intervalMs = 3000,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    if (!alive()) return null
    try {
      const value = await load()
      if (value) return value
    } catch {
      // 还没写盘，继续等
    }
  }
  return null
}

// ── 追本溯源 ────────────────────────────────────────────

export interface ProvenanceCitation {
  marker: string
  snippet: string
  url: string
  source: string
  ref: { index: number; title: string; year: number | null; raw: string }
}

/** 一段正文的出处结果：可解析条目 + 参考文献里找不到的标记。 */
export interface ProvenanceResult {
  citations: ProvenanceCitation[]
  unresolved: string[]
  /** 条目过多被后端截断（正常论文不会触发） */
  truncated: boolean
}

export async function getProvenance(
  paperId: string,
  blockId: string,
): Promise<ProvenanceResult> {
  const data = await jsonFetch<{
    citations?: ProvenanceCitation[]
    unresolved?: string[]
    truncated?: boolean
  }>(`/api/papers/${paperId}/block/${blockId}/provenance`)
  return {
    citations: data.citations ?? [],
    unresolved: data.unresolved ?? [],
    truncated: Boolean(data.truncated),
  }
}

// ── 高亮 / 笔记 ──────────────────────────────────────────

export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink'

/**
 * highlight：荧光笔（选中文字填色或自由涂抹），进「批注」栏与「阅读重点」；
 * comment：批注，正文彩色线（下划线 / 波浪线），进左侧「批注」栏；
 * ink：手写笔迹（自由勾画），锚在 PDF 页坐标，进「批注」栏。
 */
export type AnnotationKind = 'highlight' | 'comment' | 'ink'

/** 荧光笔 / 批注 / 手写笔迹的十六进制颜色（自由绘制图层按此上色）。 */
export const ANNOTATION_COLOR_HEX: Record<AnnotationColor, string> = {
  yellow: '#f2c200',
  green: '#3fbf6f',
  blue: '#3f86d6',
  pink: '#e35d9b',
}

/** 批注线型：下划线与波浪线都属于批注，只改渲染样式。 */
export type AnnotationLineStyle = 'underline' | 'wavy'

/** 标注在另一侧文本上的对应片段（原文 ↔ 译文）。 */
export interface AnnotationPair {
  source: 'en' | 'zh'
  start: number
  end: number
  quote: string
}

/** 原版 PDF 页内选中区域；x/y/w/h 相对页面宽高（0~1），缩放后仍能画回原位置。 */
export interface PdfRect {
  x: number
  y: number
  w: number
  h: number
}

/** 自由绘制的笔迹：points 为页内归一化坐标（0~1），color/width/opacity 决定线型。 */
export interface PdfStroke {
  points: [number, number][]
  color: string
  width: number
  opacity: number
  /** Optional page-relative smooth/pressure geometry; legacy strokes unchanged. */
  ink?: import('./pdfInkGeometry').InkMetadata | null
}

export interface Annotation {
  id: string
  block_id: string
  source: 'en' | 'zh'
  start: number
  end: number
  quote: string
  color: AnnotationColor
  note: string
  kind: AnnotationKind
  /** 批注线型；旧数据 / 荧光笔为空时按普通下划线处理 */
  line_style?: AnnotationLineStyle | null
  /** 另一侧（原文 / 译文）的对应片段；没译文或旧数据时为空 */
  pair?: AnnotationPair | null
  /** 原版 PDF 标注的页码（1 起）；重排段落标注为空 */
  page?: number | null
  /** 原版 PDF 标注的页内矩形；重排段落标注为空 */
  rects?: PdfRect[] | null
  /** 自由绘制（荧光笔 / 手写笔迹）的笔迹路径；为空表示普通矩形标注 */
  strokes?: PdfStroke[] | null
  /** PDF 标注所在侧：原文 PDF 为 source，译文 PDF 为 zh；重排段落标注为空 */
  pdf_side?: 'source' | 'zh' | null
  /** 批注关联的外部链接（可选） */
  url?: string | null
  /** 批注关联的文档内页码（可选） */
  link_page?: number | null
  created_at: number
  updated_at: number
}

// Offline copies use a local annotation snapshot; never silently merge or overwrite computer marks.
async function useLocalAnnotations(paperId:string):Promise<boolean>{
  return isLocalPdf(paperId) || (isMobileShell() && await (await import('./offlineStore')).hasOffline(paperId))
}
export async function listAnnotations(paperId: string): Promise<Annotation[]> {
  if(await useLocalAnnotations(paperId))return (await readLocalPdfState(paperId)).annotations
  const data = await jsonFetch<{ annotations: Annotation[] }>(
    `/api/papers/${paperId}/annotations`,
  )
  return data.annotations ?? []
}

export async function addAnnotation(
  paperId: string,
  input: {
    block_id?: string
    source: 'en' | 'zh'
    start?: number
    end?: number
    quote: string
    color: AnnotationColor
    kind?: AnnotationKind
    line_style?: AnnotationLineStyle | null
    note?: string
    pair?: AnnotationPair | null
    page?: number
    rects?: PdfRect[]
    /** 自由绘制的笔迹（荧光笔 / 手写笔迹） */
    strokes?: PdfStroke[]
    pdf_side?: 'source' | 'zh'
    url?: string | null
    link_page?: number | null
  },
): Promise<Annotation> {
  if(await useLocalAnnotations(paperId))return addLocalAnnotation(paperId,input)
  return jsonFetch(`/api/papers/${paperId}/annotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function updateAnnotation(
  paperId: string,
  annotationId: string,
  patch: {
    rects?: PdfRect[]
    strokes?: PdfStroke[]
    color?: AnnotationColor
    note?: string
    start?: number
    end?: number
    pair?: AnnotationPair
    /** 批注线型：下划线 / 波浪线（仅批注有效） */
    line_style?: AnnotationLineStyle | null
    /** 批注关联的外部链接 */
    url?: string | null
    /** 批注关联的文档内页码 */
    link_page?: number | null
  },
): Promise<Annotation> {
  if(await useLocalAnnotations(paperId))return updateLocalAnnotation(paperId,annotationId,patch)
  const row = await jsonFetch<Annotation>(`/api/papers/${paperId}/annotations/${annotationId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if(patch.strokes){
    const signature=(strokes:PdfStroke[]|null|undefined)=>JSON.stringify((strokes??[]).map(x=>[x.points,x.color,x.width,x.opacity,x.ink?[x.ink.version,x.ink.width,x.ink.height,x.ink.mode,x.ink.pressure??null,x.ink.profile??null]:null]))
    if(signature(row.strokes)!==signature(patch.strokes))throw new Error('电脑端版本暂不支持原位修改笔迹，原笔迹已保留。')
  }
  return row
}

export async function deleteAnnotation(
  paperId: string,
  annotationId: string,
): Promise<void> {
  if(await useLocalAnnotations(paperId)){
    await deleteLocalAnnotation(paperId,annotationId)
    void import('./syncV2').then(m=>m.noteSyncV2Deletion('mark',paperId,annotationId));return
  }
  await jsonFetch(`/api/papers/${paperId}/annotations/${annotationId}`, {
    method: 'DELETE',
  })
  void import('./syncV2').then(m=>m.noteSyncV2Deletion('mark',paperId,annotationId))
}

export interface ReadingProgress {
  pct: number
  block_id: string
  page: number
}

/** 滚动停稳后低频上报阅读位置。 */
export async function saveProgress(
  paperId: string,
  progress: ReadingProgress,
): Promise<void> {
  if(await useLocalAnnotations(paperId))return saveLocalPdfProgress(paperId,progress)
  await jsonFetch(`/api/papers/${paperId}/progress`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(progress),
  })
}

// ── 自动阅读重点 ────────────────────────────────────────

export type HighlightCategory = 'objective' | 'method' | 'conclusion'

export interface ReadingHighlight {
  id: string
  block_id: string
  page: number
  category: HighlightCategory
  quote_en: string
  quote_zh: string
  start: number
  end: number
  zh_start: number
  zh_end: number
  created_at: number
}

export interface ReadingHighlightsData {
  highlights: ReadingHighlight[]
  pages: Record<string, { at: number; count: number }>
}

export async function listHighlights(
  paperId: string,
): Promise<ReadingHighlightsData> {
  return jsonFetch(`/api/papers/${paperId}/highlights`)
}

/**
 * 为已经翻译好的页补生成重点。服务端会跳过已处理过的页，
 * 所以前端可以放心在滚动停稳后调用。
 */
export async function extractHighlights(
  paperId: string,
  config: LLMConfigPayload,
  pages: number[],
): Promise<{
  highlights: ReadingHighlight[]
  processed: number[]
  pages?: Record<string, { at: number; count: number }>
}> {
  return jsonFetch(`/api/papers/${paperId}/highlights`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, pages }),
  })
}

export interface EngineDownloadStatus {
  status: 'idle' | 'running' | 'done' | 'error'
  /** 下载阶段：manifest / download / verify / extract / done / error */
  phase?: string
  percent: number
  bytes?: number
  total?: number
  source?: string
  error: string
  /** 任意版本可用（含开发态/旧版本） */
  installed: boolean
  /** 当前期望版本或任一可用引擎已就位 */
  ready: boolean
  version: string
  expectedVersion?: string
  installedVersion?: string
  /** 已安装版本与期望版本不一致：可继续使用，也可升级 */
  upgradeAvailable?: boolean
  /** 首次翻译需要的模型/字体缓存是否已就绪 */
  cache_ready?: boolean
  home: string
  startedAt: number
  finishedAt: number
  threadAlive?: boolean
}

/** 全局翻译引擎（BabelDOC）的安装状态与实时下载进度。 */
export async function getEngineStatus(): Promise<EngineDownloadStatus> {
  return jsonFetch('/api/toolchain/engine')
}

/** 开始或重试后台下载翻译引擎；``force`` 用于修复已损坏或升级旧版本。 */
export async function startEngineDownload(force = false): Promise<EngineDownloadStatus> {
  return jsonFetch(`/api/toolchain/engine${force ? '?force=1' : ''}`, {
    method: 'POST',
  })
}

/** 后端不可用时的示例条目。 */
export const DEMO_PAPER: PaperRow = {
  id: 'demo',
  title: 'Structural Information Enhanced Graph Representation for Link Prediction',
  authors: 'Lei Shi, Bin Hu, Deng Zhao, Jianshan He, Zhiqiang Zhang, Jun Zhou',
  filename: 'demo.pdf',
  pages: 9,
  size: 778408,
  created_at: Date.now() / 1000,
  status: 'ready',
  error: '',
  translated: 71,
  blocks: 160,
  thumb_url: '/demo/thumb.png',
  file_url: '/demo/paper.json',
}
