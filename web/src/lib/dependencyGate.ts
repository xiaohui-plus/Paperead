/** 首次启动依赖安装门控：后端统一返回四项依赖的安装进度。 */

export type DependencyKey = 'pandoc' | 'node' | 'babeldoc' | 'tex'
export type DependencyStatus = 'done' | 'running' | 'queued' | 'error' | 'skipped'

export interface DependencyItem {
  key: DependencyKey
  title: string
  note: string
  status: DependencyStatus
  phase: string
  percent: number
  version: string
  error: string
}

export interface DependencyBootstrap {
  ready: boolean
  firstRun: boolean
  items: DependencyItem[]
  error: string
  updatedAt: number
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((data as { detail?: string }).detail || `HTTP ${res.status}`)
  }
  return data as T
}

/** 当前依赖安装状态；未就绪时后端会顺手拉起串行安装队列。 */
export function getDependencyBootstrap(): Promise<DependencyBootstrap> {
  return jsonFetch<DependencyBootstrap>('/api/toolchain/bootstrap')
}

/** 重试安装失败的某一项。 */
export function retryDependency(key: DependencyKey): Promise<DependencyBootstrap> {
  const params = new URLSearchParams({ key })
  return jsonFetch<DependencyBootstrap>(`/api/toolchain/bootstrap/retry?${params}`, {
    method: 'POST',
  })
}