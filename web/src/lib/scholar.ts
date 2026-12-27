/** 文献检索 API 客户端。后端在 `/api/scholar/*`，错误统一转成中文消息。 */

import type { PaperRow } from './library'
import { cachedDiscovery, discoveryJson, isFiniteNumber, isRecord, strictJson, useOfficialDiscovery, validString, type CachedDiscovery } from './discovery'
import { hasMobileServer } from './mobile'

export type ScholarSource =
  | 'arxiv'
  | 'pubmed'
  | 'openalex'
  | 'europepmc'
  | 'preprints'
  | 'semanticscholar'
  | 'core'

export interface ScholarPaper {
  id: string
  source: ScholarSource
  title: string
  authors: string[]
  venue: string
  year: number | null
  category: string
  keywords: string[]
  abstract: string
  url: string
  pdf_url: string | null
  html_url: string | null
  published_at: string | null
  doi: string | null
  citations: number | null
}

export interface SearchParams {
  q: string
  source: ScholarSource
  sort: 'rel' | 'new' | 'updated'
  page: number
  field: 'all' | 'title' | 'abstract' | 'author'
  phrase: boolean
  category: string
  fromYear: number | null
  toYear: number | null
  perPage: number
}

export interface SearchResponse extends CachedDiscovery {
  papers: ScholarPaper[]
  total: number
  page_limit: number | null
  used_query: string
  translated: boolean
  error: string | null
}

export interface DailyResponse extends CachedDiscovery {
  papers: ScholarPaper[]
  date: string
  pool_size: number
  fetched_at?: string
  from_cache?: boolean
  error: string | null
}

export interface DailyPrefetch {
  date: string
  pool_size: number
  cached: boolean
  fetched_at: string
  error: string | null
}

export interface FullTextResponse {
  pdf_url: string | null
  landing_url: string | null
  oa_status: string | null
  error: string | null
}

export const SOURCE_META: { k: ScholarSource; l: string; d: string }[] = [
  { k: 'arxiv', l: 'arXiv', d: '物理、数学、计算机等预印本' },
  { k: 'pubmed', l: 'PubMed', d: '生物医学与生命科学文献' },
  { k: 'openalex', l: 'OpenAlex', d: '全学科开放学术图谱，附带被引量' },
  { k: 'europepmc', l: 'Europe PMC', d: '生物医学全文、预印本与被引量' },
  { k: 'preprints', l: '预印本', d: 'bioRxiv、medRxiv 等预印本，经 Europe PMC 检索' },
  {
    k: 'semanticscholar',
    l: 'Semantic Scholar',
    d: '全学科检索，自带开放获取 PDF 与引用量；建议配置 PAPEREAD_S2_API_KEY 避免限流',
  },
  { k: 'core', l: 'CORE', d: '开放获取全文聚合，需配置 API Key' },
]

export const SOURCE_LABELS: Record<ScholarSource, string> = {
  arxiv: 'arXiv',
  pubmed: 'PubMed',
  openalex: 'OpenAlex',
  europepmc: 'Europe PMC',
  preprints: '预印本',
  semanticscholar: 'Semantic Scholar',
  core: 'CORE',
}

export const SORT_META = [
  { k: 'rel', l: '相关度' },
  { k: 'new', l: '最新提交' },
  { k: 'updated', l: '最新更新' },
] as const

export const FIELD_META = [
  { k: 'all', l: '全部字段' },
  { k: 'title', l: '标题' },
  { k: 'abstract', l: '摘要' },
  { k: 'author', l: '作者' },
] as const

export const PER_PAGE = [10, 20, 30, 50] as const

export const CITATION_STYLES = [
  { k: 'gb7714', l: 'GB/T 7714' },
  { k: 'apa', l: 'APA' },
  { k: 'mla', l: 'MLA' },
  { k: 'ieee', l: 'IEEE' },
  { k: 'bibtex', l: 'BibTeX' },
  { k: 'ris', l: 'RIS' },
] as const

export type CitationStyle = (typeof CITATION_STYLES)[number]['k']

const validPaper = (v: unknown): v is ScholarPaper => isRecord(v) && validString(v.id)
  && validString(v.title) && validString(v.source) && Array.isArray(v.authors)
  && v.authors.every(validString) && Array.isArray(v.keywords) && v.keywords.every(validString)
