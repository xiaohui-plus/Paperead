import { memo, useState, type ReactNode } from 'react'
import type { Block, Paper, ReaderContextItem, ReaderQuote } from '../types'
import type { KeyPoint } from '../lib/assistant'
import type { ModelKind } from '../lib/settings'
import type { Annotation, AnnotationColor, ReadingHighlight } from '../lib/library'
import { tourBus } from '../tour/tourBus'
import { ChatPanel } from './ChatPanel'
import { PaperAttachments } from './PaperAttachments'
import { CommentsPanel } from './CommentsPanel'
import { OutlinePanel } from './OutlinePanel'
import { KeyPointsPanel } from './KeyPointsPanel'
import { FiguresPanel } from './FiguresPanel'
import { GuidePanel } from './GuidePanel'
import { LineagePanel } from './LineagePanel'
import {
  IconBookOpen,
  IconBookOpenText,
  IconChat,
  IconComment,
  IconFolder,
  IconImage,
  IconKey,
  IconList,
  IconSidebar,
} from './icons'

export type TabKey =
  | 'guide'
  | 'chat'
  | 'files'
  | 'outline'
  | 'key'
  | 'comments'
  | 'lineage'
  | 'figures'

export interface PanelProps {
  paperId: string
  paper: Paper
  active?: boolean
  contentReady?: boolean
  outline: Block[]
  points: KeyPoint[]
  activeId: string
  /** 跳到段落；带 page 时跳到原版 PDF 对应页（PDF 标注用） */
  onJump: (id: string, page?: number) => void
  onOpenSettings: (kind?: ModelKind) => void
  settingsVersion?: number
  annotations: Annotation[]
  onUpdateAnnotation: (
    id: string,
    patch: { color?: AnnotationColor; note?: string },
  ) => Promise<void>
  onDeleteAnnotation: (id: string) => Promise<void>
  /** 自动提取的研究目标 / 方法 / 结论 */
  highlights: ReadingHighlight[]
  /** 阅读页点小圆圈加入的图表/公式，随问题一起提交 */
  contextItems?: ReaderContextItem[]
  onRemoveContext?: (id: string) => void
  onClearContext?: () => void
  /** 阅读页划词「提问」带过来的引用片段 */
  quotes?: ReaderQuote[]
  onRemoveQuote?: (id: string) => void
  onClearQuotes?: () => void
  /** at 变化时问答输入框聚焦（划词提问后直接打字） */
  quoteFocus?: { at: number } | null
  /** 窄屏时由底部工具条接管：at 变化即展开底部「问答」面板 */
  focusChat?: { at: number } | null
  /** 双击正文标注后要聚焦的批注条；at 变化时重新滚动并闪烁 */
  focusAnnotation?: { id: string; at: number } | null
  /** 双击自动阅读重点后要聚焦的条目 */
  focusHighlight?: { id: string; at: number } | null
  /** 桌面端：把阅读助手收起（收起后折叠入口回到顶栏） */
  onCollapse?: () => void
}

export const PANEL_TABS: { key: TabKey; label: string; icon: ReactNode }[] = [
  { key: 'chat', label: '提问', icon: <IconChat /> },
  { key: 'guide', label: '导读', icon: <IconBookOpen /> },
  { key: 'files', label: '附件', icon: <IconFolder /> },
  { key: 'outline', label: '目录', icon: <IconList /> },
  { key: 'lineage', label: '脉络', icon: <IconKey /> },
  { key: 'key', label: '阅读重点', icon: <IconKey /> },
  { key: 'comments', label: '批注', icon: <IconComment /> },
  { key: 'figures', label: '图表', icon: <IconImage /> },
]

function initialTab(): TabKey {
  const q = new URLSearchParams(window.location.search).get('tab')
  return (PANEL_TABS.some((t) => t.key === q) ? q : 'chat') as TabKey
}

