import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChatNav } from '../components/ChatNav'
import { IconChat } from '../components/icons'
import type { ChatState, OpenFileTarget } from '../lib/researchTypes'
import { TurnBlock } from './TurnBlock'

/** 超过约 10 行就折起，避免用户粘贴长提示时把会话流撑得很长。 */
const COLLAPSED_HEIGHT = 180
/** 分栏/窗口拉窄后字号换行变多，阈值同步收紧，尽量少占竖向空间。 */
const NARROW_COLLAPSED_HEIGHT = 132

function collapsedHeight(width: number): number {
  return width > 0 && width < 560 ? NARROW_COLLAPSED_HEIGHT : COLLAPSED_HEIGHT
}

function MessageBubble({ text }: { text: string }) {
  const bubble = useRef<HTMLDivElement>(null)
  const lastWidth = useRef(0)
  const [expanded, setExpanded] = useState(false)
  const [collapsible, setCollapsible] = useState(false)

  useLayoutEffect(() => {
    const element = bubble.current
    if (!element) return
    // scrollHeight 始终是完整内容高度，收起状态下也能测出是否超过阈值。
    setCollapsible(element.scrollHeight > collapsedHeight(element.clientWidth) + 1)
  }, [text, expanded])

  useEffect(() => {
    const element = bubble.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let timer: number | undefined
    const measure = () => {
      const width = element.clientWidth
      const previous = lastWidth.current
      lastWidth.current = width
      setCollapsible(element.scrollHeight > collapsedHeight(width) + 1)
      // Recompute once the divider settles rather than updating every bubble
      // (and its React state) on every resize frame.
      if (previous > 0 && width < previous - 80) setExpanded(false)
    }
    const observer = new ResizeObserver(() => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(measure, 100)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [text])

  return (
    <>
      <div
        ref={bubble}
        className={`chat-bubble${
          collapsible && !expanded ? ' is-collapsed' : ''
        }`}
      >
        {text}
      </div>
      {collapsible && (
        <button
          type="button"
          className="chat-bubble-toggle"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? '收起' : '展示更多'}
        </button>
      )}
    </>
  )
}

interface Props {
  chat: ChatState
  projectId?: string
  now: number
  /** 历史快照还在加载：不要把空会话文案误显示成“开始这段会话”。 */
  loading?: boolean
  /**
   * 每次发送递增：把刚发出的消息滚到正文顶部，让思考流在下方自上而下展开。
   * 发送后不再自动吸底，直到用户自己滚回底部。
   */
  anchorRequest?: number
  /** 点击正文文件引用 / 产物 chip 时打开右侧预览。 */
  onOpenFile?: (target: OpenFileTarget) => void
}

type Row =
  | {
      kind: 'message'
      id: string
      at: number
      text: string
      mode?: string
      scope?: string
    }
  | { kind: 'turn'; id: string; at: number; turn: ChatState['turns'][number] }

function buildRows(chat: ChatState): Row[] {
  const rows: Row[] = chat.messages.map((message) => ({
    kind: 'message',
    id: message.id,
    at: message.at,
    text: message.text,
    mode: message.mode,
    scope: message.scope,
  }))
  for (const turn of chat.turns) {
    rows.push({
      kind: 'turn',
      id: `turn-${turn.turn}`,
      at: turn.startedAt,
      turn,
    })
  }
  return rows.sort((a, b) => a.at - b.at)
}

/** 转写：用户消息 → 助手轮次；只有停在底部时才自动跟随。 */
export function Transcript({
  chat,
  now,
  loading = false,
  anchorRequest = 0,
  onOpenFile,
  projectId,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  /** 发送后：先跟随内容增长把消息推到顶部，到达顶部后锁定，思考流在下方展开。 */
  const holdTop = useRef(false)
  /** 本次发送要跟踪的消息 id；null 表示不在置顶跟踪中。 */
  const anchorId = useRef<string | null>(null)
  const anchorDone = useRef(anchorRequest)
  const rows = useMemo(() => buildRows(chat), [chat])
  // 导航只认用户提问：一轮提问一个圆点，助手回答不参与
  const navItems = useMemo(
    () =>
      chat.messages
        .slice()
        .sort((a, b) => a.at - b.at)
        .map((message) => ({ id: message.id, text: message.text })),
    [chat.messages],
  )

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    // 已把本轮消息钉在顶部，思考流继续增长时不要再把它顶走。
    if (holdTop.current) return
    // 跟踪刚发送的消息：还没到视口顶部就继续吸底，让新内容把它往上推；
    // 一旦到达（或越过）顶部，就对到顶部并锁定。
    if (anchorId.current) {
      const node = element.querySelector<HTMLElement>(
        `[data-chat-nav-item="${anchorId.current}"]`,
      )
      if (!node) {
        anchorId.current = null
      } else {
        const delta =
          node.getBoundingClientRect().top - element.getBoundingClientRect().top
        if (delta <= 2) {
          element.scrollTop += delta - 6
          holdTop.current = true
          anchorId.current = null
          return
        }
      }
      element.scrollTop = element.scrollHeight
      return
    }
    if (stick.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [rows])

  useLayoutEffect(() => {
    if (!anchorRequest || anchorRequest === anchorDone.current) return
    anchorDone.current = anchorRequest
    const last = [...chat.messages].reverse().find((message) => message.local)
    if (!last) return
    // 标记本轮要置顶的消息，由上面的 effect 在内容增长过程中推进并锁定。
    anchorId.current = last.id
    holdTop.current = false
    stick.current = true
  }, [anchorRequest, chat.messages])

  // User input wins over the current streamed-answer pin. Programmatic
  // scroll events alone must not cancel it, but wheel/touch/keyboard should.
  const releaseScrollAnchor = () => {
    anchorId.current = null
    holdTop.current = false
    stick.current = false
  }

  const onScroll = () => {
    const element = scroller.current
    if (!element) return
    const atBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < 140
    stick.current = atBottom
    // 还在跟踪刚发送的消息时，滚动都是程序化吸底/对齐触发的，不要因此取消锚定。
    if (anchorId.current !== null) return
    // 锁定之后用户自己滚回底部，才恢复吸底、继续跟随最新思考。
    if (atBottom) holdTop.current = false
  }

  if (loading && rows.length === 0 && chat.notices.length === 0) {
    return (
      <div className="project-transcript" data-loading="true">
        <IconChat />
        <p>正在加载会话历史…</p>
      </div>
    )
  }

  if (rows.length === 0 && chat.notices.length === 0) {
    return (
      <div className="project-transcript">
        <IconChat />
        <p>开始这段会话</p>
        <span>描述研究问题，或先在左侧上传一份文献。</span>
      </div>
    )
  }

  return (
    <div
      className="project-transcript-wrap"
      data-nav={navItems.length > 3 ? 'on' : undefined}
    >
      <ChatNav
        items={navItems}
        scrollRef={scroller}
        contentSelector=".project-transcript-body"
      />
      <div className="project-transcript-scroll" ref={scroller} onScroll={onScroll}
        onWheelCapture={event => { if (event.deltaY < 0) releaseScrollAnchor() }}
        onTouchStart={releaseScrollAnchor}
        onKeyDown={event => { if (['PageUp', 'ArrowUp', 'Home'].includes(event.key)) releaseScrollAnchor() }}
        onPointerDown={event => {
          const box = event.currentTarget
          const rect = box.getBoundingClientRect()
          if (event.pointerType === 'mouse' && event.clientX >= rect.right - 12) releaseScrollAnchor()
        }}>
        <div className="project-transcript-body">
          {rows.map((row) =>
            row.kind === 'message' ? (
              <div
                className="chat-message"
                key={row.id}
                data-chat-nav-item={row.id}
              >
                <MessageBubble text={row.text} />
              </div>
            ) : (
              <TurnBlock key={row.id} turn={row.turn} now={now} onOpenFile={onOpenFile} projectId={projectId} />
            ),
          )}
          {chat.notices.map((notice) => (
            <p className="chat-notice" data-level={notice.level} key={notice.id}>
              {notice.text}
            </p>
          ))}
        </div>
      </div>
    </div>
  )
}
