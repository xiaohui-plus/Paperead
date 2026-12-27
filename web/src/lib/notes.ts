/** 外部论文笔记（本地导入）API 客户端。 */

import { isDesktopApp } from './update'
import { cachedDiscovery, DISCOVERY_ORIGIN, discoveryJson, isFiniteNumber, isRecord, rememberDiscovery, strictJson, useOfficialDiscovery, validString, type CachedDiscovery } from './discovery'
import { apiFetch, hasMobileServer } from './mobile'

export interface NoteRow {
  id: string
  title: string
  conference: string
  field: string
  tags: string[]
  description: string
  source_path: string
  license?: string
  origin?: string
  imported_at?: number
}

export interface NoteBlock {
  id: string
  kind: string
  level?: number
  text: string
  section?: string
  translatable?: boolean
}

export interface NoteDetail extends NoteRow, CachedDiscovery {
  blocks: NoteBlock[]
  sections: Record<string, string>
  /** 已关联的文献库论文 id；为空表示还没导入 PDF */
  paper_id?: string
}

export interface ImportedPaper {
  id: string
  title: string
  status?: string
  blocks?: number
}

export interface NoteHit {
  id: string
  title: string
  conference: string
  field: string
  tags: string[]
  snippet: string
  score: number
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return strictJson<T>(await fetch(url, init))
}

function validNote(value: unknown): value is NoteDetail {
  return isRecord(value) && validString(value.id) && validString(value.title) && validString(value.source_path)
    && Array.isArray(value.blocks) && value.blocks.every(block => isRecord(block) && validString(block.kind) && validString(block.text))
    && isRecord(value.sections)
}
function validNoteResponse(value: unknown): value is { note: NoteDetail; cached: boolean } {
  return isRecord(value) && validNote(value.note)
}

export async function listNotes(): Promise<NoteRow[]> {
  const data = await jsonFetch<{ notes: NoteRow[] }>('/api/notes')
  return data.notes
}

export async function searchNotes(query: string): Promise<NoteHit[]> {
  const params = new URLSearchParams({ q: query })
  const data = await jsonFetch<{ results: NoteHit[] }>(`/api/notes/search?${params}`)
  return data.results
}

export async function getNote(id: string): Promise<NoteDetail> {
  if (useOfficialDiscovery()) {
    const saved = cachedDiscovery('note:' + id, validNote)
    if (saved) return {...saved, discovery_cache:true}
    if (!hasMobileServer()) throw new Error('本机未缓存此笔记，请从笔记广场重新打开')
  }
  return strictJson(await apiFetch(`/api/notes/${encodeURIComponent(id)}`), validNote)
}

export async function importNotes(
  path: string,
  limit = 0,
): Promise<{ imported: number; total: number }> {
  return jsonFetch('/api/notes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, limit }),
  })
}

/** 桌面壳用系统目录选择器；浏览器拿不到绝对路径，返回 null 由调用方保留手填。 */
export async function pickNotesFolder(): Promise<string | null> {
  if (!isDesktopApp()) return null
  const { open } = await import('@tauri-apps/plugin-dialog')
  const picked = await open({
    directory: true,
    multiple: false,
    title: '选择 paper-notes 的 docs 目录',
  })
  return typeof picked === 'string' ? picked : null
}

/** 从笔记里的论文链接下载 PDF 并入库，成功后笔记会带上 paper_id。 */
export async function importNotePaper(
  noteId: string,
): Promise<{ paper: ImportedPaper; created: boolean; cached: boolean; url?: string }> {
  return jsonFetch(`/api/notes/${encodeURIComponent(noteId)}/import-paper`, { method: 'POST' })
}

