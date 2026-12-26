interface Props {
  pageCount: number
  pageSizes?: [number, number][]
  currentPage?: number
  phase: 'translating' | 'building' | 'parsing' | 'idle'
  done: number
  total: number
  /** 外部引擎阶段文案（如「正在翻译段落 24/120」）；为空时回退到块数 */
  stageText?: string
  statusText?: string
  detail?: string
  estimate?: string
  actionLabel?: string
  onAction?: () => void
}

const MAX_SHEETS = 3

const TITLE: Record<Props['phase'], string> = {
  translating: '正在翻译全文',
  building: '正在生成译文 PDF',
  parsing: '正在准备 PDF 版面',
  idle: '译文 PDF 尚未生成',
}

/** 右栏译文还没就绪时的纸张骨架：先给出与原文同比例的页面，中间提示进度。 */
export function TranslationSkeleton({
  pageCount,
  pageSizes,
  currentPage = 1,
  phase,
  done,
  total,
  stageText = '',
  statusText,
  detail,
  estimate,
  actionLabel,
  onAction,
}: Props) {
  const count = Math.max(1, pageCount)
  const current = Math.max(1, Math.min(currentPage, count))
  const sheets = Math.min(MAX_SHEETS, count)
  const start = Math.max(1, Math.min(current - 1, count - sheets + 1))
  const pages = Array.from({ length: sheets }, (_, index) => start + index)
  const busy = phase !== 'idle'
  const ratio = (page: number) => {
    const size = pageSizes?.[page - 1]
    return size && size[0] > 0 ? size[0] / size[1] : 0.707
  }
  const meta =
    statusText ||
    (phase === 'translating'
      ? stageText || '正在准备翻译任务…'
      : phase === 'building'
        ? '正在确认译文 PDF，完成后自动显示'
        : phase === 'parsing'
          ? '解析完成后将自动开始 PDF 翻译'
          : done > 0
            ? '已译正文保留（' + done + (total > 0 ? ' / ' + total : '') + ' 段），可继续生成译文 PDF'
            : '开始 PDF 翻译后，译文将显示在此处')


  return (
    <div className="dual-skeleton" role="status" aria-live="polite">
      <div className="dual-skeleton-pages" aria-hidden>
        {pages.map((page) => (
          <div
            key={page}
            className="dual-skeleton-sheet"
            style={{ aspectRatio: ratio(page) }}
          />
        ))}
      </div>
      <div className="dual-skeleton-status">
        <div className="dual-skeleton-card">
          {busy && <i className="dual-spinner" />}
          <b className="dual-skeleton-title">{TITLE[phase]}</b>
          <span className="dual-skeleton-meta">{meta}</span>
          {estimate && <span className="dual-skeleton-estimate">{estimate}</span>}
          {detail && <details className="translation-status-details"><summary>查看详情</summary><p>{detail}</p></details>}
          {phase === 'idle' && actionLabel && onAction && (
            <button type="button" className="btn" style={{ marginTop: 8, pointerEvents: 'auto' }} onClick={onAction}>{actionLabel}</button>
          )}
        </div>
      </div>
    </div>
  )
}