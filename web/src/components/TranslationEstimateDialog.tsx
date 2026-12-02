import { useDialogDrag } from '../lib/useDialogDrag'
import { IconClose, IconTranslate } from './icons'

interface Props {
  open: boolean
  onClose: () => void
  /** 整篇总页数 */
  pages: number
  /** 本次实际会处理的页数（增量重译时小于总页数） */
  pagesInScope: number
  /** 待翻译段落数 */
  blocks: number
  /** 引擎首次使用需要先下载模型/字体缓存 */
  cacheCold?: boolean
}

function formatDuration(seconds: number): string {
  const value = Math.max(15, Math.round(seconds / 5) * 5)
  if (value < 60) return `${value} 秒`
  const minutes = value / 60
  if (minutes < 10) return `${minutes.toFixed(1).replace(/\.0$/, '')} 分钟`
  return `${Math.round(minutes)} 分钟`
}

/**
 * 全文翻译开始时的「预计耗时」提示。
 *
 * 只做告知：翻译早已在后台启动，关闭窗口不会中断。仅「整篇首次翻译」时出现，
 * 已经翻译过（增量重译 / 补译）的论文不再弹窗打扰；耗时按页数与待译段落数粗估。
 */
export function TranslationEstimateDialog({
  open,
  onClose,
  pages,
  pagesInScope,
  blocks,
  cacheCold = false,
}: Props) {
  const drag = useDialogDrag<HTMLDivElement>()
  if (!open) return null

  const scopePages = Math.max(1, pagesInScope || pages)
  const work = scopePages * 4 + Math.max(0, blocks) * 1.5
  const low = Math.max(30, work * 0.8)
  const high = Math.max(low + 20, work * 1.4)

  return (
    <div className="modal-mask estimate-dialog-mask">
      <div
        className="modal estimate-dialog"
        role="dialog"
        aria-modal
        aria-labelledby="estimate-dialog-title"
        ref={drag.ref}
        {...drag.props}
      >
        <div className="estimate-dialog-head" data-drag-handle>
          <span className="estimate-dialog-icon">
            <IconTranslate />
          </span>
          <h2 id="estimate-dialog-title">开始翻译全文</h2>
          <button
            className="icon-btn estimate-dialog-close"
            onClick={onClose}
            aria-label="关闭"
          >
            <IconClose />
          </button>
        </div>

        <p className="estimate-dialog-summary">
          本次 <b>{scopePages}</b> 页 · 约 <b>{Math.max(0, blocks)}</b> 段，预计{' '}
          <b>
            {formatDuration(low)} – {formatDuration(high)}
          </b>
        </p>

        {cacheCold && (
          <p className="estimate-dialog-hint">
            首次使用需先下载模型与字体缓存，可能额外等待 1–3 分钟。
          </p>
        )}

        <div className="estimate-dialog-foot">
          <span>关闭窗口不影响后台翻译</span>
          <button className="btn primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  )
}