/** Fetch the selected paper's PDF only; mobile import never creates a remote library row. */
export async function fetchNotePdf(noteId: string, sourcePath?: string, onProgress?: (received: number, total: number) => void): Promise<Blob> {
  const isPublic = useOfficialDiscovery() && !!sourcePath
  let res: Response
  if (isPublic) {
    const path = sourcePath!.startsWith('docs/') ? sourcePath! : 'docs/' + sourcePath!
    if (!/^docs\/[A-Z]{2,8}\d{4}\/[a-z0-9_-]{1,72}\/[^/\\:\x00-\x1f]{1,220}\.md$/.test(path) || path.includes('..') || path.length > 256)
      throw new Error('笔记目录路径无效')
    res = await fetch(DISCOVERY_ORIGIN + '/notes/pdf?' + new URLSearchParams({ path }), {
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(920_000),
    })
  } else {
    if (useOfficialDiscovery() && !hasMobileServer()) throw new Error('没有可识别的公开笔记来源')
    res = await apiFetch('/api/notes/' + encodeURIComponent(noteId) + '/pdf', {
      cache: 'no-store', signal: AbortSignal.timeout(240_000),
    })
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { detail?: string }
    throw new Error(data.detail || '下载 PDF 失败（HTTP ' + res.status + '）')
  }
  const max = (isPublic ? 64 : 100) * 1024 * 1024
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared > max || declared < 0) { await res.body?.cancel(); throw new Error('论文 PDF 超过下载上限') }
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let count = 0
  const reader = res.body?.getReader()
  if (reader) {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        count += value.byteLength
        if (count > max) throw new Error('论文 PDF 超过下载上限')
        chunks.push(new Uint8Array(value))
        onProgress?.(count, declared)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  } else {
    const data = new Uint8Array(await res.arrayBuffer())
    count = data.byteLength
    if (count > max) throw new Error('论文 PDF 超过下载上限')
    chunks.push(data)
    onProgress?.(count, declared)
  }
  const pdf = new Blob(chunks, { type: 'application/pdf' })
  if (declared && declared !== pdf.size) throw new Error('PDF 下载不完整，请重试')
  if ((await pdf.slice(0, 5).text()) !== '%PDF-') throw new Error('服务器返回的不是 PDF，请稍后重试')
  if (isPublic && !(await pdf.slice(-2048).text()).includes('%%EOF')) throw new Error('PDF 下载不完整，请重试')
  return pdf
}

export function noteDocumentFilename(title: string, extension: 'pdf' | 'md'): string {
  const clean = title.replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120)
  return `${clean || '论文笔记'}.${extension}`
}

/** 把笔记块拼回 markdown：正文本身就是 markdown 原文，只补标题层级。 */
export function blocksToMarkdown(blocks: NoteBlock[]): string {
  return blocks
    .map((block) => {
      if (block.kind === 'title') return `# ${block.text}`
      if (block.kind === 'heading') {
        const level = Math.min(Math.max(block.level || 2, 2), 6)
        return `${'#'.repeat(level)} ${block.text}`
      }
      return block.text
    })
    .join('\n\n')
}
export interface CatalogItem {
  path: string
  conference: string
  field: string
  label: string
  slug: string
  title: string
  /** 按需补齐的中文解读；后端列表接口默认不返回。 */
  description?: string
  /** 本次查询在该条上命中的检索词，用于高亮。 */
  hits?: string[]
  /** 检索相关度（概念覆盖度 + 标题/领域命中）。 */
  score?: number
}

export interface CatalogQueryTerm {
  term: string
  source: string
}

/** 中文查询的扩展结果：原查询、拆分出的概念，以及对应的英文候选。 */
export interface CatalogQueryPlan {
  raw: string
  concepts: string[]
  terms: CatalogQueryTerm[]
}

export interface NoteMetaItem {
  label: string
  value: string
}

const META_LINE = /^\*\*([^*\n]{1,16})\*\*\s*[:：]\s*(.+)$/
const META_MARKER = /\*\*([^*\n]{1,16})\*\*\s*[:：]\s*/g

