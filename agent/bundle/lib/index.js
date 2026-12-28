/**
 * Paperead research host.
 *
 * A deliberately small first slice: one HTTP/SSE surface over DSH sessions and
 * one echo tool. Later phases add the project brief, real tools and the Python
 * proxy; the wire shape here is already the one the React client consumes.
 */
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { NativeSessionBridge } from './native-bridge.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'research-host'
// `subagents` is optional: the minimal composition mounts this host without the
// subagent service, so it must be looked up at request time instead of injected.
export const inject = ['webServer', 'agents', 'commands']

const MAX_BODY_BYTES = 1_000_000
const MAX_HISTORY = 2_000
// 审批是同步阻塞的一轮工具调用：用户没在时限内回答就按 dsh 的 fail-closed 处理。
const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
  })
  res.end(body)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function sseWrite(res, event) {
  res.write(`id: ${event.seq}\n`)
  res.write(`data: ${JSON.stringify(event)}\n\n`)
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// 工具失败的说明通常在 tool-result 的文本块里，`event.data.error` 往往为空；
// 不透传出来，前端只能显示一个没有原因的“失败”。
function blockText(block, limit) {
  const content = Array.isArray(block?.content) ? block.content : []
  const text = content
    .filter((item) => item && typeof item === 'object' && item.type === 'text')
    .map((item) => item.text)
    .filter((item) => typeof item === 'string' && item)
    .join('\n')
  return text ? text.slice(0, limit) : undefined
}

function errorText(block) {
  return blockText(block, 600)
}

function resultText(block) {
  return blockText(block, 4000)
}

export function apply(ctx, config = {}) {
  const token = config.token || ''
  const defaultModel = config.defaultModel || 'deepseek-v4-flash'
  const agents = new Map()
  const streams = new Map()
  const history = new Map()
  const callNames = new Map()
  const nativeMode = process.env.PAPEREAD_AGENT_NATIVE_WEB === '1'
  const nativeBridge = nativeMode ? new NativeSessionBridge({
    home: process.env.DSH_HOME, apiBase: process.env.PAPEREAD_API_BASE,
    token: process.env.PAPEREAD_INTERNAL_TOKEN,
  }) : null
  const legacyMessages = new Map()
  const nativeTurn = new Set()
  const pendingNativeStart = new Map()
  function flushNativeStart(sid) {
    const event = pendingNativeStart.get(sid)
    if (!event) return
    pendingNativeStart.delete(sid)
    emit(sid, event)
  }
  if (nativeBridge) ctx.effect(() => () => nativeBridge.close())

  // The real Agent factory waits for serial agent/created listeners prior to
  // driving a root turn. Native UI roots cannot use our research tools until
  // the Python catalog has proven their exact project mapping.
  if (nativeBridge) ctx.on('agent/created', async ({ agent, source }) => {
    const sid = agent.session.id
    const header = agent.session.header
    if (agents.has(sid) || header.parentSession || header.origin) return
    await nativeBridge.register(sid, header.cwd, source)
    agents.set(sid, agent)
  })


  const authorized = (req) => {
    if (!token) return false
    const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '')
    return req.headers['x-agent-token'] === token || bearer === token
  }

  const emit = (sessionId, event) => {
    const events = history.get(sessionId) ?? []
    const seq = (events.at(-1)?.seq ?? 0) + 1
    const framed = { seq, at: Date.now(), ...event }
    events.push(framed)
    if (events.length > MAX_HISTORY) events.splice(0, events.length - MAX_HISTORY)
    history.set(sessionId, events)
    for (const res of streams.get(sessionId) ?? []) sseWrite(res, framed)
    try { nativeBridge?.enqueue(sessionId, framed) } catch (error) { console.warn("[native-bridge] durable queue write failed", error?.code || "unavailable") }
    return framed
  }

  const approvals = new Map()

  // dsh 的 approval 服务在没有应答者时一律 fail-closed（unavailable）。
  // 这里把提问接到产品 UI：agent 侧保持工具调用挂起，用户回答后继续同一轮。
  ctx.on('approval/request', (req, next) => {
    const session = req?.agent?.session
    if (!session) return next()
    if (nativeTurn.has(session.id)) return next()
    if (req.signal?.aborted) return Promise.resolve('cancelled')

    const requestId = randomUUID()
    const sid = session.id
    emit(sid, {
      type: 'approval.request',
      requestId,
      toolName: req.toolName,
      callId: req.callId,
      reason: req.reason,
    })

    return new Promise((resolve) => {
      const settle = (outcome) => {
        const entry = approvals.get(requestId)
        if (!entry) return
        approvals.delete(requestId)
        clearTimeout(entry.timer)
        req.signal?.removeEventListener('abort', entry.onAbort)
        emit(sid, { type: 'approval.resolved', requestId, outcome })
        resolve(outcome)
      }
      const onAbort = () => settle('cancelled')
      const timer = setTimeout(() => settle('unavailable'), APPROVAL_TIMEOUT_MS)
      approvals.set(requestId, { sessionId: sid, settle, timer, onAbort })
      req.signal?.addEventListener('abort', onAbort, { once: true })
    })
  })

  // In 0.4 the official assistant stream is a transient start/chunk/end
  // channel; the settled assistant/message persists all chunks at once.
  // Project live frames once into the existing Paperead SSE bridge.
  const liveAttempts = new Map()
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const sid = agent?.session?.id
    if (sid && pendingNativeStart.has(sid)) flushNativeStart(sid)
    if (!sid || !frame) return
    if (frame.type === 'start') {
      liveAttempts.set(frame.attemptId, { sid, turn: frame.turn, step: frame.step })
      return
    }
    const attempt = liveAttempts.get(frame.attemptId)
    if (!attempt || attempt.sid !== sid) return
    if (frame.type === 'end') {
      liveAttempts.delete(frame.attemptId)
      return
    }
    const chunk = frame.chunk
    if (!chunk) return
    const { turn, step } = attempt
    if (chunk.type === 'text-delta' && chunk.text) {
      emit(sid, { type: 'text.delta', turn, step, text: chunk.text })
    } else if (chunk.type === 'reasoning-delta' && chunk.text) {
      emit(sid, { type: 'reasoning.delta', turn, step, text: chunk.text })
    } else if (chunk.type === 'tool-call-delta') {
      emit(sid, { type: 'tool.draft', turn, step, callId: chunk.id,
        name: chunk.name, argumentsDelta: chunk.argumentsDelta })
    }
  })

  // DSH publishes the same durable event stream the session log records. The
  // mapping below is intentionally lossless enough for the spike UI and becomes
  // the canonical projection in A4.
  ctx.on('session/event', (session, event) => {
    const sid = session.id
    if (['tool/call','assistant/message','turn/end'].includes(event.type) && pendingNativeStart.has(sid)) flushNativeStart(sid)
    switch (event.type) {
      case 'user/message': {
        // Producer reminders are user-role messages; mirror only the actual user.
        if (event.data.source?.kind !== 'user') break
        const text = blockText(event.data, MAX_BODY_BYTES)
        const pending = legacyMessages.get(sid) || []
        const match = pending.indexOf(text)
        if (match >= 0) {
          pending.splice(match, 1)
          nativeTurn.delete(sid)
          flushNativeStart(sid)
        } else if (nativeBridge?.enrolled.has(sid)) {
          nativeTurn.add(sid)
          // Native attachments can start a turn without text; keep approval
          // ownership in the official UI and a visible attachment marker.
          emit(sid, { type: 'message.user', text: text || '[附件]' })
          flushNativeStart(sid)
        }
        break
      }
      case 'turn/start': {
        const start = { type: 'turn.start', turn: event.data.turn }
        // Native upstream commits turn/start just before the prompt. Paperead
        // transcript sorts by time, so emit the visible prompt first.
        if (nativeBridge?.enrolled.has(sid)) pendingNativeStart.set(sid, start)
        else emit(sid, start)
        break
      }
      case 'turn/end':
        emit(sid, {
          type: 'turn.end',
          turn: event.data.turn,
          reason: event.data.reason,
        })
        nativeTurn.delete(sid)
        break
      case 'tool/call': {
        const names = callNames.get(sid) ?? new Map()
        names.set(event.data.callId, event.data.name)
        callNames.set(sid, names)
        emit(sid, {
          type: 'tool.start',
          turn: event.data.turn,
          step: event.data.step,
          callId: event.data.callId,
          name: event.data.name,
          input: safeJson(event.data.arguments) ?? event.data.arguments,
        })
        break
      }
      case 'tool/result': {
        // Native 0.4 tool messages carry toolCallId on the message, not on
        // each content block. Keep the original meta on the matching card.
        const message = event.data.message
        const callId = message?.toolCallId
        const failed = Boolean(event.data.error) || message?.isError === true
        emit(sid, {
          type: 'tool.end',
          turn: event.data.turn,
          step: event.data.step,
          callId,
          name: callId ? callNames.get(sid)?.get(callId) ?? message?.source?.name : undefined,
          isError: failed,
          error: failed ? event.data.error?.reason || errorText(message) || event.data.error?.code : undefined,
          result: failed ? undefined : resultText(message),
          meta: event.data.meta,
        })
        break
      }
      case 'todo/write':
        emit(sid, { type: 'plan.update', items: event.data.todos })
        break
      // DSH 的 llm-retry / goal 事件本身是非 surface 事件（不进模型上下文），
      // 但官方客户端会通过下行流把它们渲染成“重试中/目标第几轮”。这里按
      // 同一语义转成自研事件，前端才能看到断网重试与长程轮次。
      case 'llm/retry': {
        const data = event.data ?? {}
        emit(sid, {
          type: 'llm.retry',
          turn: data.turn,
          step: data.step,
          provider: data.provider,
          mode: data.mode,
          retry: data.retry,
          maxRetries: data.maxRetries,
          delayMs: data.delayMs,
          failure: data.failure
            ? { code: data.failure.code, message: data.failure.message }
            : undefined,
        })
        break
      }
      case 'llm/retry-started':
        emit(sid, {
          type: 'llm.retry.started',
          turn: event.data?.turn,
          step: event.data?.step,
          retry: event.data?.retry,
        })
        break
      case 'goal/change': {
        const data = event.data ?? {}
        const goal = data.goal ?? null
        emit(sid, {
          type: 'goal.change',
          operation: data.operation,
          // DSH 把轮次计数放在 change 顶层，不在 goal 快照里。
          roundsStarted: data.operation === 'clear' ? 0 : Number(data.roundsStarted) || 0,
          goal: goal
            ? {
                id: goal.id,
                revision: goal.revision,
                objective: goal.objective,
                phase: goal.phase,
                maxGoalRounds: goal.maxGoalRounds,
                blockedReason: goal.blockedReason,
              }
            : null,
        })
        break
      }
      case 'permission/preset':
        emit(sid, { type: 'permission.update', preset: event.data.preset })
        break
      case 'session/title':
        emit(sid, {
          type: 'title.update',
          title: event.data.title,
          source: event.data.source?.kind,
        })
        break
      default:
        break
    }
  })

  async function ensureAgent(sessionId, cwd) {
    const existing = ctx.agents.get(sessionId)
    if (existing) return existing
    if (agents.has(sessionId)) return agents.get(sessionId)

    const pending = (async () => {
      // A resumed process has the session on disk but no live agent; try the
      // persistence path first, and fall back to a fresh session on first use.
      try {
        const handle = await ctx.agents.resume({
          resumeSessionId: sessionId,
          agentOptions: {
            provider: 'deepseek-official',
            model: defaultModel,
          },
        })
        agents.set(sessionId, handle.agent)
        return handle.agent
      } catch {
        const handle = await ctx.agents.create({
          sessionId,
          meta: { cwd: cwd || process.cwd() },
          agentOptions: {
            provider: 'deepseek-official',
            model: defaultModel,
          },
        })
        agents.set(sessionId, handle.agent)
        return handle.agent
      }
    })().catch((error) => {
      agents.delete(sessionId)
      throw error
    })

    agents.set(sessionId, pending)
    return pending
  }

  ctx.webServer.register({
    kind: 'prefix',
    path: '/v1',
    // New DSH requires a web-auth policy on routes. This internal loopback
    // bridge continues to authenticate its existing per-process secret.
    auth: request => {
      const url = new URL(String(request.url || '/'), 'http://127.0.0.1')
      if (request.method === 'GET' && url.pathname === '/v1/health') return 'anonymous'
      return authorized(request) ? 'anonymous' : 'deny'
    },
    handler: async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = url.pathname

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET,POST,OPTIONS',
          'access-control-allow-headers': 'content-type,authorization,x-agent-token',
        })
        return res.end()
      }

      if (pathname === '/v1/health' && req.method === 'GET') {
        return json(res, 200, {
          ok: true,
          pid: process.pid,
          sessions: ctx.agents.list().filter(agent => agents.has(agent.id)).length,
          version: '0.0.0-a0',
        })
      }

      if (!authorized(req)) return json(res, 401, { error: 'unauthorized' })

      if (pathname === '/v1/session-search' && req.method === 'POST') {
        try {
          const body = await readJson(req)
          const query = typeof body.query === 'string' ? body.query.trim() : ''
          const ids = body.sessionIds
          if (!query || query.length > 256 || !Array.isArray(ids) || ids.length > 10000 ||
              ids.some(id => typeof id !== 'string' || id.length > 128))
            return json(res, 400, { error: 'invalid search' })
          const searchService = ctx.get('sessionSearch')
          if (!searchService) return json(res, 503, { error: 'search unavailable' })
          if (!ids.length) return json(res, 200, { items: [], complete: true })
          const result = await searchService.search({ query, includeSessionIds: ids,
            fields: ['title', 'prompt', 'response'], limit: 30 })
          return json(res, 200, { items: result.items.map(hit => ({
            sessionId: hit.sessionId, snippet: hit.match?.snippet || ''
          })), complete: result.complete })
        } catch (error) {
          return json(res, 503, { error: String(error?.message || error) })
        }
      }

      // Native Settings uses the upstream live forms service and config editor.
      if (pathname === '/v1/native/settings/permission' && ['GET', 'POST'].includes(req.method)) {
        const settings = ctx.get('settings')
        if (process.env.PAPEREAD_AGENT_NATIVE_WEB !== '1' || !settings)
          return json(res, 404, { error: 'native settings unavailable' })
        try {
          let descriptor = settings.describe({ redactSecrets: true }).find(item => item.ns === 'permission')
          if (!descriptor) throw new Error('native permission settings unavailable')
          if (req.method === 'POST') {
            const body = await readJson(req)
            if (!['read-only', 'workspace-write'].includes(body.defaultPreset))
              return json(res, 400, { error: 'unsupported default preset' })
            await settings.update('permission', { defaultPreset: body.defaultPreset }, descriptor.revision)
            descriptor = settings.describe({ redactSecrets: true }).find(item => item.ns === 'permission')
          }
          return json(res, 200, { writable: settings.writable, value: descriptor.value, revision: descriptor.revision })
        } catch (error) {
          return json(res, 409, { error: String(error?.message || error) })
        }
      }

      // Native preview only: callers must use the already authenticated
      // Paperead bridge. The workspace registry checks the persisted session.
      // No token is printed or surfaced from the public health endpoint.
      if (pathname === '/v1/native/workspace' && req.method === 'POST') {
        const registry = ctx.get('workspaceRegistry')
        if (process.env.PAPEREAD_AGENT_NATIVE_WEB !== '1' || !registry)
          return json(res, 404, { error: 'native workspace unavailable' })
        try {
          const body = await readJson(req)
          const { sessionId, cwd, title } = body
          if (typeof sessionId !== 'string' || !/^(?:[a-f0-9]{32}|s_[a-f0-9]{12}|(?:session-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(sessionId) ||
              typeof cwd !== 'string' || !cwd || !agents.has(sessionId))
            return json(res, 400, { error: 'existing Paperead session required' })
          const active = await agents.get(sessionId)
          if (!active?.session?.header?.cwd || await realpath(active.session.header.cwd) !== await realpath(cwd))
            return json(res, 409, { error: 'session workspace mismatch' })
          await nativeBridge.register(sessionId, cwd, 'resume')
          const workspace = await registry.resolveByPath(cwd) || await registry.create(cwd, typeof title === 'string' ? title : 'Paperead')
          await workspace.attachSession(sessionId)
          if (!workspace.sessionIds.includes(sessionId)) throw new Error('session is not indexed')
          const entries = []
          ctx.emit(ctx.webServer, 'webserver/entry-url', ctx.webServer.getOrigin(), entries)
          const entry = entries.find(item => item.open && item.url)
          if (!entry) throw new Error('native authentication is unavailable')
          res.setHeader('Cache-Control', 'no-store')
          return json(res, 200, { sessionId, linked: true, loginUrl: entry.url })
        } catch (error) {
          return json(res, 409, { error: String(error?.message || error) })
        }
      }

      if (pathname === '/v1/native/session' && req.method === 'POST') {
        const registry = ctx.get('workspaceRegistry')
        if (!nativeBridge || !registry) return json(res, 404, { error: 'native workspace unavailable' })
        try {
          const body = await readJson(req)
          const cwd = await realpath(String(body.cwd || ''))
          const sessionId = randomUUID().replaceAll('-', '')
          // The upstream agent/created hook registers this exact root before
          // any model/tool request. Do not reserve a catalog row before boot.
          const handle = await ctx.agents.create({ sessionId, meta: { cwd },
            agentOptions: { provider: 'deepseek-official', model: defaultModel } })
          agents.set(sessionId, handle.agent)
          const projectId = nativeBridge.projects.get(sessionId)
          if (!projectId) throw new Error('native project registration unavailable')
          const workspace = await registry.resolveByPath(cwd) || await registry.create(cwd, String(body.title || 'Paperead'))
          await workspace.attachSession(sessionId)
          return json(res, 201, { sessionId, projectId })
        } catch (error) {
          return json(res, 409, { error: String(error?.message || error) })
        }
      }

      if (pathname === '/v1/sessions' && req.method === 'POST') {
        try {
          const body = await readJson(req)
          if (!body.sessionId) return json(res, 400, { error: 'sessionId is required' })
          const agent = await ensureAgent(body.sessionId, body.cwd)
          return json(res, 200, { sessionId: agent.id, cwd: body.cwd || process.cwd() })
        } catch (error) {
          return json(res, 500, { error: String(error?.message || error) })
        }
      }

      if (pathname === '/v1/sessions' && req.method === 'GET') {
        return json(res, 200, {
          sessions: ctx.agents.list().filter(agent => agents.has(agent.id)).map((agent) => {
            const titles = (history.get(agent.id) ?? []).filter((event) => event.type === 'title.update')
            return {
              sessionId: agent.id,
              status: agent.status,
              title: titles.at(-1)?.title,
            }
          }),
        })
      }

      const commandsMatch = pathname.match(/^\/v1\/sessions\/([^/]+)\/commands$/)
      if (commandsMatch) {
        const sessionId = decodeURIComponent(commandsMatch[1])
        const agent = ctx.agents.get(sessionId)
        if (!agent) return json(res, 404, { error: 'session not found' })
        if (req.method === 'GET') {
          return json(res, 200, { items: ctx.commands.list(agent) })
        }
        if (req.method === 'POST') {
          try {
            const body = await readJson(req)
            const line = typeof body.line === 'string' ? body.line.trim() : ''
            if (!line.startsWith('/')) return json(res, 400, { error: 'line must start with /' })
            if (agent.status === 'running') return json(res, 409, { error: 'agent is running' })
            const controller = new AbortController()
            const execution = await ctx.commands.execute(agent, line, [], controller.signal)
            if (!execution) return json(res, 400, { error: 'unknown command' })
            return json(res, 200, {
              name: line.slice(1).split(/\s+/)[0],
              commandId: execution.commandId,
              kind: execution.result.kind,
              text: execution.result.text,
            })
          } catch (error) {
            return json(res, 500, { error: String(error?.message || error) })
          }
        }
      }

      const messageMatch = pathname.match(/^\/v1\/sessions\/([^/]+)\/messages$/)
      if (messageMatch && req.method === 'POST') {
        const sessionId = decodeURIComponent(messageMatch[1])
        try {
          const body = await readJson(req)
          if (typeof body.text !== 'string' || !body.text.trim()) {
            return json(res, 400, { error: 'text is required' })
          }
          const agent = await ensureAgent(sessionId, body.cwd)
          if (nativeBridge) {
            const pending = legacyMessages.get(sessionId) || []
            pending.push(body.text)
            legacyMessages.set(sessionId, pending)
          }
          agent.followup(
            createUserMessage({
              content: [{ type: 'text', text: body.text }],
              source: { kind: 'user' },
            }),
          )
          return json(res, 202, { sessionId, accepted: true })
        } catch (error) {
          return json(res, 500, { error: String(error?.message || error) })
        }
      }

      const cancelMatch = pathname.match(/^\/v1\/sessions\/([^/]+)\/cancel$/)
      if (cancelMatch && req.method === 'POST') {
        const sessionId = decodeURIComponent(cancelMatch[1])
        const agent = ctx.agents.get(sessionId)
        if (!agent) return json(res, 404, { error: 'session not found' })
        agent.cancel({ kind: 'user' })
        return json(res, 202, { sessionId, cancelled: true })
      }

      const approvalMatch = pathname.match(/^\/v1\/sessions\/([^/]+)\/approvals\/([^/]+)$/)
      if (approvalMatch && req.method === 'POST') {
        const sessionId = decodeURIComponent(approvalMatch[1])
        const requestId = decodeURIComponent(approvalMatch[2])
        const entry = approvals.get(requestId)
        if (!entry || entry.sessionId !== sessionId) {
          return json(res, 404, { error: 'approval not found' })
        }
        try {
          const body = await readJson(req)
          const outcome =
            body.outcome === 'allowed-once' || body.outcome === 'rejected'
              ? body.outcome
              : ''
          if (!outcome) return json(res, 400, { error: 'invalid outcome' })
          entry.settle(outcome)
          return json(res, 200, { ok: true, requestId, outcome })
        } catch (error) {
          return json(res, 400, { error: String(error?.message || error) })
        }
      }

      const subagentsMatch = pathname.match(/^\/v1\/sessions\/([^/]+)\/subagents$/)
      if (subagentsMatch && req.method === 'GET') {
        const sessionId = decodeURIComponent(subagentsMatch[1])
        try {
          const runtime = ctx.get('subagents')
          if (!runtime) return json(res, 200, { subagents: [] })
          const rows = (await runtime.listDescendants(sessionId)).filter(row => row.parentId === sessionId)
          const subagents = rows
            .filter((row) => row.kind === 'child')
            .map((row) => ({
              id: row.id,
              mode: row.mode,
              label: row.label ?? '',
              // active/inactive 是子代理自己的生命周期；live status 用于运行中轮询。
              activity: row.activity,
              hasChildren: Boolean(row.hasChildren),
              status: ctx.agents.get(row.id)?.status ?? 'inactive',
            }))
          return json(res, 200, { subagents })
        } catch (error) {
          return json(res, 500, { error: String(error?.message || error) })
        }
      }

      const eventsMatch = pathname.match(/^\/v1\/sessions\/([^/]+)\/events$/)
      if (eventsMatch && req.method === 'GET') {
        const sessionId = decodeURIComponent(eventsMatch[1])
        const after = Number(url.searchParams.get('after') || 0)
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
          'access-control-allow-origin': '*',
        })
        res.write('retry: 1000\n\n')

        const replay = (history.get(sessionId) ?? []).filter((event) => event.seq > after)
        for (const event of replay) sseWrite(res, event)

        const set = streams.get(sessionId) ?? new Set()
        set.add(res)
        streams.set(sessionId, set)
        const timer = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 15_000)
        const cleanup = () => {
          clearInterval(timer)
          set.delete(res)
          if (!set.size) streams.delete(sessionId)
        }
        req.on('close', cleanup)
        res.on('close', cleanup)
        return
      }

      return json(res, 404, { error: 'not found' })
    },
  })
}
