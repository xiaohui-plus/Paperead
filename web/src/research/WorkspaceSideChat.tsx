import { useCallback, useEffect, useRef, useState } from 'react'
import { IconChat, IconPlus, IconShield } from '../components/icons'
import { researchApi, type ProjectFile, type ProjectKind, type SendMeta, type SessionSummary } from '../lib/researchApi'
import { ensureResearchModel } from '../lib/researchModel'
import type { OpenFileTarget } from '../lib/researchTypes'
import { Composer } from './Composer'
import { SessionView } from './SessionView'
import type { SubagentAddressView } from './SubagentSessionView'
import './workspace-side-chat.css'

interface Props {
  projectId: string
  mainSessionId: string | null
  sessions: SessionSummary[]
  kind: ProjectKind
  workspaceName?: string
  onPickWorkspace: () => void
  onCreated: (session: SessionSummary) => void
  onSessionMeta: (id: string, patch: { title?: string; running?: boolean }) => void
  onFilesUploaded: (items: ProjectFile[]) => void
  onOpenSettings: () => void
  onOpenFile: (target: OpenFileTarget) => void
  onOpenSubagent: (address: SubagentAddressView) => void
  newChatRequest?: number
}

/** A separate temporary composer; only explicit submission creates a real
 * session. Switching/collapsing/closing this panel never cancels that session. */
export function WorkspaceSideChat({
  projectId, mainSessionId, sessions, kind, workspaceName,
  onCreated, onSessionMeta, onOpenSettings, onOpenFile, onOpenSubagent,
  newChatRequest = 0,
}: Props) {
  const [selected, setSelected] = useState<SessionSummary | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [contextId, setContextId] = useState<string | undefined>()
  const [seed, setSeed] = useState<{ key: number; text: string }>()
  const [draftKey, setDraftKey] = useState(0)
  const generation = useRef(0)
  const sendingRef = useRef(false)
  const requestRef = useRef(newChatRequest)
  const reset = useCallback(() => {
    generation.current += 1
    setSelected(null)
    setContextId(undefined)
    setError('')
    setSeed(undefined)
    setDraftKey(key => key + 1)
  }, [])

  useEffect(() => {
    if (newChatRequest === requestRef.current) return
    requestRef.current = newChatRequest
    reset()
  }, [newChatRequest, reset])

  useEffect(() => {
    // Promoting an independent side session to the main pane detaches only
    // its duplicated UI stream. The agent keeps running under its own ID.
    if (selected?.id && selected.id === mainSessionId) reset()
  }, [selected?.id, mainSessionId, reset])

  const active = selected && (sessions.find(item => item.id === selected.id) ?? selected)
  const meta = useCallback((patch: { title?: string; running?: boolean }) => {
    if (selected && selected.id !== mainSessionId) onSessionMeta(selected.id, patch)
  }, [selected, mainSessionId, onSessionMeta])

  const create = async (text: string, sendMeta: SendMeta) => {
    const value = text.trim()
    if (!value || sendingRef.current) return
    // Capture current main ID once at user submission, not after async work.
    const sourceId = mainSessionId || undefined
    const currentGeneration = generation.current
    sendingRef.current = true
    setSending(true)
    setError('')
    let row: SessionSummary | null = null
    try {
      const modelProblem = await ensureResearchModel()
      if (modelProblem) throw new Error(modelProblem)
      row = await researchApi.createSession(projectId, value.slice(0, 40))
      onCreated(row)
      if (generation.current === currentGeneration) {
        setSelected(row)
        setContextId(sourceId)
      }
      await researchApi.sendMessage(row.id, value, {
        ...sendMeta, scope: 'readonly', sideChat: true, contextSessionId: sourceId,
      })
      if (generation.current === currentGeneration) setContextId(undefined)
    } catch (err) {
      if (generation.current === currentGeneration) {
        const message = err instanceof Error ? err.message : '无法创建侧边会话'
        setError(message === 'AGENT_UNAVAILABLE'
          ? '研究 agent 未连接，问题已保留在会话历史中；连接后可以继续。'
          : message)
        // No new session was created; restore the draft rather than lose it.
        if (!row) setSeed({ key: Date.now(), text: value })
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  if (active) return <div className="workspace-side-chat" data-side-chat-session={active.id}>
    <header className="workspace-side-chat-session">
      <IconChat /><strong title={active.title}>{active.title}</strong>
      <span className="workspace-side-chat-readonly" title="独立只读对话"><IconShield /> 只读</span>
      <button type="button" title="新建侧边对话" aria-label="新建侧边对话" disabled={sending} onClick={reset}><IconPlus /></button>
    </header>
    {error && <p role="status" className="workspace-side-chat-error">{error}</p>}
    <SessionView key={active.id} session={active} initialText={null} onInitialTextConsumed={() => undefined} onMeta={meta}
      kind={kind} hideSubagentToggle sideChat sideChatBusy={sending} contextSessionId={contextId}
      onOpenSettings={onOpenSettings} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent}
      workspaceName={workspaceName} />
  </div>

  return <div className="workspace-side-chat workspace-side-chat-new" data-side-chat-session="">
    <div className="workspace-side-chat-intro">
      <span className="workspace-side-chat-icon"><IconChat /></span>
      <h2>侧边对话</h2>
      <p>随时展开独立讨论，不打断主会话正在进行的任务。</p>
      <p className="workspace-side-chat-context">{mainSessionId
        ? '首次发送时带入主会话最近已记录的对话作为参考，不改动主会话。'
        : '在同一项目内快速提问，发出消息后才创建独立会话。'}</p>
      <span className="workspace-side-chat-badge"><IconShield /> 只读讨论 · 独立会话</span>
      {error && <p role="alert" className="workspace-side-chat-error">{error}</p>}
    </div>
    <Composer key={draftKey} kind={kind} projectId={projectId} running={false} sideChat submitting={sending}
      placeholder="问一个有关当前研究的问题…" seed={seed} hint={sending ? '正在创建侧边对话…' : undefined}
      onSend={(text, sendMeta) => void create(text, sendMeta)} onStop={() => undefined}
      onOpenSettings={onOpenSettings} workspaceName={workspaceName} />
  </div>
}
