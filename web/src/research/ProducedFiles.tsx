import type { OpenFileTarget } from '../lib/researchTypes'
import { basename } from './turnDeliverables'

/** 一行最多展示的 chip 数，其余折成「+N」。 */
const SHOWN_LIMIT = 6

interface Props {
  files: OpenFileTarget[]
  onOpen: (target: OpenFileTarget) => void
}

/**
 * 一轮收尾的产物行：安静标签 + 文件 chip，点击在右侧预览栏打开。
 * 对齐 DSH 的 turnTail 产物行，但不做精确宽度测量，超出的走「+N 个文件」。
 */
export function ProducedFiles({ files, onOpen }: Props) {
  if (files.length === 0) return null
  const shown = files.slice(0, SHOWN_LIMIT)
  const hidden = files.length - shown.length
  return (
    <div className="turn-produced">
      <span className="turn-produced-label">产物</span>
      <div className="turn-produced-row">
        {shown.map((file, index) => (
          <button
            key={`${file.kind}-${file.path}-${index}`}
            type="button"
            className="turn-produced-chip"
            title={file.path}
            onClick={() => onOpen(file)}
          >
            {basename(file.path)}
          </button>
        ))}
        {hidden > 0 && (
          <span className="turn-produced-more">+ {hidden} 个文件</span>
        )}
      </div>
    </div>
  )
}