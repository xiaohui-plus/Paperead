/** 一轮内产出的文件：按 DSH 口径从成功的写/改工具推导，不看正文措辞。 */
import type { ChatTurn, OpenFileTarget, ToolCall } from '../lib/researchTypes'

/** 取路径最后一段，作为 chip 上的短标签。 */
export function basename(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

function metaOf(tool: ToolCall): Record<string, unknown> | null {
  return tool.meta && typeof tool.meta === 'object'
    ? (tool.meta as Record<string, unknown>)
    : null
}

/**
 * 一轮成功写操作产生的文件。
 *
 * - write / edit：结果 meta.diffs[].path 是工作区相对路径，走文件预览。
 * - artifact_write：结果 meta 带 path + artifactId，走产物预览（按 id 取内容）。
 * 读、删、失败调用一律不计；同目标只出现一次，按首次出现顺序。
 */
export function producedFiles(turn: ChatTurn): OpenFileTarget[] {
  const out: OpenFileTarget[] = []
  const seen = new Set<string>()
  const push = (target: OpenFileTarget): void => {
    const key =
      target.kind === 'artifact'
        ? `artifact:${target.artifactId ?? target.path}`
        : `file:${target.path}`
    if (seen.has(key)) {
      // 同一文件可能先由 write 创建，随后又作为正式导出件返回。
      if (target.kind === 'file' && target.deliverable) {
        const earlier = out.find((file) => file.kind === 'file' && file.path === target.path)
        if (earlier?.kind === 'file') earlier.deliverable = true
      }
      return
    }
    seen.add(key)
    out.push(target)
  }
  for (const tool of turn.tools) {
    if (tool.status === 'error') continue
    const meta = metaOf(tool)
    // 导出工具返回实际落盘的 files；旧事件的 meta 只有数量，
    // 从该工具的结构化结果恢复路径，而不是猜测模型正文中的文件名。
    if (tool.name === 'export_document' && tool.status === 'done') {
      let exported: unknown = meta?.deliverables
      if (!Array.isArray(exported) && tool.result) {
        try {
          const result = JSON.parse(tool.result)
          if (result && !result.error) exported = result.files
        } catch {
          // 非 JSON 的旧结果不可安全推断文件路径。
        }
      }
      if (Array.isArray(exported)) {
        for (const entry of exported) {
          const path = entry && typeof entry === 'object' ? entry.path : undefined
          if (typeof path === 'string' && path.trim() && !/^(?:[\\/]|[A-Za-z]:)/.test(path) &&
              !path.split(/[\\/]/).includes('..')) {
            push({ kind: 'file', path, deliverable: true })
          }
        }
      }
    }
    if (!meta) continue
    if (Array.isArray(meta.diffs)) {
      for (const diff of meta.diffs) {
        if (!diff || typeof diff !== 'object') continue
        const path = (diff as Record<string, unknown>).path
        if (typeof path === 'string' && path) push({ kind: 'file', path })
      }
    }
    if (
      typeof meta.artifactId === 'string' &&
      meta.artifactId &&
      typeof meta.path === 'string' &&
      meta.path
    ) {
      push({
        kind: 'artifact',
        artifactId: meta.artifactId,
        path: meta.path,
        title: typeof meta.title === 'string' ? meta.title : undefined,
      })
    }
  }
  return out
}

/**
 * 正文行内代码里可解析为本轮产物的 token → 目标。
 * 精确路径，或"恰好是唯一产物路径的 basename"（同名多义则不命中，避免打开错文件）。
 */
export function resolveMention(
  files: readonly OpenFileTarget[],
  token: string,
): OpenFileTarget | null {
  const value = token.trim()
  if (!value) return null
  const exact = files.find((file) => file.path === value)
  if (exact) return exact
  const matches = files.filter((file) => basename(file.path) === value)
  return matches.length === 1 ? matches[0] : null
}