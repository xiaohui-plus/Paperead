import type { Paper } from '../types'
import { mediaUrl } from './mobile'
import { listPapers } from './library'

/**
 * 数据加载。
 *
 * - `demo`：读内置示例（web/public/demo/paper.json），不需要后端。
 * - 其它 id：读本地服务 `GET /api/papers/{id}/blocks`。
 * - 配置了 VITE_API_BASE_URL 时，所有请求走该地址（用于把前端单独部署）。
 */
const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''

async function getJson(url: string) {
  const res = await fetch(url)
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as any).detail || `加载失败（HTTP ${res.status}）`)
  }
  return res.json()
}

/** Uploaded PDF metadata is available before expensive layout parsing finishes. */
export async function loadPaperPreview(paperId: string): Promise<{ paper: Paper; error: string }> {
  const row = (await listPapers()).find(item => item.id === paperId)
  if (!row) throw new Error('论文不存在')
  return { paper: {
    paper_id: row.id, title: row.title || row.filename, authors: row.authors || '',
    affiliation: '', page_count: row.pages, columns: 1, glossary: {}, blocks: [],
    progress: { pct: row.read_pct || 0, block_id: row.read_block || '', page: row.read_page || 1 },
  }, error: row.status === 'failed' ? (row.error || '论文解析失败') : '' }
}

export async function loadPaper(paperId = 'demo'): Promise<Paper> {
  if (paperId === 'demo') {
    return (await getJson('/demo/paper.json')) as Paper
  }
  const data = await getJson(`${API_BASE}/api/papers/${paperId}/blocks`)
  return {
    paper_id: paperId,
    title: data.title ?? '',
    title_zh: typeof data.title_zh === 'string' ? data.title_zh : '',
    authors: typeof data.authors === 'string' ? data.authors : '',
    affiliation: typeof data.affiliation === 'string' ? data.affiliation : '',
    ...(data.bibliography && typeof data.bibliography === 'object' && !Array.isArray(data.bibliography) ? { bibliography: data.bibliography } : {}),
    page_count: data.page_count ?? 0,
    page_sizes: data.page_sizes ?? [],
    columns: data.columns ?? 1,
    glossary: data.glossary ?? {},
    translation_lang: data.translation_lang ?? '',
    progress: data.progress ?? { pct: 0, block_id: '', page: 0 },
    // 安卓壳跨源访问时图片需要绝对地址和访问口令
    blocks: (data.blocks ?? []).map((block: Paper['blocks'][number]) =>
      block.image_path ? { ...block, image_path: mediaUrl(block.image_path) } : block,
    ),
  } as Paper
}

export const isDemoMode = !API_BASE
