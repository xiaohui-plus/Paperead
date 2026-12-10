import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Paper, ViewMode } from '../types'
import { downloadMarkdown } from '../lib/markdown'
import { tourBus } from '../tour/tourBus'
import { IconAutoHighlight, IconBack, IconCollapse, IconDownload, IconExpand, IconExternalLink, IconMinus, IconPanelLeftClose, IconPanelLeftOpen, IconPdf, IconPlus, IconReview, IconTranslate, IconUndo } from './icons'
import { PdfAnnotToolbar } from './Annotations'
import type { PdfAnnotTool, PdfTool } from './Annotations'
import { PdfZoomControl } from './PdfZoomControl'

interface Props {
  paper: Paper
  isDemo: boolean
  mode: ViewMode
  onMode: (m: ViewMode) => void
  scale: number
  onScale: (next: number) => void
  translated: number
  total: number
  /**
   * 是否显示「已翻译 x/y 段」与对应进度线。
   * PDF 阅读/对照模式的翻译由外部引擎完成，块数是映射估算值，不在这里展示。
   */
  showTranslationCount?: boolean
  onOpenSettings: () => void
  configured: boolean
  onBack?: () => void
  hasTranslation?: boolean
  translating?: boolean
  page?: number
  /** 有可查看的原始 PDF（示例数据没有） */
  canShowPdf: boolean
  pdfMode: boolean
  onTogglePdf: () => void
  pdfHref: string
  pdfExpanded: boolean
  onTogglePdfExpand: () => void
  /** PDF 审阅模式：在页面右侧显示批注卡片 */
  pdfReview: boolean
  onTogglePdfReview: () => void
  /** 窄屏没有右侧栏：审阅入口改由底部批注抽屉承载，顶栏不再显示 */
  narrow?: boolean
  /** 阅读侧栏折叠状态与切换；不传则不显示折叠按钮。 */
  panelCollapsed?: boolean
  onTogglePanel?: () => void
  showPanelToggle?: boolean
  /** 自动阅读重点 / 自动翻译的快捷开关 */
  autoHighlights: boolean
  onToggleAutoHighlights: () => void
  autoTranslate: boolean
  onToggleAutoTranslate: () => void
  /** 全文翻译双栏模式 */
  dualMode?: boolean
  /**
   * 该论文是否已产出译文 PDF：
   * - true  → 原文页顶栏直接显示「原文 / 译文 / 对照」三态，隐藏「PDF 翻译」入口；
   * - false → 未翻译，显示「PDF 翻译 / 重排翻译」入口；
   * - undefined → 探测中，暂不显示「PDF 翻译」入口（避免先闪一下再变三态）。
   */
  hasTranslatedPdf?: boolean
  /** PDF 视图：在「原文 / 译文 / 对照」之间切换 */
  onDualViewMode?: (mode: 'source' | 'zh' | 'dual') => void
  /** 从原文阅读进入重排翻译视图 */
  onEnterReflow?: () => void
  /** 双栏：是否显示左侧原文，供「原文 / 译文 / 对照」选中态使用 */
  dualShowSource?: boolean
  dualSync?: boolean
  onToggleDualSync?: () => void
  /** 双栏左右两栏各自的放大倍率（分别显示在顶栏页码两侧） */
  dualZoomLeft?: number
  dualZoomRight?: number
  onDualZoomLeft?: (value: number) => void
  onDualZoomRight?: (value: number) => void
  /** 双栏分栏比例（0.5 居中），顶栏两栏头部按此与 PDF 分栏对齐 */
  dualSplit?: number
  /** 右栏（译文）当前页码：两栏可独立滚动，各自监视自己的 PDF */
  dualPageRight?: number
  /** 单篇原版 PDF 的放大倍率 */
  pdfZoom?: number
  onPdfZoom?: (value: number) => void
  /** PDF 阅读页当前标注工具（hand＝平移；其余为划词/自由绘制；null＝普通选择） */
  pdfTool: PdfTool | null
  /** 顶栏标注工具切换（含手型与退出到 null） */
  onPickPdfTool: (tool: PdfTool) => void
  /** 是否还有可撤销的标注操作 */
  canUndo?: boolean
  /** 撤销最近一次标注操作（Ctrl+Z） */
  onUndo?: () => void
  /** 双栏译文 PDF 下载（只在对比阅读中提供） */
  translatedPdfReady?: boolean
  translatedPdfUrl?: string
  translationLang?: string
}

const MODES: { key: ViewMode; label: string }[] = [
  { key: 'bilingual', label: '对照' },
  { key: 'zh', label: '译文' },
  { key: 'en', label: '原文' },
]

