import { useEffect, useMemo, useState } from 'react'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { IconBack, IconBot } from '../components/icons'
import { researchApi } from '../lib/researchApi'
import { applyEvent } from '../lib/researchReducer'
import { streamSubagentEvents, type StreamState } from '../lib/researchStream'
import { EMPTY_CHAT, type ChatState, type OpenFileTarget } from '../lib/researchTypes'
import { ApprovalPanel } from './ApprovalPanel'
import { Transcript } from './Transcript'

/** 打开一个子代理会话所需的地址信息。 */
export interface SubagentAddressView {
  parentSessionId: string
  childSessionId: string
  mode: string
  label: string
}

interface Props {
  address: SubagentAddressView
  projectId?: string
  onBack: () => void
  /** 点击正文文件引用 / 产物 chip 时打开右侧预览。 */
  onOpenFile?: (target: OpenFileTarget) => void
}

/**
 * 子代理的完整只读会话视图：在主区域用与普通会话相同的转录组件渲染，
 * 工具卡片 / 思考 / 计划 / 目标 / 产物预览一应俱全，支持审批与停止，
 * 但不接受继续输入（对齐 DSH one-shot 子代理语义）。
 *
 * 子代理是 agent 内部会话、不落产品库，事件走 /events/live 实时流。
 */
export function SubagentSessionView({ address, onBack, onOpenFile, projectId }: Props) {
  const [chat, setChat] = useState<ChatState>(EMPTY_CHAT)
  const [state, setState] = useState<StreamState>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const childId = address.childSessionId

  useEffect(() => {
    setChat(EMPTY_CHAT)
    setState('connecting')
    setError(null)
    const close = streamSubagentEvents(childId, 0, {
      onEvent: (event) => {
        if (event.type === 'replay.end') return
        setChat((prev) => applyEvent(prev, event))
      },
      onState: (next) => {
        setState(next)
        if (next === 'live') setError(null)
      },
      onError: (message) => setError(message),
    })
    return close
  }, [childId])

  useEffect(() => {
    if (!chat.running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [chat.running])

  const approval = chat.approvals[0]
  const approvalCommand = useMemo(() => {
    if (!approval?.callId) return undefined
    for (const turn of chat.turns) {
      const tool = turn.tools.find((item) => item.callId === approval.callId)
      const input = tool?.input
      if (input && typeof input === 'object') {
        const command = (input as Record<string, unknown>).command
        if (typeof command === 'string' && command.trim()) return command
      }
    }
    return undefined
  }, [approval, chat.turns])

  const answerApproval = async (outcome: 'allowed-once' | 'rejected') => {
    if (!approval) return
    await researchApi.respondSubagentApproval(childId, approval.requestId, outcome)
  }

  const stop = async () => {
    try {
      await researchApi.cancelSubagent(childId)
    } catch {
      setError('停止失败：研究 agent 未连接')
    }
  }

  const running = chat.running
  const modeText = address.mode === 'one-shot' ? '一次性子代理' : '可继续子代理'

  return (
    <div className="project-subagent-view">
      <header className="subagent-view-head">
        <button
          type="button"
          className="subagent-view-back"
          onClick={onBack}
          title="返回父会话"
        >
          <IconBack />
          <span>父会话</span>
        </button>
        <span className="subagent-view-icon" aria-hidden="true">
          <IconBot />
        </span>
        <span className="subagent-view-title" title={address.label}>
          {address.label}
        </span>
        <span className="subagent-view-meta">
          {modeText} · {running ? '运行中' : '已结束'}
        </span>
      </header>

      {error && state === 'error' && (
        <p className="session-banner" data-level="error">
          <span>{error}</span>
        </p>
      )}

      <ErrorBoundary
        title="子代理会话渲染失败"
        hint="这是子代理的完整执行记录，可返回父会话后重试。"
      >
        <Transcript
          projectId={projectId}
          chat={chat}
          now={now}
          loading={chat.turns.length === 0 && state !== 'offline'}
          onOpenFile={onOpenFile}
        />
      </ErrorBoundary>

      {approval ? (
        <ApprovalPanel
          approval={approval}
          command={approvalCommand}
          onAnswer={answerApproval}
        />
      ) : (
        <div className="subagent-readonly-composer" role="status">
          <span className="subagent-readonly-title">一次性执行记录</span>
          <span className="subagent-readonly-body">
            这是该子代理的完整执行记录，不接受继续输入。{running ? '如需中止，点右侧停止。' : ''}
          </span>
          {running && (
            <button
              type="button"
              className="subagent-readonly-stop"
              onClick={() => void stop()}
            >
              停止子代理
            </button>
          )}
        </div>
      )}
    </div>
  )
}