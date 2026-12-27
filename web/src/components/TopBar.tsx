import { useEffect, useId, useRef, useState } from 'react'
import { Settings2, Ellipsis, ChevronLeft, Undo2, Download, X } from 'lucide-react'
import { isMobileShell } from '../lib/mobile'
import { MobilePenBar } from './MobilePenBar'
import type { Paper, ViewMode } from '../types'
import { downloadMarkdown } from '../lib/markdown'
import { tourBus } from '../tour/tourBus'
import { IconAutoHighlight, IconBack, IconCollapse, IconDownload, IconExpand, IconExternalLink, IconMinus, IconPanelLeftClose, IconPanelLeftOpen, IconPlus, IconReview, IconTranslate, IconUndo } from './icons'
import { PdfAnnotToolbar } from './PdfAnnotToolbar'
import type { PdfTool } from './Annotations'
import { ReaderControlDock } from './ReaderControlDock'
import { ReaderPopover } from './ReaderPopover'
import './pdf-pane-chrome.css'

interface Props {
  active?: boolean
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
  /** Mobile header page counter opens a direct page jump, separate from zoom. */
  onJumpPage?: (page: number) => void
  /** 有可查看的原始 PDF（示例数据没有） */
  canShowPdf: boolean
  pdfMode: boolean
  pdfHref: string
  pdfExpanded: boolean
  onTogglePdfExpand: () => void
  /** PDF 审阅模式：在页面右侧显示批注卡片 */
  pdfReview: boolean
  onTogglePdfReview: () => void
  /** 窄屏没有右侧栏：审阅入口改由底部批注抽屉承载，顶栏不再显示 */
  narrow?: boolean
  localPdfOnly?: boolean
  localCopy?: boolean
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
  /** 唯一一级入口：原版 PDF、PDF 翻译（默认双栏）或重排阅读。 */
  onDualViewMode?: (mode: 'source' | 'zh' | 'dual') => void
  onEnterReflow?: () => void
  dualShowSource?: boolean
  dualSync?: boolean
  onToggleDualSync?: () => void
  /** PDF 阅读页当前标注工具（hand＝平移；其余为划词/自由绘制；null＝普通选择） */
  pdfTool: PdfTool | null
  /** 顶栏标注工具切换（含手型与退出到 null） */
  onPickPdfTool: (tool: PdfTool) => void
  onClearPdfTool?: () => void
  /** 是否还有可撤销的标注操作 */
  canUndo?: boolean
  /** 撤销最近一次标注操作（Ctrl+Z） */
  onUndo?: () => void
  /** 双栏译文 PDF 下载（只在对比阅读中提供） */
  translatedPdfReady?: boolean
  translatedPdfUrl?: string
  translationLang?: string
}

const REFLOW_MODES: { key: ViewMode; label: string }[] = [
  { key: 'bilingual', label: '中英对照' },
  { key: 'zh', label: '仅译文' },
  { key: 'en', label: '仅原文（重排）' },
]