function parseMetaLines(text: string): NoteMetaItem[] | null {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length < 2) return null
  const items: NoteMetaItem[] = []
  for (const line of lines) {
    const match = META_LINE.exec(line)
    if (!match) return null
    items.push({ label: match[1].trim(), value: match[2].trim() })
  }
  return items
}

function parseMetaInline(text: string): NoteMetaItem[] | null {
  const matches = [...text.matchAll(META_MARKER)]
  if (matches.length < 2) return null
  if (text.slice(0, matches[0].index ?? 0).trim()) return null
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length
    const end =
      index + 1 < matches.length ? matches[index + 1].index ?? text.length : text.length
    return {
      label: match[1].trim(),
      value: text.slice(start, end).replace(/\s*\n\s*/g, ' ').trim(),
    }
  })
}

/**
 * 把正文开头「**会议**: … **arXiv**: … **代码**: …」这类元信息段拆成独立字段。
 *
 * 解析器会把这几行并进同一个段落块，块内换行在渲染时又被折成一行，
 * 于是所有字段挤在一条线上。这里只识别标题后的第一段，且要求整段都是
 * 「粗体标签: 值」形式，避免误拆正文里的「**领域现状**：…」。
 */
export function splitNoteMeta(blocks: NoteBlock[]): {
  meta: NoteMetaItem[]
  rest: NoteBlock[]
} {
  const index = blocks.findIndex((block) => block.kind === 'para' && block.text.trim())
  if (index < 0) return { meta: [], rest: blocks }
  const before = blocks.slice(0, index)
  if (before.some((block) => block.kind !== 'title' && block.kind !== 'heading')) {
    return { meta: [], rest: blocks }
  }
  const meta = parseMetaLines(blocks[index].text) ?? parseMetaInline(blocks[index].text)
  if (!meta || meta.length < 2) return { meta: [], rest: blocks }
  return { meta, rest: blocks.filter((_, i) => i !== index) }
}

export interface CatalogFieldItem {
  name: string
  label: string
  count: number
}

export interface CatalogGroup {
  name: string
  count: number
  fields: CatalogFieldItem[]
}

export interface CatalogCard {
  name: string
  count: number
  fieldCount: number
  groups: CatalogGroup[]
}

export interface CatalogOverview extends CachedDiscovery {
  status: {
    state: 'idle' | 'loading' | 'ready' | 'error'
    /** 构建阶段：fetching 拉文件树 / indexing 建检索索引 / ready */
    phase: string
    /** 0–100，目录构建进度 */
    percent: number
    total: number
    stale: boolean
    error: string
  }
  total: number
  conferenceCount: number
  fieldCount: number
  groups: CatalogGroup[]
  conferences: CatalogCard[]
}

export interface CatalogConference {
  name: string
  count: number
}

export interface CatalogField {
  conference: string
  name: string
  count: number
}

export interface CatalogResult extends CachedDiscovery {
  state: 'idle' | 'loading' | 'ready' | 'error'
  phase: string
  percent: number
  total: number
  matched: number
  offset: number
  limit: number
  updated_at: number
  stale: boolean
  error: string
  items: CatalogItem[]
  conferences: CatalogConference[]
  fields: CatalogField[]
  /** 有查询时返回中文→英文扩展结果。 */
  query?: CatalogQueryPlan
}

export interface FieldNote extends CatalogItem {
  description: string
}

export interface FieldTheme {
  word: string
  count: number
}

export interface FieldResult extends CachedDiscovery {
  items: FieldNote[]
  matched: number
  offset: number
  limit: number
  across: { name: string; count: number }[]
  themes: FieldTheme[]
}

const validCatalogItem = (v: unknown): v is CatalogItem => isRecord(v)
  && validString(v.path) && validString(v.title) && validString(v.conference) && validString(v.field)
  && validString(v.label) && validString(v.slug)