/** 左侧栏与手机端底部面板共用的内容区。 */
export function PanelBody({
  tab,
  paperId,
  paper,
  active = true,
  contentReady = true,
  outline,
  points,
  activeId,
  onJump,
  onOpenSettings,
  settingsVersion = 0,
  annotations,
  onUpdateAnnotation,
  onDeleteAnnotation,
  highlights,
  contextItems = [],
  onRemoveContext,
  onClearContext,
  quotes = [],
  onRemoveQuote,
  onClearQuotes,
  quoteFocus,
  focusAnnotation,
  focusHighlight,
}: PanelProps & { tab: TabKey }) {
  if (tab === 'chat') {
    return (
      <ChatPanel
        paper={paper}
        active={active}
        contentReady={contentReady}
        paperId={paperId}
        onJump={onJump}
        onOpenSettings={() => onOpenSettings('answer')}
        settingsVersion={settingsVersion}
        contextItems={contextItems}
        onRemoveContext={onRemoveContext}
        onClearContext={onClearContext}
        quotes={quotes}
        onRemoveQuote={onRemoveQuote}
        onClearQuotes={onClearQuotes}
        quoteFocusAt={quoteFocus?.at ?? 0}
      />
    )
  }

  if (tab === 'files') {
    return <PaperAttachments paperId={paperId} />
  }

  if (tab === 'comments') {
    return (
      <CommentsPanel
        paper={paper}
        annotations={annotations}
        onJump={onJump}
        onUpdate={onUpdateAnnotation}
        onDelete={onDeleteAnnotation}
        focusAnnotation={focusAnnotation}
      />
    )
  }

  return (
    <div className="tab-body">
      {tab === 'guide' && !contentReady && <div className="guide"><div className="guide-loading"><div className="spinner" />正在准备导读…</div></div>}
      {tab === 'guide' && contentReady && (
        <GuidePanel
          paper={paper}
          paperId={paperId}
          onOpenSettings={() => onOpenSettings('answer')}
          settingsVersion={settingsVersion}
        />
      )}
      {tab === 'lineage' && (
        <LineagePanel
          paper={paper}
          paperId={paperId}
          onOpenSettings={() => onOpenSettings('answer')}
          settingsVersion={settingsVersion}
        />
      )}
      {tab === 'outline' && (
        <OutlinePanel items={outline} activeId={activeId} onJump={onJump} />
      )}
      {tab === 'key' && (
        <KeyPointsPanel
          highlights={highlights}
          points={points}
          annotations={annotations}
          onJump={onJump}
          focusHighlight={focusHighlight}
        />
      )}
      {tab === 'figures' && <FiguresPanel blocks={paper.blocks} onJump={onJump} />}
    </div>
  )
}

export const LeftPanel = memo(function LeftPanel(
  props: PanelProps & { tab?: TabKey; onTab?: (tab: TabKey) => void },
) {
  const [innerTab, setInnerTab] = useState(initialTab)
  const tab = props.tab ?? innerTab

  const selectTab = (next: TabKey) => {
    setInnerTab(next)
    props.onTab?.(next)
    tourBus.emit('reader:tab-visited', { tab: next })
  }

  return (
    <aside className="panel">
      <div className="panel-head">
        <span className="spark">
          <IconBookOpenText />
        </span>
        <h2>智能阅读</h2>
        {props.onCollapse && (
          <button
            type="button"
            className="icon-btn panel-collapse-btn"
            title="收起阅读助手"
            aria-label="收起阅读助手"
            onClick={props.onCollapse}
          >
            <IconSidebar />
          </button>
        )}
      </div>

      <nav className="tabs" data-tour="reader-tabs" role="tablist">
        {PANEL_TABS.map((t) => (
          <button
            key={t.key}
            className="tab"
            role="tab"
            data-tour={`reader-tab-${t.key}`}
            aria-selected={tab === t.key}
            data-active={tab === t.key}
            onClick={() => selectTab(t.key)}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </nav>

      <div style={{ display: tab === 'chat' ? 'contents' : 'none' }} inert={tab !== 'chat'}>
        <PanelBody {...props} tab="chat" active={props.active !== false && tab === 'chat'} />
      </div>
      {tab !== 'chat' && <PanelBody {...props} tab={tab} />}
    </aside>
  )
})
