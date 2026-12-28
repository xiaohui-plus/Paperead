/**
 * 设置页更新进度的合并规则。
 *
 * 目标：让「设置 → 立即更新」这一条进度条始终稳定、只进不退、不闪断。
 *
 * 现实里有三类会污染进度的噪声，必须在这里消化掉：
 * 1) 后台预下载、帮助菜单也会广播同一事件 —— 只接受本次主动更新（manual）。
 * 2) 桌面壳「开始下载」的瞬间会先发一帧 `downloading(0, total=0)`（此时还没拿到
 *    Content-Length），若直接把 total=0 写进状态，进度条会因“没有总大小”而消失、
 *    百分比文字退化，随后真正下载又开始上报 → 视觉上反复横跳。因此 total 缺失时
 *    沿用上一次已知的总大小。
 * 3) 后台下载失败后由手动更新接管会从 0 重新下载，这属于“新的下载会话”。旧的
 *    “只保留更大百分比”策略会把新会话卡在被接管前的旧高值上（例如卡在 60% 不动）。
 *    这里把这种“重启信号”识别出来并重置会话进度。
 *
 * 这些规则都是纯函数，便于用独立脚本对典型序列做断言（见 scripts/update-progress.test.mjs）。
 */

export interface UpdateProgressEvent {
  stage: string
  version?: string
  downloaded?: number
  total?: number
  percent?: number
  message?: string
  source?: string
  attempt?: number
  active?: boolean
}

/** 已经进入安装/启动的阶段：不允许再被“下载/检查”事件拉回去。 */
const LATE_STAGES = new Set(['installing', 'launching'])

/** 下载会话重启信号：桌面壳在重新起一条下载前会发一帧 downloaded=0 且 total=0。 */
function isRestartSignal(event: UpdateProgressEvent): boolean {
  return (
    event.stage === 'downloading' &&
    (Number(event.downloaded) || 0) === 0 &&
    !Number(event.total)
  )
}

export function mergeInstallProgress<T extends UpdateProgressEvent>(
  prev: T | null,
  next: T,
): T | null {
  // 帮助菜单与后台预下载也会广播同一事件，混进来会让进度回退或阶段错乱。
  if (next.source && next.source !== 'manual') return prev

  // 终态/失败直接透传：它们决定一次更新的结局。
  if (['failed','up-to-date','ready','cancelled','installer-opened','permission-required','unavailable','cancelling'].includes(next.stage)) {
    return next
  }

  if (!prev) return next

  // 原生镜像或原子重下是新的真实下载会话，进度不能继承旧字节。
  if (next.stage==='downloading' && Number(next.attempt)>Number(prev.attempt||0)) return next

  // 阶段不倒流：已经安装/启动后，不再接受下载或检查事件。
  if (LATE_STAGES.has(prev.stage) && (next.stage === 'downloading' || next.stage === 'checking')) {
    return prev
  }
  // 已经在下载，不接受并发检查的 checking 把文案拉回“正在检查更新…”。
  if (prev.stage === 'downloading' && next.stage === 'checking') return prev

  // 下载会话重启：从 0 重新下载时重置百分比起点，避免被旧会话的高值卡死。
  if (isRestartSignal(next)) {
    if (prev.stage === 'downloading') {
      return { ...next, stage: 'downloading', percent: 0, total: 0, downloaded: 0 }
    }
    return next
  }

  if (next.stage === 'downloading' && prev.stage === 'downloading') {
    const prevPercent = Number(prev.percent) || 0
    const nextPercent = Number(next.percent) || 0
    const percent = Math.max(prevPercent, nextPercent)
    // total 短暂缺失时沿用上一次已知值，避免进度条闪断。
    const total = Number(next.total) || Number(prev.total) || 0
    const downloaded =
      total > 0 ? Math.round((percent / 100) * total) : Number(prev.downloaded) || 0
    return { ...next, percent, total, downloaded }
  }

  return next
}