export function TopBar({
  active = true,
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
  onJumpPage,
  canShowPdf,
  pdfMode,
  pdfHref,
  pdfExpanded,
  onTogglePdfExpand,
  pdfReview,
  onTogglePdfReview,
  narrow = false,
  localPdfOnly = false,
  localCopy = false,
  panelCollapsed = false,
  onTogglePanel,
  showPanelToggle = false,
  autoHighlights,
  onToggleAutoHighlights,
  autoTranslate,
  onToggleAutoTranslate,
  dualMode = false,
  onDualViewMode,
  onEnterReflow,
  dualShowSource = true,
  dualSync = true,
  onToggleDualSync,
  pdfTool,
  onPickPdfTool,
  onClearPdfTool,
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
  const [downloadOpen, setDownloadOpen] = useState(false)
  const downloadMenuId = useId()

  const notify = (text: string, kind: 'ok' | 'err' = 'ok') => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast({ text, kind })
    toastTimer.current = window.setTimeout(() => setToast(null), 3200)
  }

  const closeDownloadMenu = () => {
    if (downloadRef.current) downloadRef.current.open = false
    setDownloadOpen(false)
  }

  // 点下拉菜单以外的区域时收起
  useEffect(() => {
    if (!active) { closeDownloadMenu(); return }
    const onPointerDown = (event: PointerEvent) => {
      const el = downloadRef.current
      if (el?.open && !el.contains(event.target as Node) && !document.getElementById(downloadMenuId)?.contains(event.target as Node)) closeDownloadMenu()
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !downloadRef.current?.open) return
      event.stopPropagation()
      closeDownloadMenu()
      downloadRef.current?.querySelector('summary')?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onEscape, true)
    }
  }, [downloadMenuId, active])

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


  const [mobileMore, setMobileMore] = useState(false)
  const [pageJumpOpen, setPageJumpOpen] = useState(false)
  const [pageJumpText, setPageJumpText] = useState('1')
  const pageJumpRef = useRef<HTMLButtonElement>(null)
  const [mobileWide, setMobileWide] = useState(() => window.matchMedia('(min-width: 760px)').matches)
  // Phones (including landscape phones) prioritize paper space. The tablet
  // pen tray is available only when the physical class and usable viewport fit.
  const allowsPenTray = () => {
    const phoneUA = /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent) && !/iPad/i.test(navigator.userAgent)
    return !phoneUA && window.matchMedia('(min-width: 760px) and (min-height: 540px)').matches
  }
  const [mobilePenVisible, setMobilePenVisible] = useState(allowsPenTray)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 760px) and (min-height: 540px)')
    const update = () => setMobilePenVisible(allowsPenTray())
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    // A selected drawing/panning tool must not get stuck when the tray
    // disappears after rotating or resizing. Restore text selection.
    if ((isMobileShell() || narrow) && !mobilePenVisible && pdfTool) onClearPdfTool?.()
  }, [mobilePenVisible, pdfTool, onClearPdfTool, narrow])

  useEffect(() => { const mq = window.matchMedia('(min-width: 760px)'); const update = () => setMobileWide(mq.matches); mq.addEventListener('change', update); return () => mq.removeEventListener('change', update) }, [])
  const readerMode = pdfMode || dualMode
  const destination = dualMode ? 'dual' : pdfMode ? 'source' : 'reflow'

  if (isMobileShell() || narrow) return (
    <header className="topbar mobile-reader-topbar" data-pen-tray={mobilePenVisible ? 'tablet' : 'hidden'}>
      <div className="mobile-reader-heading">
        {onBack && <button type="button" aria-label="返回文献库" onClick={onBack}><ChevronLeft /></button>}
        <div className="mobile-reader-title">
          <strong>{paper.title_zh || paper.title}</strong>
          <small>{readerMode && onJumpPage && paper.page_count > 0
            ? <button type="button" className="mobile-reader-page-link" ref={pageJumpRef} aria-label="跳转页码"
                aria-expanded={pageJumpOpen} onClick={() => {setPageJumpText(String(page || 1));setPageJumpOpen(true)}}>
                {page || 1} / {paper.page_count} 页 <span aria-hidden>⌄</span>
              </button>
            : <span>{page || 1} / {paper.page_count || 1} 页</span>}
            {localPdfOnly ? ' · 本机 PDF' : localCopy ? ' · 离线副本（标注仅本机）' : ''}
          </small>
        </div>
        {onUndo && <button type="button" aria-label="撤销" disabled={!canUndo} onClick={onUndo}><Undo2 /></button>}
        <button type="button" aria-label="阅读设置和导出" aria-expanded={mobileMore} onClick={() => setMobileMore(!mobileMore)}><Ellipsis /></button>
      </div>
      <div className="mobile-reader-mode-row">
        {canShowPdf && onDualViewMode && onEnterReflow && <div className="mobile-reader-modes" role="group" aria-label="阅读模式">
          <button aria-pressed={pdfMode} onClick={() => onDualViewMode('source')}>原文</button>
          {!localPdfOnly && <button aria-pressed={dualMode} onClick={() => onDualViewMode(mobileWide ? 'dual' : 'zh')}>PDF 翻译</button>}
            {(!localPdfOnly || paper.blocks.length > 0) && <button aria-pressed={!readerMode} onClick={onEnterReflow}>重排翻译</button>}

        </div>}
        {dualMode && mobileWide && onDualViewMode && <button className="mobile-mode-extra" onClick={() => onDualViewMode(dualShowSource ? 'zh' : 'dual')}>{dualShowSource ? '仅译文' : '双栏'}</button>}
        {!readerMode && <select aria-label="重排显示方式" value={hasTranslation ? mode : 'en'} disabled={!hasTranslation} onChange={e => onMode(e.target.value as ViewMode)}>{REFLOW_MODES.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}</select>}
        {localPdfOnly && <span className="mobile-local-hint">本机文字层阅读</span>}
      </div>
      {pageJumpOpen && onJumpPage && <div className="mobile-page-jump-dialog" role="dialog" aria-modal="true" aria-label="跳转页码"
        onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setPageJumpOpen(false);pageJumpRef.current?.focus()}}}>
        <button type="button" className="mobile-page-jump-dismiss" aria-label="关闭页码跳转" onClick={()=>setPageJumpOpen(false)}/>
        <form onSubmit={e=>{
          e.preventDefault()
          const target=Math.min(Math.max(1,paper.page_count),Math.max(1,Math.floor(Number(pageJumpText)||1)))
          setPageJumpOpen(false);onJumpPage(target)
        }}>
          <label>跳转至第 <input aria-label="目标页码" type="number" inputMode="numeric" min={1} max={paper.page_count} value={pageJumpText}
            onChange={e=>setPageJumpText(e.target.value)} autoFocus onFocus={e=>e.target.select()}/> 页</label>
          <button type="submit">跳转</button>
        </form>
      </div>}
      {mobilePenVisible && <MobilePenBar tool={pdfTool} onPick={onPickPdfTool} textOnly={!readerMode} active={active} suspended={mobileMore || pageJumpOpen} />}
      {showTranslationCount && <div className="mobile-translation-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{width:pct+'%'}} /></div>}
      {mobileMore && <div className="mobile-reader-more">
        <button className="mobile-reader-more-dismiss" aria-label="关闭菜单" onClick={() => setMobileMore(false)} />
        <section role="dialog" aria-label="阅读设置和导出">
          <header><strong>阅读选项</strong><button aria-label="关闭" onClick={() => setMobileMore(false)}><X /></button></header>
          <button onClick={() => { setMobileMore(false); onOpenSettings() }}><Settings2 /> 模型与阅读设置</button>
          {!readerMode && <>
            <button onClick={onToggleAutoTranslate} aria-pressed={autoTranslate}>自动翻译 · {autoTranslate ? '开' : '关'}</button>
            <button onClick={onToggleAutoHighlights} aria-pressed={autoHighlights}>自动阅读重点 · {autoHighlights ? '开' : '关'}</button>
            <div className="mobile-font-size"><span>正文字号</span><button aria-label="缩小字号" onClick={() => onScale(scale - .08)}>A−</button><button aria-label="放大字号" onClick={() => onScale(scale + .08)}>A+</button></div>
          </>}
          {dualMode && dualShowSource && mobileWide && <button aria-pressed={dualSync} onClick={onToggleDualSync}>双栏滚动联动 · {dualSync ? '开' : '关'}</button>}
          {canShowPdf && <button disabled={busy !== null} onClick={() => { setMobileMore(false); void handleDownload() }}><Download /> 下载原版 PDF</button>}
          {translatedPdfReady && translatedPdfUrl && <button disabled={busy !== null} onClick={() => { setMobileMore(false); void handleDownloadTranslated() }}><Download /> 下载译文 PDF</button>}
          {!localPdfOnly && <button onClick={() => { setMobileMore(false); downloadMarkdown(paper) }}>导出 Markdown</button>}
          {localPdfOnly && <p>原版 PDF 保存在本机。有文字层的 PDF 可使用提问、划词翻译和重排翻译；保留原版式的双栏 PDF 翻译或扫描件识别仍需连接电脑端。</p>}
        </section>
      </div>}
      {toast && <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>{toast.text}</div>}
    </header>
  )

  return (
    <header className={`topbar${readerMode ? ' is-reader' : ' is-reflow'}`}>
      <ReaderControlDock active={active} onMove={closeDownloadMenu}>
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
        {pdfMode && !dualMode && (
          <button
            className="icon-btn reader-focus-toggle"
            data-active={pdfExpanded}
            aria-pressed={pdfExpanded}
            title={pdfExpanded ? '收起全宽，保留左侧面板' : '展开原版到全宽'}
            aria-label={pdfExpanded ? '退出全宽阅读' : '全宽阅读'}
            onClick={onTogglePdfExpand}
          >
            {pdfExpanded ? <IconCollapse /> : <IconExpand />}
          </button>
        )}
      </div>

      {canShowPdf && onDualViewMode && onEnterReflow && (
        <div className="reader-destination-switch" role="group" aria-label="阅读模式">
          <button type="button" data-key="source" aria-pressed={destination === 'source'} data-active={destination === 'source'}
            title="查看原版 PDF" onClick={() => onDualViewMode('source')}>原文</button>
          <button type="button" data-key="dual" aria-pressed={destination === 'dual'} data-active={destination === 'dual'}
            title="PDF 翻译：左右原文和译文" onClick={() => onDualViewMode('dual')}>PDF 翻译</button>
          <button type="button" data-key="reflow" aria-pressed={destination === 'reflow'} data-active={destination === 'reflow'}
            title="重排翻译：按段落流式阅读" onClick={onEnterReflow}>重排翻译</button>
        </div>
      )}
      {!readerMode && isDemo ? <span className="pill">示例数据</span> : null}
      {dualMode && !narrow && onDualViewMode && (
        <button type="button" className="reader-context-toggle" aria-label="仅显示译文 PDF"
          aria-pressed={!dualShowSource}
          title={dualShowSource ? '仅显示译文 PDF' : '恢复原文与译文双栏'}
          onClick={() => onDualViewMode(dualShowSource ? 'zh' : 'dual')}>
          仅译文
        </button>
      )}
      {!readerMode && (
        <select className="reader-context-display" data-tour="reader-mode" aria-label="重排显示方式"
          value={hasTranslation ? mode : 'en'} disabled={!hasTranslation}
          title={hasTranslation ? '重排显示方式' : '当前还没有译文'}
          onChange={event => {
            const next = event.target.value as ViewMode
            onMode(next)
            tourBus.emit('reader:mode-changed', { mode: next })
          }}>
          {REFLOW_MODES.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
        </select>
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

        {!narrow && (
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
            aria-label="配置回答模型"
            onClick={onOpenSettings}
            title="未配置回答模型，翻译不会启动"
          >
            <Settings2 aria-hidden="true" />
            <span>未配置模型</span>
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


        <details className="topbar-download" ref={downloadRef} onToggle={event => setDownloadOpen(event.currentTarget.open)}>
          <summary
            className="icon-btn"
            aria-controls={downloadMenuId}
            aria-expanded={downloadOpen}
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
          {downloadOpen && <ReaderPopover anchor={downloadRef} className="topbar-download-menu" id={downloadMenuId}>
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
          </ReaderPopover>}
        </details>


        {dualMode && dualShowSource && onToggleDualSync && (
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

      </ReaderControlDock>
      <PdfAnnotToolbar activeTool={pdfTool} onPick={onPickPdfTool} active={active} textOnly={!readerMode} />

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
