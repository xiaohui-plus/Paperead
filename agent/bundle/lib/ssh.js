import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'research-ssh'
export const inject = ['tools', 'sandboxPolicy']

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 900_000
const CONNECT_TIMEOUT_SEC = 10
const MAX_RESULT_CHARS = 64_000
const MAX_READ_CHARS = 48_000
const DEFAULT_READ_WAIT_MS = 1_000
const MAX_READ_WAIT_MS = 30_000
const SESSION_BUFFER_CHARS = 512 * 1024
const MAX_SESSIONS_PER_AGENT = 4
const MAX_STREAM_BYTES = 1_500_000
const ANSI_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007]*\u0007|.)/g
const SSH_FAILURE_RE =
  /^(ssh: (connect to host|Could not resolve hostname|Connection refused|Invalid command-line)|Permission denied|Host key verification failed|Authentication failed|Too many authentication failures)/i

function clip(text, max = MAX_RESULT_CHARS) {
  const value = String(text ?? '')
  if (value.length <= max) return { text: value, truncated: false }
  return {
    text: `${value.slice(0, max)}\n…（已截断，原始长度 ${value.length} 字符）`,
    truncated: true,
  }
}

function normalizeTerminal(text) {
  return String(text ?? '')
    .replace(ANSI_RE, '')
    .split('\n')
    .map((line) => {
      const clean = line.replace(/\r+$/, '')
      const index = clean.lastIndexOf('\r')
      return index === -1 ? clean : clean.slice(index + 1)
    })
    .join('\n')
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function clampInt(value, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function assertPort(value) {
  if (value === undefined || value === null || value === '') return null
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口不合法：${value}（应为 1-65535）。`)
  }
  return port
}

function hostPatterns() {
  return String(process.env.PAPEREAD_SSH_ALLOW_HOSTS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function hostMatches(pattern, host) {
  const target = host.includes('@') ? host.slice(host.indexOf('@') + 1) : host
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(target)
}

function assertHost(raw) {
  const host = String(raw ?? '').trim()
  if (!host) {
    throw new Error('host 不能为空：可以填 ~/.ssh/config 里的别名，或 user@1.2.3.4。')
  }
  if (host.length > 255) throw new Error('host 过长。')
  if (/[\s"'`;$&|<>(){}\[\]\\]/.test(host)) {
    throw new Error(`host 含非法字符：${host}`)
  }
  if (host.startsWith('-')) throw new Error(`host 不能以 - 开头：${host}`)
  const patterns = hostPatterns()
  if (patterns.length && !patterns.some((pattern) => hostMatches(pattern, host))) {
    throw new Error(
      `主机 ${host} 不在 PAPEREAD_SSH_ALLOW_HOSTS 允许列表内（当前：${patterns.join(', ')}）。`,
    )
  }
  return host
}

function buildTarget(host, user) {
  if (host.includes('@')) return host
  return user ? `${user}@${host}` : host
}

function parseBin(raw, fallback) {
  const value = String(raw ?? '').trim()
  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value)
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every((item) => typeof item === 'string' && item)
      ) {
        return parsed
      }
    } catch {}
  }
  return [value || fallback]
}

function sshBin() {
  return parseBin(process.env.PAPEREAD_SSH_BIN, 'ssh')
}

function scpBin() {
  return parseBin(process.env.PAPEREAD_SCP_BIN, 'scp')
}

function baseArgs(options) {
  const args = []
  if (options.tty) {
    args.push('-tt')
    args.push('-o', 'ConnectionAttempts=1')
  }
  if (options.batch) args.push('-o', 'BatchMode=yes')

  args.push('-o', `ConnectTimeout=${CONNECT_TIMEOUT_SEC}`)
  args.push('-o', 'ServerAliveInterval=15')
  args.push('-o', 'ServerAliveCountMax=3')
  if (options.port) args.push('-p', String(options.port))
  if (options.identity) args.push('-i', options.identity)
  args.push(options.target)
  return args
}