const validGroups = (v: unknown): v is CatalogGroup[] => Array.isArray(v) && v.every(group => isRecord(group)
  && validString(group.name) && isFiniteNumber(group.count)
  && Array.isArray(group.fields) && group.fields.every(field => isRecord(field) && validString(field.name)
    && validString(field.label) && isFiniteNumber(field.count)))
const validOverview = (v: unknown): v is CatalogOverview => isRecord(v)
  && isRecord(v.status) && ['idle','loading','ready','error'].includes(String(v.status.state))
  && isFiniteNumber(v.total) && isFiniteNumber(v.conferenceCount) && isFiniteNumber(v.fieldCount)
  && validGroups(v.groups) && Array.isArray(v.conferences) && v.conferences.every(card => isRecord(card)
    && validString(card.name) && isFiniteNumber(card.count) && validGroups(card.groups))
const validCatalog = (v: unknown): v is CatalogResult => isRecord(v) && Array.isArray(v.items)
  && v.items.every(validCatalogItem) && isFiniteNumber(v.matched)
  && Array.isArray(v.conferences) && Array.isArray(v.fields)
const validField = (v: unknown): v is FieldResult => isRecord(v) && Array.isArray(v.items)
  && v.items.every(validCatalogItem) && isFiniteNumber(v.matched)
  && Array.isArray(v.across) && Array.isArray(v.themes)
const validDescriptions = (v: unknown): v is {descriptions: Record<string,string>} =>
  isRecord(v) && isRecord(v.descriptions) && Object.values(v.descriptions).every(validString)

/** 按需补摘要：一次最多 30 条，返回 path → description。 */
export async function fetchDescriptions(
  paths: string[],
): Promise<Record<string, string>> {
  if (!paths.length) return {}
  const data = await discoveryJson(
    '/api/notes/catalog/descriptions', validDescriptions,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }) },
  )
  return data.descriptions
}

/** 领域页：当前页论文带摘要，并附跨会议统计与高频主题。 */
export async function fetchFieldNotes(
  conference: string,
  field: string,
  limit = 30,
  offset = 0,
): Promise<FieldResult> {
  const params = new URLSearchParams({
    conference,
    field,
    limit: String(limit),
    offset: String(offset),
  })
  return discoveryJson(`/api/notes/catalog/field?${params}`, validField)
}

/** 笔记广场目录：只取路径与标题，正文在点开时按需加载。 */
export async function fetchOverview(): Promise<CatalogOverview> {
  return discoveryJson('/api/notes/catalog/overview', validOverview, undefined, x=>x.status.state==='ready' || x.total>0)
}

export async function fetchCatalog(params: {
  conference?: string
  field?: string
  q?: string
  limit?: number
  offset?: number
}): Promise<CatalogResult> {
  const search = new URLSearchParams()
  if (params.conference) search.set('conference', params.conference)
  if (params.field) search.set('field', params.field)
  if (params.q) search.set('q', params.q)
  search.set('limit', String(params.limit ?? 60))
  search.set('offset', String(params.offset ?? 0))
  return discoveryJson(`/api/notes/catalog?${search}`, validCatalog, undefined, x=>x.state!=='error')
}

export async function refreshCatalog(): Promise<CatalogResult> {
  return jsonFetch('/api/notes/catalog/refresh', { method: 'POST' })
}

/** 按仓库内路径在线读取单篇笔记；后端会顺带写入本地缓存。 */
export async function fetchOnlineNote(
  path: string,
): Promise<{ note: NoteDetail; cached: boolean }> {
  const params = new URLSearchParams({ path })
  const result = await discoveryJson(`/api/notes/online?${params}`, validNoteResponse)
  if (useOfficialDiscovery()) {
    // Public responses cannot establish a local/remote private library association.
    const note = { ...result.note, paper_id: undefined, discovery_cache: result.discovery_cache }
    if (!result.discovery_cache) rememberDiscovery('note:' + note.id, note)
    return { ...result, note }
  }
  return result
}