const PDF_MODES: { key: 'source' | 'zh' | 'dual'; label: string; title: string }[] = [
  { key: 'source', label: '原文', title: '只看原版 PDF' },
  { key: 'zh', label: '译文', title: '只看译文 PDF' },
  { key: 'dual', label: '对照', title: '左原文 / 右译文对照' },
]

export function TopBar({
  paper,
  isDemo,
  mode,
  onMode,
  scale,
  onScale,
  translated,
  total,
  showTranslationCount = true,
  onOpenSettings,
  configured,
  onBack,
  hasTranslation = true,
  translating = false,
  page,
  canShowPdf,
  pdfMode,
  onTogglePdf,
  pdfHref,
  pdfExpanded,
  onTogglePdfExpand,
  pdfReview,
  onTogglePdfReview,
  narrow = false,
  panelCollapsed = false,
  onTogglePanel,
  showPanelToggle = false,
  autoHighlights,
  onToggleAutoHighlights,
  autoTranslate,
  onToggleAutoTranslate,
  dualMode = false,
  hasTranslatedPdf,
  onDualViewMode,
  onEnterReflow,
  dualShowSource = true,
  dualSync = true,
  onToggleDualSync,
  dualZoomLeft = 1,
  dualZoomRight = 1,
  onDualZoomLeft,
  onDualZoomRight,
  dualSplit = 0.5,
  dualPageRight,
  pdfZoom = 1,
  onPdfZoom,
  pdfTool,
  onPickPdfTool,
  canUndo = false,
  onUndo,
  translatedPdfReady = false,
  translatedPdfUrl = '',
  translationLang = 'zh-Hans',
}: Props) {
  const pct = total ? Math.round((translated / total) * 100) : 0

  const [busy, setBusy] = useState<'download' | 'translated' | null>(null)
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null)
  const toastTimer = useRef<number | null>(null)
  const downloadRef = useRef<HTMLDetailsElement>(null)

  const notify = (text: string, kind: 'ok' | 'err' = 'ok') => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast({ text, kind })
    toastTimer.current = window.setTimeout(() => setToast(null), 3200)
  }

  const closeDownloadMenu = () => {
    if (downloadRef.current) downloadRef.current.open = false
  }

  // 点下拉菜单以外的区域时收起
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const el = downloadRef.current
      if (el?.open && !el.contains(event.target as Node)) el.open = false
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [])

  // 示例数据没有 PDF，退回原来的 Markdown 导出
  const handleDownload = async () => {
    closeDownloadMenu()
    if (!canShowPdf) {
      downloadMarkdown(paper)
      return
    }
    if (busy) return
    setBusy('download')
    try {
      const { downloadPdf } = await import('../lib/pdfFile')
      await downloadPdf(pdfHref, paper.title)
      notify('原版 PDF 已保存')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PDF 下载失败', 'err')
    } finally {
      setBusy(null)
    }
  }

  /** 双栏专用：把译文 PDF 另存到用户选择的位置；取消保存不算失败。 */
  const handleDownloadTranslated = async () => {
    closeDownloadMenu()
    if (!translatedPdfUrl || busy) return
    setBusy('translated')
    try {
      const { downloadTranslatedPdf } = await import('../lib/pdfFile')
      const saved = await downloadTranslatedPdf(
        translatedPdfUrl,
        paper.title,
        translationLang,
        paper.paper_id,
      )
      if (saved) notify('译文 PDF 已保存')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      notify(err instanceof Error ? err.message : '译文 PDF 下载失败', 'err')
    } finally {
      setBusy(null)
    }
  }


  const pdfModeActive = (key: 'source' | 'zh' | 'dual') =>
    key === 'source'
      ? !dualMode
      : key === 'zh'
        ? dualMode && !dualShowSource
        : dualMode && dualShowSource

  const readerMode = pdfMode || dualMode
  const totalPages = paper.page_count || 0
  const currentPage = page ?? 1

  return (
    <header className={`topbar${readerMode ? ' is-reader' : ''}`}>
      <div className="topbar-lead">
        {showPanelToggle && onTogglePanel && (readerMode || panelCollapsed) && (
          <button
            className="icon-btn panel-toggle"
            title={panelCollapsed ? '展开阅读侧栏' : '收起阅读侧栏'}
            aria-label={panelCollapsed ? '展开阅读侧栏' : '收起阅读侧栏'}
            onClick={onTogglePanel}
          >
            {panelCollapsed ? <IconPanelLeftOpen /> : <IconPanelLeftClose />}
          </button>
        )}
        {onBack && (
          <button className="icon-btn back-btn" onClick={onBack} title="返回文献库">
            <IconBack />
          </button>
        )}
      </div>

      {readerMode && pdfMode && !dualMode && onPdfZoom && (
        <div className="topbar-zoom" role="group" aria-label="页面缩放">
          <PdfZoomControl label="页面" value={pdfZoom} onChange={onPdfZoom} />
        </div>
      )}

      {readerMode ? (
        dualMode && dualShowSource ? (
          <div
            className="reader-controls is-dual"
            role="group"
            aria-label="分栏页码与缩放"
            style={{ '--dual-split': `${dualSplit * 100}%` } as CSSProperties}
          >
            <div className="reader-pane-head">
              {onDualZoomLeft && (
                <PdfZoomControl label="原文" value={dualZoomLeft} onChange={onDualZoomLeft} />
              )}
              <span className="reader-pager" title="原文当前页码">
                <b>{currentPage}</b>
                {totalPages > 0 && <span className="reader-pager-total"> / {totalPages}</span>}
              </span>
            </div>
            <div className="reader-pane-head">
              {onDualZoomRight && (
                <PdfZoomControl label="译文" value={dualZoomRight} onChange={onDualZoomRight} />
              )}
              <span className="reader-pager" title="译文当前页码">
                <b>{dualPageRight ?? currentPage}</b>
                {totalPages > 0 && <span className="reader-pager-total"> / {totalPages}</span>}
              </span>
            </div>
          </div>
        ) : (
          <div className="reader-controls" role="group" aria-label="阅读页码与缩放">
            {dualMode && onDualZoomRight && (
              <PdfZoomControl label="译文" value={dualZoomRight} onChange={onDualZoomRight} />
            )}
            <span className="reader-pager" title="当前页码">
              <b>{currentPage}</b>
              {totalPages > 0 && <span className="reader-pager-total"> / {totalPages}</span>}
            </span>
          </div>
        )
      ) : (
        <div className="doc-title">
          {paper.title}
          {isDemo && <span className="pill" style={{ marginLeft: 10 }}>示例数据</span>}
        </div>
      )}

      <div className="tools">
        {!readerMode && (
          <button
            className="icon-btn tool-toggle"
            data-active={autoHighlights}
            aria-pressed={autoHighlights}
            title={autoHighlights ? '自动阅读重点：已开启，点击关闭' : '自动阅读重点：已关闭，点击开启'}
            onClick={onToggleAutoHighlights}
          >
            <IconAutoHighlight />
          </button>
        )}
        {!readerMode && (
          <button
            className="icon-btn tool-toggle"
            data-active={autoTranslate}
            aria-pressed={autoTranslate}
            title={autoTranslate ? '自动翻译：已开启，点击关闭' : '自动翻译：已关闭，点击开启'}
            onClick={onToggleAutoTranslate}
          >
            <IconTranslate />
          </button>
        )}
        {canShowPdf &&
          onDualViewMode &&
          (dualMode || (pdfMode && hasTranslatedPdf === true)) && (
          <div className="segmented" role="tablist" aria-label="PDF 阅读模式">
            {PDF_MODES.map((m) => {
              const active = pdfModeActive(m.key)
              return (
                <button
                  key={m.key}
                  role="tab"
                  aria-selected={active}
                  data-active={active}
                  title={m.title}
                  onClick={() => onDualViewMode(m.key)}
                >
                  {m.label}
                </button>
              )
            })}
          </div>
        )}
        {canShowPdf && onDualViewMode && onEnterReflow && pdfMode && !dualMode && (
          <div className="translate-entry-group" role="group" aria-label="翻译">
            {hasTranslatedPdf === false && (
              <button
                type="button"
                className="translate-entry is-pdf"
                title="PDF 翻译：左侧原文、右侧译文对照"
                onClick={() => onDualViewMode('dual')}
              >
                PDF 翻译
              </button>
            )}
            <button
              type="button"
              className="translate-entry is-reflow"
              title="重排翻译：按段落重排的对照阅读"
              onClick={onEnterReflow}
            >
              重排翻译
            </button>
          </div>
        )}
        {!readerMode && (
          <div className="segmented" data-tour="reader-mode" role="tablist" aria-label="阅读模式">
            {MODES.map((m) => (
              <button
                key={m.key}
                role="tab"
                aria-selected={mode === m.key}
                data-active={mode === m.key}
                disabled={!hasTranslation && m.key !== 'en'}
                title={!hasTranslation && m.key !== 'en' ? '这篇还没有译文' : undefined}
                onClick={() => {
                  onMode(m.key)
                  tourBus.emit('reader:mode-changed', { mode: m.key })
                }}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        {!readerMode && (
          <>
            <button className="icon-btn" title="缩小字号" onClick={() => onScale(scale - 0.08)}>
              <IconMinus />
            </button>
            <button className="icon-btn" title="放大字号" onClick={() => onScale(scale + 0.08)}>
              <IconPlus />
            </button>
          </>
        )}

        {readerMode && (
          <PdfAnnotToolbar
            activeTool={(pdfTool && pdfTool !== 'hand' ? pdfTool : null) as PdfAnnotTool|null}
            pan={pdfTool === 'hand'}
            onPick={onPickPdfTool}
          />
        )}

        {onUndo && (
          <button
            className="icon-btn pdf-undo-btn"
            type="button"
            title={canUndo ? '撤销上一步标注（Ctrl+Z）' : '没有可撤销的标注操作'}
            aria-label="撤销"
            disabled={!canUndo}
            onClick={onUndo}
          >
            <IconUndo />
          </button>
        )}

        {canShowPdf && !dualMode && !pdfMode && (
          <button
            className="icon-btn pdf-toggle"
            data-active={pdfMode}
            aria-pressed={pdfMode}
            title={pdfMode ? '返回重排阅读' : '查看原版 PDF'}
            onClick={onTogglePdf}
          >
            <IconPdf />
          </button>
        )}

        {(pdfMode || dualMode) && !narrow && (
          <button
            className="icon-btn pdf-review-toggle"
            data-active={pdfReview}
            aria-pressed={pdfReview}
            title={
              dualMode
                ? pdfReview
                  ? '收起右侧批注栏'
                  : '审阅模式：展开右侧批注栏'
                : pdfReview
                  ? '退出审阅模式'
                  : '审阅模式：在页面右侧显示批注'
            }
            onClick={onTogglePdfReview}
          >
            <IconReview />
          </button>
        )}

        {pdfMode && !dualMode && (
          <button
            className="icon-btn"
            data-active={pdfExpanded}
            aria-pressed={pdfExpanded}
            title={pdfExpanded ? '收起全宽，保留左侧面板' : '展开原版到全宽'}
            onClick={onTogglePdfExpand}
          >
            {pdfExpanded ? <IconCollapse /> : <IconExpand />}
          </button>
        )}

        {pdfMode && !dualMode && (
          <a
            className="icon-btn"
            href={pdfHref}
            target="_blank"
            rel="noreferrer"
            aria-label="在新标签页打开 PDF"
            title="在新标签页打开 PDF（浏览器自带阅读器）"
          >
            <IconExternalLink />
          </a>
        )}

        {!configured && (
          <button
            className="pill warn"
            onClick={onOpenSettings}
            title="未配置回答模型，翻译不会启动"
          >
            未配置模型
          </button>
        )}

        {!readerMode && (page || showTranslationCount) && (
          <span
            className="pill"
            title={showTranslationCount ? `已翻译 ${translated} / ${total} 段` : undefined}
          >
            {page ? <>P{page}{showTranslationCount ? ' · ' : ''}</> : null}
            {showTranslationCount && (
              <>
                <b>{translated}</b>/{total}
                {translating && <i className="spin-dot" />}
              </>
            )}
          </span>
        )}


        <details className="topbar-download" ref={downloadRef}>
          <summary
            className="icon-btn"
            title={
              dualMode && translatedPdfReady && translatedPdfUrl
                ? '下载（原版 PDF / 译文 PDF / Markdown）'
                : canShowPdf
                  ? '下载（原版 PDF / Markdown）'
                  : '导出 Markdown'
            }
          >
            {busy === 'download' || busy === 'translated' ? (
              <i className="spin-dot" />
            ) : (
              <IconDownload />
            )}
          </summary>
          <div className="topbar-download-menu">
            {canShowPdf && (
              <button type="button" onClick={handleDownload} disabled={busy !== null}>
                下载原版 PDF
              </button>
            )}
            {dualMode && translatedPdfReady && translatedPdfUrl && (
              <button
                type="button"
                onClick={handleDownloadTranslated}
                disabled={busy !== null}
              >
                下载译文 PDF
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                closeDownloadMenu()
                downloadMarkdown(paper)
              }}
            >
              导出 Markdown
            </button>
          </div>
        </details>


        {dualMode && onToggleDualSync && (
          <div className="topbar-dual-actions" role="group" aria-label="双栏阅读控制">
            <button
              type="button"
              className="dual-source-toggle"
              data-active={dualSync}
              aria-pressed={dualSync}
              title={dualSync ? '左右滚动联动：已开启，点击关闭' : '左右滚动联动：已关闭，点击开启'}
              onClick={onToggleDualSync}
            >
              联动
            </button>
          </div>
        )}

      </div>

      {showTranslationCount && (
        <div className="topbar-progress">
          <i style={{ width: `${pct}%` }} />
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}
    </header>
  )
}
