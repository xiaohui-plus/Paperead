export type WorkspaceBinding = {enabled: boolean; schema: number; workspace_id?: string; cursor?: number; root_changed?: boolean}
export type ActiveWorkspaceBinding = {workspace_id: string; cursor: number}
export type TransferEntry = {path: string; target: string | null; status: string}
export type TransferResult = {cursor: number; entries: TransferEntry[]; applied: boolean}

async function request<T>(project: string, path: string, body?: unknown): Promise<T> {
  const result = await fetch('/api/research/projects/' + encodeURIComponent(project) + '/workspace-manifest' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {'X-Paperead-Local-Action': 'workspace-manifest', 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90000), cache: 'no-store', credentials: 'same-origin',
  })
  if (!result.ok) {
    const error = await result.json().catch(() => ({}))
    if (result.status === 409) throw new Error('工作区或文件状态已改变，请关闭后重新操作。' + (typeof error.detail === 'string' ? ' (' + error.detail + ')' : ''))
    if (result.status === 400) throw new Error('文件路径或大小不符合传输要求。' + (typeof error.detail === 'string' ? ' (' + error.detail + ')' : ''))
    throw new Error('本机工作区传输接口暂不可用')
  }
  return result.json() as Promise<T>
}
export const workspaceTransferApi = {
  status: (project: string) => request<WorkspaceBinding>(project, ''),
  bind: (project: string, replace?: string) => request<ActiveWorkspaceBinding>(project, '/bind', {confirmed: true, replace}),
  export: (project: string, binding: ActiveWorkspaceBinding, paths: string[]) =>
    request<unknown>(project, '/transfer/export', {...binding, paths, confirmed: true}),
  preview: (project: string, binding: ActiveWorkspaceBinding, payload: unknown) =>
    request<TransferResult>(project, '/transfer/preview', {...binding, payload}),
  import: (project: string, binding: ActiveWorkspaceBinding, payload: unknown) =>
    request<TransferResult>(project, '/transfer/import', {...binding, payload, confirmed: true}),
}