function runChild(bin, args, options = {}) {
  return new Promise((settle) => {
    const timeoutMs = clampInt(options.timeoutMs, 1_000, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
    let child
    try {
      const [command, ...prefix] = Array.isArray(bin) ? bin : [bin]
      child = spawn(command, [...prefix, ...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(options.env || {}) },
      })
    } catch (error) {
      settle({ spawnError: error, stdout: '', stderr: '', exitCode: null })
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let overflow = false

    const stop = () => {
      try {
        child.kill()
      } catch {}
    }

    const onData = (target) => (chunk) => {
      if (overflow) return
      const text = chunk.toString('utf8')
      if (target === 'out') {
        stdout += text
        if (stdout.length > MAX_STREAM_BYTES) {
          stdout = stdout.slice(0, MAX_STREAM_BYTES)
          overflow = true
          stop()
        }
      } else {
        stderr += text
        if (stderr.length > MAX_STREAM_BYTES) {
          stderr = stderr.slice(0, MAX_STREAM_BYTES)
          overflow = true
          stop()
        }
      }
    }

    child.stdout?.on('data', onData('out'))
    child.stderr?.on('data', onData('err'))

    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)

    const signal = options.signal
    const onAbort = () => {
      aborted = true
      stop()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    const finish = (exitCode, exitSignal, spawnError) => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      settle({
        spawnError: spawnError || null,
        stdout,
        stderr,
        exitCode,
        exitSignal: exitSignal || null,
        timedOut,
        aborted,
        overflow,
      })
    }

    child.once('error', (error) => finish(null, null, error))
    child.once('close', (code, exitSignal) => finish(code, exitSignal))
  })
}

function missingBinaryHint(error) {
  if (error?.code === 'ENOENT') {
    return '本机没有找到 ssh 客户端。Windows 可在「设置 → 应用 → 可选功能」安装 OpenSSH 客户端，或用 PAPEREAD_SSH_BIN 指定 ssh.exe 路径。'
  }
  return ''
}

function authHint(stderr) {
  const text = String(stderr || '')
  if (/Permission denied|Authentication failed|no supported authentication/i.test(text)) {
    return '\n（认证失败：确认该主机已配置密钥或 ssh-agent（~/.ssh/config 里可写 IdentityFile / IdentityAgent）。密码认证不会开放：明文密码会进入会话历史。）'
  }
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text)) {
    return '\n（主机指纹校验失败：先在本机终端 ssh 一次完成确认，或用 ssh config 的 UserKnownHostsFile 指定已信任文件。）'
  }
  if (/Could not resolve hostname/i.test(text)) {
    return '\n（主机名解析失败：检查 ~/.ssh/config 别名或网络。）'
  }
  return ''
}

export function apply(ctx) {
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const sessions = new Map()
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

    const host = assertHost(args.host)
    const user = args.user ? String(args.user).trim() : ''
    const port = assertPort(args.port)
    const target = buildTarget(host, user)
    const sshArgs = baseArgs({
      tty: true,
      batch: true,
      port,
      identity: args.identity ? String(args.identity) : '',
      target,
    })

    let child
    try {
      const [command, ...prefix] = sshBin()
      child = spawn(command, [...prefix, ...sshArgs], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env,
      })
    } catch (error) {
      throw new Error(missingBinaryHint(error) || `无法启动 ssh：${error.message}`)
    }

    const id = `ssh${++sequence}`
    const session = {
      id,
      host,
      target,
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
    const initial = drain(session, 8_000)
    const failure = initial.text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => SSH_FAILURE_RE.test(line))

    if (session.closed || failure) {
      if (!session.closed) {
        await waitForOutput(session, 800)
        const rest = drain(session, 8_000)
        initial.text += rest.text
      }
      const detail = initial.text.trim() || session.lastError
      closeSession(session)
      throw new Error(
        `SSH 会话未能建立${session.exitCode === null ? '' : `（exit ${session.exitCode}）`}${detail ? `：\n${detail}` : '。'}${authHint(detail)}`,
      )
    }

