import { isNativeMobileShell } from './mobile'

/** Public discovery only. Never wrap global fetch or forward credentials. */
export const DISCOVERY_ORIGIN = 'https://paperead.cn/api/paperead/discover-v1'
const PUBLIC_GET = new Set([
  '/api/notes/catalog', '/api/notes/catalog/overview', '/api/notes/catalog/field',
  '/api/notes/catalog/descriptions', '/api/notes/online',
  '/api/scholar/search', '/api/scholar/sources', '/api/scholar/daily',
  '/api/scholar/paper', '/api/scholar/fulltext',
])
const ALLOWED_QUERY: Record<string, readonly string[]> = {
  '/api/notes/catalog': ['conference','field','q','limit','offset'],
  '/api/notes/catalog/overview': [],
  '/api/notes/catalog/field': ['conference','field','limit','offset'],
  '/api/notes/catalog/descriptions': ['paths'],
  '/api/notes/online': ['path'],
  '/api/scholar/search': ['q','source','sort','page','field','phrase','per_page','category','from_year','to_year'],
  '/api/scholar/sources': [],
  '/api/scholar/daily': ['round'],
  '/api/scholar/paper': ['id'],
  '/api/scholar/fulltext': ['doi'],
}
const CACHE_KEY = 'paperead.public-discovery.v1'
const CACHE_BYTES = 1_500_000
const CACHE_ENTRIES = 100
const MAX_AGE = 14 * 86400_000
type RecordEntry = { time: number; data: unknown }
type Cache = Record<string, RecordEntry>
export type Validator<T> = (value: unknown) => value is T
export type CachedDiscovery = { discovery_cache?: boolean }
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const validString = (v: unknown): v is string => typeof v === 'string'

export function useOfficialDiscovery(): boolean {
  return isNativeMobileShell()
}
function readCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return isRecord(parsed) ? parsed as Cache : {}
  } catch { return {} }
}
export function cachedDiscovery<T>(key: string, valid: Validator<T>): T | null {
  const row = readCache()[key]
  if (!row || Date.now() - row.time > MAX_AGE || !valid(row.data)) return null
  return row.data
}
export function rememberDiscovery(key: string, data: unknown): void {
  if (!useOfficialDiscovery()) return
  try {
    const cache = readCache()
    const now = Date.now()
    const ordered = Object.entries({ ...cache, [key]: { time: now, data } })
      .filter(([, row]) => row && typeof row.time === 'number' && now - row.time <= MAX_AGE)
      .sort((a,b) => b[1].time - a[1].time)
      .slice(0, CACHE_ENTRIES)
    const kept: Cache = {}
    let size = 2
    for (const [id, row] of ordered) {
      const cost = JSON.stringify([id,row]).length * 2
      if (cost > CACHE_BYTES || size + cost > CACHE_BYTES) continue
      kept[id] = row; size += cost
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(kept))
  } catch { /* storage disabled, quota, or private browsing; online still works */ }
}
export async function strictJson<T>(res: Response, valid?: Validator<T>): Promise<T> {
  let data: unknown
  try {
    // Do not treat a local WebView's HTML index fallback as an empty JSON response.
    data = await res.json()
  } catch {
    if (!res.ok) throw new Error('请求失败（HTTP ' + res.status + '）')
    throw new Error('服务返回了无效数据，请稍后重试')
  }
  if (!res.ok) throw new Error(isRecord(data) && typeof data.detail === 'string' && data.detail !== 'Not Found'
    ? data.detail : '请求失败（HTTP ' + res.status + '）')
  if (!isRecord(data) || (valid && !valid(data))) throw new Error('服务返回的数据不完整，请稍后重试')
  return data as T
}

function publicNotePath(x: unknown): x is string {
  return typeof x === 'string' && /^docs\/[^/]+\/[^/]+\/[^/]+\.md$/i.test(x)
    && x.length <= 1024 && !x.includes('..') && !x.includes('\\') && !x.includes(':')
}

export async function discoveryJson<T extends object>(
  path: string, valid: Validator<T>, init?: RequestInit, usable?: (data: T) => boolean,
): Promise<T & CachedDiscovery> {
  if (!useOfficialDiscovery()) return { ...await strictJson(await fetch(path, init), valid), discovery_cache: false }
  // Only explicitly public search/catalog routes are allowed to leave this device.
  const input = new URL(path, 'https://local.invalid')
  const method = (init?.method || 'GET').toUpperCase()
  const allowed = input.origin === 'https://local.invalid' && !input.hash
    && ((method === 'GET' && PUBLIC_GET.has(input.pathname))
      || (method === 'POST' && input.pathname === '/api/notes/catalog/descriptions'))
  if (!allowed || Array.from(input.searchParams.keys()).some(key=>!ALLOWED_QUERY[input.pathname]?.includes(key)))
    throw new Error('此操作需要连接私人电脑，不会发送至公共发现服务')
  let body: string | undefined
  if (method === 'POST') {
    const parsed: unknown = JSON.parse(String(init?.body || '{}'))
    if (!isRecord(parsed) || !Array.isArray(parsed.paths) || parsed.paths.length > 30 || !parsed.paths.every(publicNotePath))
      throw new Error('笔记目录路径无效')
    body = JSON.stringify({ paths: parsed.paths })
  }
  if (input.pathname === '/api/notes/online' && !publicNotePath(input.searchParams.get('path')))
    throw new Error('笔记目录路径无效')
  const key = method + ':' + path + (body || '')
  const cached = () => cachedDiscovery(key, valid)
  if (navigator.onLine === false) {
    const saved = cached()
    if (saved) return { ...saved, discovery_cache: true }
    throw new Error('当前设备没有网络，且未缓存此内容')
  }
  try {
    const response = await fetch(DISCOVERY_ORIGIN + input.pathname.slice(4) + input.search, {
      method,
      ...(body ? { body, headers: { 'Content-Type': 'application/json' } } : {}),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(16_000),
    })
    const data = await strictJson(response, valid)
    if (usable && !usable(data)) {
      const saved = cached()
      if (saved) return { ...saved, discovery_cache: true }
      return { ...data, discovery_cache: false }
    }
    rememberDiscovery(key, data)
    return { ...data, discovery_cache: false }
  } catch (error) {
    const saved = cached()
    if (saved) return { ...saved, discovery_cache: true }
    if (error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError'))
      throw new Error('暂时无法连接 Paperead 公共发现服务，请检查网络后重试')
    throw error
  }
}