const validSearch = (v: unknown): v is SearchResponse => isRecord(v) && Array.isArray(v.papers)
  && v.papers.every(validPaper) && isFiniteNumber(v.total) && validString(v.used_query)
const validDaily = (v: unknown): v is DailyResponse => isRecord(v) && Array.isArray(v.papers)
  && v.papers.every(validPaper) && validString(v.date) && isFiniteNumber(v.pool_size)
const validSources = (v: unknown): v is { disabled: Partial<Record<ScholarSource,string>> } =>
  isRecord(v) && isRecord(v.disabled)
const validFullText = (v: unknown): v is FullTextResponse => isRecord(v)
  && ['pdf_url','landing_url','oa_status','error'].every(key => v[key] === null || validString(v[key]))

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  if (useOfficialDiscovery() && !hasMobileServer())
    throw new Error('此操作需要连接自己的电脑；公共发现服务仅提供公开文献检索')
  return strictJson<T>(await fetch(url, init))
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return jsonFetch<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function searchPapers(params: SearchParams): Promise<SearchResponse> {
  const query = new URLSearchParams({
    q: params.q,
    source: params.source,
    sort: params.sort,
    page: String(params.page),
    field: params.field,
    phrase: params.phrase ? 'true' : 'false',
    per_page: String(useOfficialDiscovery() ? Math.min(params.perPage,30) : params.perPage),
  })
  if (params.category.trim()) query.set('category', params.category.trim())
  if (params.fromYear) query.set('from_year', String(params.fromYear))
  if (params.toYear) query.set('to_year', String(params.toYear))
  if (useOfficialDiscovery() && params.q.length > 300) throw new Error('检索关键词请控制在 300 个字符以内')
  return discoveryJson(`/api/scholar/search?${query}`, validSearch, undefined, data=>!data.error)

}

export function getScholarSources(): Promise<{ disabled: Partial<Record<ScholarSource, string>> }> {
  return discoveryJson('/api/scholar/sources',validSources)
}

export async function getDaily(round: number): Promise<DailyResponse> {
  try {
    const data = await discoveryJson(`/api/scholar/daily?round=${round}`,validDaily,undefined,d=>!d.error)
    if (!data.error || !useOfficialDiscovery()) return data
    const saved = cachedDiscovery('GET:/api/scholar/daily?round=0', validDaily)
    return saved ? {...saved, discovery_cache:true} : data
  } catch (error) {
    const saved = useOfficialDiscovery() ? cachedDiscovery('GET:/api/scholar/daily?round=0', validDaily) : null
    if (saved) return {...saved, discovery_cache:true}
    throw error
  }
}

/** 应用启动时后台确认当天推荐：同一天已拉取过则直接命中本地缓存。 */
export function prefetchDaily(): Promise<DailyPrefetch> {
  if (useOfficialDiscovery()) return getDaily(0).then(data=>({date:data.date,pool_size:data.pool_size,
    cached:!!data.discovery_cache || !!data.from_cache,fetched_at:data.fetched_at || '',error:data.error}))
  return postJson<DailyPrefetch>('/api/scholar/daily/prefetch', {})
}

export function getScholarPaper(id: string): Promise<ScholarPaper> {
  return discoveryJson(`/api/scholar/paper?id=${encodeURIComponent(id)}`,validPaper)
}

export function findFreeFullText(doi: string): Promise<FullTextResponse> {
  return discoveryJson(`/api/scholar/fulltext?doi=${encodeURIComponent(doi)}`,validFullText)
}

export function importScholarPaper(id: string): Promise<{ paper: PaperRow; imported: boolean; already: boolean }> {
  return postJson(`/api/scholar/import`, { id })
}

export async function citeScholarPaper(paper: ScholarPaper, style: CitationStyle): Promise<string> {
  const data = await postJson<{ text: string }>('/api/scholar/cite', { paper, style })
  return data.text
}

export function exportScholarPapers(
  papers: ScholarPaper[],
  format: 'bibtex' | 'ris',
): Promise<{ text: string; filename: string }> {
  return postJson('/api/scholar/export', { papers, format })
}

/** 触发浏览器下载纯文本文件。 */
export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime })
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(href)
}

/** 把检索词拆成可高亮的片段（长度 > 1 的词，避免把 a/the 全标黄）。 */
export function highlightTerms(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

export function truncateText(text: string, limit: number): string {
  const value = (text || '').trim()
  return value.length <= limit ? value : `${value.slice(0, limit - 1).trimEnd()}…`
}