return {
      sessionId: id,
      host,
      target,
      pending: !initial.text.trim(),
      initialOutput: initial.text.trim(),
    }
  }

  async function execOnHost(exec, args) {
    assertAllowed(exec)
    const host = assertHost(args.host)
    const user = args.user ? String(args.user).trim() : ''
    const port = assertPort(args.port)
    const target = buildTarget(host, user)
    const command = String(args.command ?? '').trim()
    if (!command) throw new Error('command 不能为空。')

    const cwd = args.cwd ? String(args.cwd).trim() : ''
    const remoteCommand = cwd ? `cd ${shellQuote(cwd)} && ${command}` : command
    const sshArgs = baseArgs({
      tty: args.tty === true,
      batch: true,
      port,
      identity: args.identity ? String(args.identity) : '',
      target,
    })
    sshArgs.push(remoteCommand)

    const result = await runChild(sshBin(), sshArgs, {
      timeoutMs: args.timeoutMs,
      signal: exec.signal,
    })

    if (result.spawnError) {
      throw new Error(missingBinaryHint(result.spawnError) || `无法启动 ssh：${result.spawnError.message}`)
    }

    const stdout = normalizeTerminal(result.stdout)
    const stderr = normalizeTerminal(result.stderr)
    const combined = [stdout, stderr].filter(Boolean).join('\n')
    const clipped = clip(combined)
    const exitCode = result.exitCode

    return {
      host,
      target,
      command,
      cwd: cwd || null,
      exitCode,
      timedOut: result.timedOut,
      aborted: result.aborted,
      overflow: result.overflow,
      stdout: clip(stdout, MAX_RESULT_CHARS).text,
      stderr: clip(stderr, MAX_RESULT_CHARS).text,
      output: clipped.text,
      truncated: clipped.truncated,
      hint: exitCode === 255 ? authHint(stderr) : '',
    }
  }

  async function transfer(exec, args) {
    assertAllowed(exec)
    const direction = args.direction === 'download' ? 'download' : 'upload'
    const host = assertHost(args.host)
    const user = args.user ? String(args.user).trim() : ''
    const port = assertPort(args.port)
    const target = buildTarget(host, user)
    const recursive = args.recursive === true
    const localPath = await localPathFor(exec, args.localPath, 'localPath')
    const remotePath = String(args.remotePath ?? '').trim()
    if (!remotePath) throw new Error('remotePath 不能为空。')

    const build = (legacy) => {
      const list = []
      if (recursive) list.push('-r')
      if (legacy) list.push('-O')
      if (port) list.push('-P', String(port))
      if (args.identity) list.push('-i', String(args.identity))
      list.push('-o', `ConnectTimeout=${CONNECT_TIMEOUT_SEC}`)
      const remote = `${target}:${shellQuote(remotePath)}`
      if (direction === 'upload') list.push(localPath, remote)
      else list.push(remote, localPath)
      return list
    }

    let result = await runChild(scpBin(), build(false), {
      timeoutMs: args.timeoutMs,
      signal: exec.signal,
    })
    if (
      !result.timedOut &&
      result.exitCode !== 0 &&
      /subsystem request failed|sftp|protocol error/i.test(result.stderr || '')
    ) {
      const legacy = await runChild(scpBin(), build(true), {
        timeoutMs: args.timeoutMs,
        signal: exec.signal,
      })
      if (legacy.exitCode === 0) result = legacy
    }

    if (result.spawnError) {
      const hint = missingBinaryHint(result.spawnError)
      throw new Error(
        hint ||
          `无法启动 scp：${result.spawnError.message}。若本机只有 sftp，可用 ssh_exec 跑 base64 传输。`,
      )
    }

    const stderr = normalizeTerminal(result.stderr).trim()
    if (result.exitCode !== 0) {
      throw new Error(
        `${direction === 'upload' ? '上传' : '下载'}失败（exit ${result.exitCode ?? '?'}）${stderr ? `：\n${stderr}` : '。'}${authHint(stderr)}`,
      )
    }

    return {
      direction,
      host,
      target,
      localPath,
      remotePath,
      recursive,

      output: stderr,
    }
  }

  function textOf(parts) {
    return parts.filter(Boolean).join('\n')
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
        'Upload a local file to a remote host or download a remote file over SCP/SFTP. Local paths are restricted to the session workspace unless the mode is danger-full-access. Use recursive=true for directories. Host can be a ~/.ssh/config alias or user@host.',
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
        timeoutMs: { type: 'number', description: 'Timeout in ms, default 120000, max 900000.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const verb = value?.direction === 'download' ? '下载' : '上传'
          const arrow = value?.direction === 'download' ? `${value?.target}:${value?.remotePath} → ${value?.localPath}` : `${value?.localPath} → ${value?.target}:${value?.remotePath}`
          return [
            {
              type: 'text',
              text: `${verb}完成：${arrow}${value?.output ? `\n${value.output}` : ''}`,
            },
          ]
        },
        presentationMeta: (_args, value) => ({
          kind: 'ssh_transfer',
          direction: value?.direction ?? null,
          host: value?.host ?? null,
          target: value?.target ?? null,
          localPath: value?.localPath ?? null,
          remotePath: value?.remotePath ?? null,
        }),
      },
      async execute(args, exec) {
        return transfer(exec, args)
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'ssh_transfer',
          title: args.direction === 'download' ? 'SSH 下载' : 'SSH 上传',
          rawInput: { host: args.host, localPath: args.localPath, remotePath: args.remotePath },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: `SSH ${value?.direction === 'download' ? '下载' : '上传'}完成`,
          content: `${value?.localPath} ↔ ${value?.target}:${value?.remotePath}`,
        }
      },
    }),
  )

  ctx.on?.('dispose', () => {
    for (const session of sessions.values()) closeSession(session)
  })
}