/**
 * SSH tool family.
 *
 * Wire-level work (spawning ssh/scp, host validation, output caps) lives in
 * ./transport.js; this module owns the session protocol, sandbox-policy gating
 * and the model-facing tool definitions. The seven tool names and their
 * contracts are unchanged so existing prompts and tests keep working.
 */
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  authHint,
  clampInt,
  createSshTransport,
  createTransferRegistry,
  findFailure,
  normalizeTerminal,
  MAX_READ_CHARS,
  missingBinaryHint,
} from './transport.js'

export const name = 'research-ssh'
export const inject = ['tools', 'sandboxPolicy']

const DEFAULT_READ_WAIT_MS = 1_000
const MAX_READ_WAIT_MS = 30_000
const SESSION_BUFFER_CHARS = 512 * 1024
const MAX_SESSIONS_PER_AGENT = 4
const INITIAL_OUTPUT_CHARS = 8_000

function transportFor(args) {
  return createSshTransport({
    id: 'ad-hoc',
    transport: {
      type: 'ssh',
      host: args.host,
      user: args.user,
      port: args.port,
      identity: args.identity,
    },
    shell: 'auto',
    scheduler: 'auto',
  })
}

function textOf(parts) {
  return parts.filter(Boolean).join('\n')
}

export function apply(ctx) {
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const sessions = new Map()
  const transfers = createTransferRegistry()
  let sequence = 0

  function policyOf(exec) {
    return sandboxPolicy?.resolve({ session: exec?.agent?.session }) || {}
  }

  function assertAllowed(exec) {
    const policy = policyOf(exec)
    if (policy.mode === 'read-only') {
      throw new Error(
        '当前是只读模式：SSH 只能在远端执行命令或传输文件会改动远端/本地，请先切换到「工作区写入」或「完全权限」。',
      )
    }
    return policy
  }

  async function canonize(target) {
    try {
      return await realpath(target)
    } catch {}
    try {
      return join(await realpath(dirname(target)), basename(target))
    } catch {
      return resolve(target)
    }
  }

  async function localPathFor(exec, input, label) {
    const raw = String(input ?? '').trim()
    if (!raw) throw new Error(`${label} 不能为空。`)
    const policy = policyOf(exec)
    const root = policy.workspaceRoot || process.cwd()
    const target = isAbsolute(raw) ? raw : resolve(root, raw)
    if (policy.mode === 'danger-full-access') return target
    const canonRoot = await canonize(root)
    const canon = await canonize(target)
    if (canon !== canonRoot && !canon.startsWith(canonRoot + sep)) {
      throw new Error(
        `${label} ${target} 不在当前会话工作区 ${canonRoot} 内；SSH 传输只允许访问会话工作区，如需更宽范围请切换到「完全权限」。`,
      )
    }
    return canon
  }

  function sessionsOf(agent) {
    return [...sessions.values()].filter((session) => session.agent === agent)
  }

  function sessionOf(exec, rawId) {
    const id = String(rawId ?? '').trim()
    const session = sessions.get(id)
    if (!session) throw new Error(`没有找到 SSH 会话 ${id || '(空)'}；用 ssh_list 查看当前会话。`)
    if (session.agent !== exec.agent) throw new Error('该 SSH 会话属于另一个 agent，不能访问。')
    return session
  }

  function notify(session) {
    for (const waiter of session.waiters) waiter()
  }

  function append(session, chunk) {
    const text = normalizeTerminal(chunk.toString('utf8'))
    if (!text) return
    session.buffer += text
    session.total += text.length
    if (session.buffer.length > SESSION_BUFFER_CHARS) {
      const drop = session.buffer.length - SESSION_BUFFER_CHARS
      session.buffer = session.buffer.slice(drop)
      session.bufferStart += drop
    }
    notify(session)
  }

  function pendingChars(session) {
    return session.bufferStart + session.buffer.length - session.cursor
  }

  function waitForOutput(session, waitMs) {
    if (pendingChars(session) > 0 || session.closed) return Promise.resolve()
    const timeout = clampInt(waitMs, 0, MAX_READ_WAIT_MS, DEFAULT_READ_WAIT_MS)
    if (!timeout) return Promise.resolve()
    return new Promise((settle) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        session.waiters.delete(finish)
        clearTimeout(timer)
        settle()
      }
      const timer = setTimeout(finish, timeout)
      session.waiters.add(finish)
    })
  }

  function drain(session, maxChars = MAX_READ_CHARS) {
    const start = Math.max(session.cursor, session.bufferStart)
    const dropped = start - session.cursor
    const from = start - session.bufferStart
    const text = session.buffer.slice(from, from + maxChars)
    session.cursor = start + text.length
    return {
      text,
      dropped,
      remaining: pendingChars(session),
      clipped: text.length >= maxChars && pendingChars(session) > 0,
    }
  }

  function closeSession(session) {
    if (!session.closed) {
      session.closed = true
      try {
        session.child.stdin?.end()
      } catch {}
      try {
        session.child.kill()
      } catch {}
    }
    sessions.delete(session.id)
  }

  async function openSession(exec, args) {
    const agent = exec.agent
    const mine = sessionsOf(agent)
    if (mine.length >= MAX_SESSIONS_PER_AGENT) {
      throw new Error(
        `当前 agent 已有 ${mine.length} 个 SSH 会话（上限 ${MAX_SESSIONS_PER_AGENT}），先 ssh_close 不再需要的会话：${mine
          .map((session) => session.id)
          .join(', ')}。`,
      )
    }

    const transport = transportFor(args)

    let child
    try {
      child = transport.spawnShell()
    } catch (error) {
      throw new Error(missingBinaryHint(error) || `无法启动 ssh：${error.message}`)
    }

    const id = `ssh${++sequence}`
    const session = {
      id,
      host: transport.conn.host,
      target: transport.conn.target,
      agent,
      child,
      closed: false,
      exitCode: null,
      buffer: '',
      bufferStart: 0,
      total: 0,
      cursor: 0,
      createdAt: Date.now(),
      waiters: new Set(),
      lastError: '',
    }
    sessions.set(id, session)

    let spawnError = null
    child.once('error', (error) => {
      spawnError = error
      session.closed = true
      session.lastError = missingBinaryHint(error) || error.message
      notify(session)
    })
    child.stdout?.on('data', (chunk) => append(session, chunk))
    child.stderr?.on('data', (chunk) => append(session, chunk))
    child.once('close', (code) => {
      session.closed = true
      session.exitCode = code
      notify(session)
    })
    child.stdin?.on('error', () => {})

    if (exec.signal) {
      const onAbort = () => {
        session.lastError = session.lastError || '调用被取消。'
        closeSession(session)
      }
      if (exec.signal.aborted) onAbort()
      else exec.signal.addEventListener('abort', onAbort, { once: true })
    }

    await waitForOutput(session, 2_500)
    const initial = drain(session, INITIAL_OUTPUT_CHARS)
    const failure = findFailure(initial.text)

    if (session.closed || failure) {
      if (!session.closed) {
        await waitForOutput(session, 800)
        const rest = drain(session, INITIAL_OUTPUT_CHARS)
        initial.text += rest.text
      }
      const detail = initial.text.trim() || session.lastError || (spawnError ? spawnError.message : '')
      closeSession(session)
      throw new Error(
        `SSH 会话未能建立${session.exitCode === null ? '' : `（exit ${session.exitCode}）`}${detail ? `：\n${detail}` : '。'}${authHint(detail)}`,
      )
    }

    return {
      sessionId: id,
      host: session.host,
      target: session.target,
      pending: !initial.text.trim(),
      initialOutput: initial.text.trim(),
    }
  }

  async function execOnHost(exec, args) {
    assertAllowed(exec)
    const transport = transportFor(args)
    return transport.exec(args.command, {
      cwd: args.cwd,
      tty: args.tty === true,
      timeoutMs: args.timeoutMs,
      signal: exec.signal,
    })
  }

  async function transfer(exec, args) {
    assertAllowed(exec)
    const localPath = await localPathFor(exec, args.localPath, 'localPath')
    const transport = transportFor(args)
    const meta = {
      direction: args.direction === 'download' ? 'download' : 'upload',
      host: transport.conn.host,
      target: transport.conn.target,
      localPath,
      remotePath: String(args.remotePath ?? ''),
      recursive: args.recursive === true,
      engine: args.engine || 'auto',
    }
    // Every transfer goes through the table, so a failure stays inspectable and
    // a background copy can be polled instead of holding the turn open.
    const record = transfers.start({ ...meta, agent: exec.agent }, (signal) =>
      transport.transfer({
        ...meta,
        engine: args.engine,
        verify: args.verify,
        timeoutMs: args.timeoutMs,
        signal,
      }),
    )
    if (args.background === true) {
      return { ...transfers.get(record.id, exec.agent), background: true }
    }
    return transfers.wait(record)
  }

  ctx.tools.register(
    defineTool({
      name: 'ssh_exec',
      description:
        'Run one non-interactive command on a remote host over SSH (key/ssh-agent auth only, no password prompt). Use it to run code or read data on lab servers; for sudo, tmux, conda activate or any interactive prompt use ssh_open instead. Host can be an alias from ~/.ssh/config or user@host. Working directory is the local session workspace by default only for transfers; pass cwd to run inside a remote directory.',
      parameters: {
        host: { type: 'string', required: true, description: 'SSH destination: config alias or user@host.' },
        command: { type: 'string', required: true, description: 'Shell command executed by the remote login shell.' },
        user: { type: 'string', description: 'SSH user; omit when host already contains user@ or ~/.ssh/config sets User.' },
        port: { type: 'number', description: 'SSH port; default from ~/.ssh/config or 22.' },
        cwd: { type: 'string', description: 'Remote working directory, prefixed as cd <cwd> && <command>.' },
        identity: { type: 'string', description: 'Private key file path passed as -i.' },
        tty: { type: 'boolean', description: 'Force a remote PTY (-tt); rarely needed for one-shot commands.' },
        timeoutMs: { type: 'number', description: 'Timeout in ms, default 120000, max 900000.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const head = `[${value?.target || value?.host}] exit code: ${value?.exitCode}`
          const body = value?.output ? `\n${value.output}` : ''
          const flags = textOf([
            value?.timedOut ? '（超时，远端命令可能仍在运行）' : '',
            value?.aborted ? '（调用被取消）' : '',
            value?.overflow ? '（输出超过上限，已截断）' : '',
          ])
          return [{ type: 'text', text: `${head}${flags ? ` ${flags}` : ''}${body}${value?.hint || ''}` }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_exec',
          host: value?.host ?? null,
          target: value?.target ?? null,
          command: value?.command ?? null,
          exitCode: value?.exitCode ?? null,
        }),
      },
      async execute(args, exec) {
        return execOnHost(exec, args)
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'ssh_exec',
          title: 'SSH 执行',
          rawInput: { host: args.host, command: args.command },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: `${value?.target || 'SSH'} · exit ${value?.exitCode}`,
          content: value?.output || '（无输出）',
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ssh_open',
      description:
        'Open a persistent interactive SSH terminal session (PTY). Use it when the remote work needs interactive stdin: conda activate, tmux, REPL, or long-running interactive programs. Returns a sessionId; write with ssh_send, read incremental output with ssh_read, interrupt with ssh_send(signal="interrupt"), and close with ssh_close. Authentication is BatchMode only (key or ssh-agent) because a password typed through a tool argument would be persisted in session history.',
      parameters: {
        host: { type: 'string', required: true, description: 'SSH destination: config alias or user@host.' },
        user: { type: 'string', description: 'SSH user; omit when host already contains user@.' },
        port: { type: 'number', description: 'SSH port; default from ~/.ssh/config or 22.' },
        identity: { type: 'string', description: 'Private key file path passed as -i.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const body = value?.initialOutput ? `\n${value.initialOutput}` : ''
          const state = value?.pending
            ? '（会话建立中，尚无输出；用 ssh_read 等待提示符，或用 ssh_exec 先确认连通性）'
            : 'ready'
          return [
            {
              type: 'text',
              text: `[${value?.target}] session ${value?.sessionId} ${state}${body}`,
            },
          ]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_session',
          action: 'open',
          host: value?.host ?? null,
          target: value?.target ?? null,
          sessionId: value?.sessionId ?? null,
        }),
      },
      async execute(args, exec) {
        assertAllowed(exec)
        return openSession(exec, args)
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'ssh_session',
          title: '打开 SSH 终端',
          rawInput: { host: args.host },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: `${value?.target || 'SSH'} · 会话 ${value?.sessionId}`,
          content:
            value?.initialOutput ||
            (value?.pending ? '（会话建立中，尚无输出）' : '（会话已建立，等待输入）'),
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ssh_send',
      description:
        'Write input to an SSH terminal session and return the output produced within waitMs. Use signal="interrupt" to send Ctrl-C, signal="eof" to close stdin, or signal="terminate" to kill the local ssh. Never send passwords: every argument is persisted in session history.',
      parameters: {
        sessionId: { type: 'string', required: true, description: 'Session id from ssh_open.' },
        input: { type: 'string', description: 'Text written to the remote terminal; a newline is appended unless newline=false.' },
        newline: { type: 'boolean', description: 'Append a newline, default true.' },
        signal: {
          type: 'string',
          enum: ['interrupt', 'eof', 'terminate'],
          description: 'Optional control signal instead of text.',
        },
        waitMs: { type: 'number', description: 'How long to wait for output, default 1000, max 30000.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const head = `[session ${value?.sessionId}${value?.closed ? ` · 已结束(exit ${value?.exitCode})` : ''}]`
          return [{ type: 'text', text: `${head}\n${value?.output || '（暂无新输出）'}` }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_session',
          action: value?.signal || 'send',
          target: value?.target ?? null,
          sessionId: value?.sessionId ?? null,
          closed: Boolean(value?.closed),
          exitCode: value?.exitCode ?? null,
        }),
      },
      async execute(args, exec) {
        assertAllowed(exec)
        const session = sessionOf(exec, args.sessionId)
        const signal = args.signal ? String(args.signal) : ''
        if (!signal && args.input === undefined) {
          throw new Error('input 与 signal 至少提供一个。')
        }
        if (session.closed && !signal) {
          throw new Error(`会话 ${session.id} 已结束（exit ${session.exitCode}），不能再写入。`)
        }

        if (signal === 'interrupt') {
          session.child.stdin?.write('\u0003')
        } else if (signal === 'eof') {
          session.child.stdin?.end()
        } else if (signal === 'terminate') {
          session.child.kill()
        } else {
          const newline = args.newline !== false
          session.child.stdin?.write(`${String(args.input ?? '')}${newline ? '\n' : ''}`)
        }

        await waitForOutput(session, args.waitMs)
        const drained = drain(session)
        return {
          sessionId: session.id,
          host: session.host,
          target: session.target,
          signal: signal || null,
          closed: session.closed,
          exitCode: session.exitCode,
          output: drained.text,
          truncated: drained.clipped,
        }
      },
      presentCall(args) {
        const text = args.signal ? `signal: ${args.signal}` : String(args.input ?? '')
        return {
          card: 'generic',
          kind: 'ssh_session',
          title: 'SSH 终端输入',
          rawInput: { sessionId: args.sessionId, input: text },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: `会话 ${value?.sessionId}`,
          content: value?.output || '（暂无新输出）',
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ssh_read',
      description:
        'Read incremental output from an SSH terminal session since the last read. Waits up to waitMs for new data. Use it to poll long-running remote commands; an empty result does not prove the command exited.',
      parameters: {
        sessionId: { type: 'string', required: true, description: 'Session id from ssh_open.' },
        waitMs: { type: 'number', description: 'Wait for new output, default 1000, max 30000.' },
        maxChars: { type: 'number', description: 'Max characters returned, default 48000.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const head = `[session ${value?.sessionId}${value?.closed ? ` · 已结束(exit ${value?.exitCode})` : ''}${value?.dropped ? ` · 丢弃 ${value.dropped} 字符` : ''}]`
          const tail = value?.remaining ? `\n（还有 ${value.remaining} 字符未读）` : ''
          return [{ type: 'text', text: `${head}\n${value?.output || '（暂无新输出）'}${tail}` }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_session',
          action: 'read',
          target: value?.target ?? null,
          sessionId: value?.sessionId ?? null,
          closed: Boolean(value?.closed),
          exitCode: value?.exitCode ?? null,
        }),
      },
      async execute(args, exec) {
        const session = sessionOf(exec, args.sessionId)
        await waitForOutput(session, args.waitMs)
        const drained = drain(session, clampInt(args.maxChars, 1_000, MAX_READ_CHARS, MAX_READ_CHARS))
        return {
          sessionId: session.id,
          host: session.host,
          target: session.target,
          closed: session.closed,
          exitCode: session.exitCode,
          output: drained.text,
          dropped: drained.dropped,
          remaining: drained.remaining,
        }
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'ssh_session',
          title: '读取 SSH 终端',
          rawInput: { sessionId: args.sessionId },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: `会话 ${value?.sessionId}`,
          content: value?.output || '（暂无新输出）',
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ssh_close',
      description:
        'Close one SSH terminal session, or pass sessionId="all" to close every session owned by this agent. Always close sessions that no longer matter.',
      parameters: {
        sessionId: { type: 'string', required: true, description: 'Session id, or "all".' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [
          {
            type: 'text',
            text: value?.closedAll
              ? `已关闭 ${value?.count ?? 0} 个 SSH 会话。`
              : `已关闭会话 ${value?.sessionId}。`,
          },
        ],
        presentationMeta: (_args, value) => ({
          kind: 'ssh_session',
          action: 'close',
          sessionId: value?.sessionId ?? null,
          count: value?.count ?? null,
        }),
      },
      async execute(args, exec) {
        const raw = String(args.sessionId ?? '').trim()
        if (raw === 'all') {
          const mine = sessionsOf(exec.agent)
          for (const session of mine) closeSession(session)
          return { closedAll: true, count: mine.length, sessionId: 'all' }
        }
        const session = sessionOf(exec, raw)
        closeSession(session)
        return { sessionId: raw, closedAll: false, count: 1 }
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'ssh_session',
          title: '关闭 SSH 会话',
          rawInput: { sessionId: args.sessionId },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: 'SSH 会话已关闭',
          content: value?.closedAll ? `${value?.count ?? 0} 个会话` : String(value?.sessionId ?? ''),
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ssh_list',
      description:
        'List SSH terminal sessions owned by this agent. Shows session id, host, whether the ssh process ended, exit code and unread output size.',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const list = Array.isArray(value?.sessions) ? value.sessions : []
          if (!list.length) return [{ type: 'text', text: '当前没有 SSH 会话。' }]
          const lines = list.map(
            (item) =>
              `${item.sessionId} · ${item.target} · ${item.closed ? `已结束(exit ${item.exitCode})` : '运行中'} · 未读 ${item.pending} 字符`,
          )
          return [{ type: 'text', text: lines.join('\n') }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_session',
          action: 'list',
          count: Array.isArray(value?.sessions) ? value.sessions.length : 0,
        }),
      },
      async execute(_args, exec) {
        return {
          sessions: sessionsOf(exec.agent).map((session) => ({
            sessionId: session.id,
            host: session.host,
            target: session.target,
            closed: session.closed,
            exitCode: session.exitCode,
            pending: pendingChars(session),
            createdAt: session.createdAt,
          })),
        }
      },
      presentCall() {
        return { card: 'generic', kind: 'ssh_session', title: 'SSH 会话列表', rawInput: {} }
      },
      presentResult(_args, value) {
        const count = Array.isArray(value?.sessions) ? value.sessions.length : 0
        return {
          card: 'generic',
          title: 'SSH 会话列表',
          content: `${count} 个会话`,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ssh_transfer',
      description:
        'Upload a local file/directory to a remote host or download one back, then verify it. Engine auto prefers scp for files and rsync for recursive directories, falling back through rsync/scp/base64 when an engine is unavailable. Verification compares SHA-256 on both sides for a file and the file count for a directory; a mismatch fails the call. Local paths are restricted to the session workspace unless the mode is danger-full-access. Set background=true for a large copy: it returns a taskId for remote_transfers instead of blocking the turn.',
      parameters: {
        direction: {
          type: 'string',
          required: true,
          enum: ['upload', 'download'],
          description: 'upload = local to remote; download = remote to local.',
        },
        host: { type: 'string', required: true, description: 'SSH destination: config alias or user@host.' },
        localPath: { type: 'string', required: true, description: 'Local path inside the session workspace (relative ok).' },
        remotePath: { type: 'string', required: true, description: 'Absolute remote path.' },
        user: { type: 'string', description: 'SSH user.' },
        port: { type: 'number', description: 'SSH port.' },
        identity: { type: 'string', description: 'Private key file path passed as -i.' },
        recursive: { type: 'boolean', description: 'Transfer directories recursively.' },
        engine: {
          type: 'string',
          enum: ['auto', 'scp', 'rsync', 'base64'],
          description:
            'auto (default) = scp for files, rsync for directories, with fallback; base64 is a last resort that works when scp/rsync are missing locally (single files only, <=32MB).',
        },
        verify: {
          type: 'boolean',
          description:
            'Verify after transfer (default true). Auto mode records ok=null instead of failing when the far side cannot hash; pass false to skip.',
        },
        background: { type: 'boolean', description: 'Return immediately with a taskId; poll it with remote_transfers.' },
        timeoutMs: { type: 'number', description: 'Timeout in ms, default 120000, max 900000.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const verb = value?.direction === 'download' ? '下载' : '上传'
          const arrow =
            value?.direction === 'download'
              ? `${value?.target}:${value?.remotePath} → ${value?.localPath}`
              : `${value?.localPath} → ${value?.target}:${value?.remotePath}`
          const head = value?.background
            ? `${verb}已在后台开始（${value?.taskId}，engine=${value?.engine}）`
            : `${verb}完成（engine=${value?.engine}）：${arrow}`
          const verify = value?.verify
          const check =
            verify === null || verify === undefined
              ? ''
              : verify.ok === true
                ? `\n校验通过（${verify.mode}${verify.via ? `/${verify.via}` : ''}）`
                : verify.ok === false
                  ? `\n校验失败（${verify.mode}）：本地 ${verify.local ?? verify.localFiles} ≠ 远端 ${verify.remote ?? verify.remoteFiles}`
                  : `\n未校验：${verify.reason || '未知原因'}`
          const body = value?.output ? `\n${value.output}` : ''
          return [{ type: 'text', text: `${head}${check}${body}` }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_transfer',
          direction: value?.direction ?? null,
          host: value?.host ?? null,
          target: value?.target ?? null,
          localPath: value?.localPath ?? null,
          remotePath: value?.remotePath ?? null,
          engine: value?.engine ?? null,
          bytes: value?.bytes ?? null,
          taskId: value?.taskId ?? null,
          status: value?.status ?? null,
          verifyOk: value?.verify?.ok ?? null,
        }),
      },
      async execute(args, exec) {
        return transfer(exec, args)
      },
      presentCall(args) {
        const verb = args.direction === 'download' ? 'SSH 下载' : 'SSH 上传'
        return {
          card: 'generic',
          kind: 'ssh_transfer',
          title: args.background ? `${verb}（后台）` : verb,
          rawInput: { host: args.host, localPath: args.localPath, remotePath: args.remotePath },
        }
      },
      presentResult(_args, value) {
        const verb = value?.direction === 'download' ? '下载' : '上传'
        const state = value?.background ? '已开始' : '完成'
        return {
          card: 'generic',
          title: `SSH ${verb}${state}${value?.engine ? ` · ${value.engine}` : ''}`,
          content: `${value?.localPath} ↔ ${value?.target}:${value?.remotePath}`,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'remote_transfers',
      description:
        'Inspect or cancel transfer tasks started by ssh_transfer. action="list" shows recent transfers with status, engine, bytes and verification result; action="get" shows one task; action="cancel" aborts a running background transfer. Use this instead of re-running a transfer when you only need to know whether it finished.',
      parameters: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'cancel'],
          description: 'list = recent tasks (default); get = one task by taskId; cancel = abort a running task.',
        },
        taskId: { type: 'string', description: 'Task id such as xfer3, from ssh_transfer or list.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (value?.task) {
            const task = value.task
            const verify = task.verify
              ? task.verify.ok === true
                ? '校验通过'
                : task.verify.ok === false
                  ? '校验失败'
                  : `未校验（${task.verify.reason || '未知'}）`
              : '未校验'
            return [
              {
                type: 'text',
                text: `${task.taskId} · ${task.status} · ${task.engine || '?'} · ${task.direction === 'download' ? '下载' : '上传'} ${task.localPath} ↔ ${task.target}:${task.remotePath}\n${verify}${task.error ? `\n错误：${task.error}` : ''}${task.output ? `\n${task.output}` : ''}`,
              },
            ]
          }
          const tasks = Array.isArray(value?.tasks) ? value.tasks : []
          if (!tasks.length) return [{ type: 'text', text: '还没有传输任务。' }]
          const lines = tasks.map(
            (task) =>
              `${task.taskId} · ${task.status} · ${task.engine || '?'} · ${task.direction === 'download' ? '下载' : '上传'} ${task.target}:${task.remotePath}${task.verify ? ` · 校验${task.verify.ok === true ? '通过' : task.verify.ok === false ? '失败' : '不可用'}` : ''}${task.error ? ` · ${task.error}` : ''}`,
          )
          return [{ type: 'text', text: lines.join('\n') }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'remote_transfers',
          action: value?.action ?? 'list',
          count: Array.isArray(value?.tasks) ? value.tasks.length : value?.task ? 1 : 0,
        }),
      },
      async execute(args, exec) {
        const action = String(args?.action || 'list')
        if (action === 'list') return { action, tasks: transfers.list(exec.agent) }
        const taskId = String(args?.taskId || '').trim()
        if (!taskId) throw new Error('需要 taskId：先用 action="list" 看有哪些传输任务。')
        if (action === 'cancel') {
          const task = await transfers.cancel(taskId, exec.agent)
          if (!task) throw new Error(`没有找到传输任务 ${taskId}。`)
          return { action, task }
        }
        const task = transfers.get(taskId, exec.agent)
        if (!task) throw new Error(`没有找到传输任务 ${taskId}。`)
        return { action, task }
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'remote_transfers',
          title: args.action === 'cancel' ? '取消传输' : '传输任务',
          rawInput: { action: args.action, taskId: args.taskId },
        }
      },
      presentResult(_args, value) {
        const count = Array.isArray(value?.tasks) ? value.tasks.length : value?.task ? 1 : 0
        return { card: 'generic', title: '传输任务', content: `${count} 条记录` }
      },
    }),
  )

  ctx.on?.('dispose', () => {
    for (const session of sessions.values()) closeSession(session)
  })
}
