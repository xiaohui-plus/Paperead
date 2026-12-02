/**
 * Remote transport abstraction.
 *
 * A target descriptor names one remote world; a transport is the thing that
 * actually reaches it. Today only `ssh` exists, but every call site goes
 * through this module so an `s3` or `local` implementation can be added
 * without touching the tool definitions.
 *
 * Transport objects expose the same four verbs regardless of the wire:
 *   exec(command, opts)     -> one non-interactive remote command
 *   transfer(opts)          -> put or get one file/directory
 *   spawnShell(opts)        -> a child process whose stdio is a remote shell
 *   probe(opts)             -> what the far side can do (shell, scheduler, rsync, disk)
 *
 * Sandbox policy is deliberately absent here: whether a caller may touch the
 * remote at all, and which local paths it may read, is the tool layer's job.
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const DEFAULT_TIMEOUT_MS = 120_000
export const MAX_TIMEOUT_MS = 900_000
export const MAX_RESULT_CHARS = 64_000
export const MAX_READ_CHARS = 48_000
export const MAX_STREAM_BYTES = 1_500_000
const CONNECT_TIMEOUT_SEC = 10
const PROBE_TIMEOUT_MS = 25_000
/** base64 engine inlines the whole file into one ssh stdin pipe. */
const MAX_BASE64_BYTES = 32 * 1024 * 1024
const VERIFY_TIMEOUT_MS = 90_000
const MAX_TASK_RECORDS = 50

const ENGINE_UNAVAILABLE_RE =
  /command not found|No such file or directory|not recognized as an internal|rsync: command not found/i

const ANSI_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007]*\u0007|.)/g
const SSH_FAILURE_RE =
  /^(ssh: (connect to host|Could not resolve hostname|Connection refused|Invalid command-line)|Permission denied|Host key verification failed|Authentication failed|Too many authentication failures)/i

/** Truncate while telling the model how much it lost. */
export function clip(text, max = MAX_RESULT_CHARS) {
  const value = String(text ?? '')
  if (value.length <= max) return { text: value, truncated: false }
  return {
    text: `${value.slice(0, max)}\n…（已截断，原始长度 ${value.length} 字符）`,
    truncated: true,
  }
}

/** Strip ANSI escapes and collapse carriage-return redraws into the final frame. */
export function normalizeTerminal(text) {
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

/** POSIX single-quote escaping; safe to embed in a remote `cd ... && ...`. */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function clampInt(value, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

export function assertPort(value) {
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
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(target)
}

/**
 * Reject anything that could be parsed as an ssh option or shell fragment.
 * The allow-list is an additional gate, not a substitute for this check.
 */
export function assertHost(raw) {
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

export function buildTarget(host, user) {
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

export function sshBin() {
  return parseBin(process.env.PAPEREAD_SSH_BIN, 'ssh')
}

export function scpBin() {
  return parseBin(process.env.PAPEREAD_SCP_BIN, 'scp')
}

export function rsyncBin() {
  return parseBin(process.env.PAPEREAD_RSYNC_BIN, 'rsync')
}

export function baseArgs(options) {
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

/**
 * Spawn and collect one child process with timeout, abort and output caps.
 * Never rejects: every failure mode comes back in the resolved record so the
 * caller can decide whether it is an error (exit 42 is not a transport fault).
 */
export function runChild(bin, args, options = {}) {
  return new Promise((settle) => {
    const timeoutMs = clampInt(options.timeoutMs, 1_000, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
    const hasStdin = options.stdin !== undefined && options.stdin !== null
    let child
    try {
      const [command, ...prefix] = Array.isArray(bin) ? bin : [bin]
      child = spawn(command, [...prefix, ...args], {
        windowsHide: true,
        stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(options.env || {}) },
      })
    } catch (error) {
      settle({ spawnError: error, stdout: '', stderr: '', exitCode: null })
      return
    }

    if (hasStdin) {
      // A child that exits before reading stdin closes the pipe under us; that
      // is a normal outcome (command not found) and must not become a crash.
      child.stdin?.on('error', () => {})
      child.stdin?.end(String(options.stdin))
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

export function missingBinaryHint(error) {
  if (error?.code === 'ENOENT') {
    return '本机没有找到 ssh 客户端。Windows 可在「设置 → 应用 → 可选功能」安装 OpenSSH 客户端，或用 PAPEREAD_SSH_BIN 指定 ssh.exe 路径。'
  }
  return ''
}

export function authHint(stderr) {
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

/** Surface the first recognisable connection failure inside startup chatter. */
export function findFailure(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => SSH_FAILURE_RE.test(line))
}

// ---------------------------------------------------------------------------
// Target shape validation
// ---------------------------------------------------------------------------

/**
 * Which shell and scheduler a transport can actually carry. A descriptor that
 * names an impossible pairing (an S3 bucket with a Slurm scheduler) fails at
 * load time instead of producing a tool call that can never work.
 */
export const TRANSPORT_CAPABILITIES = {
  ssh: {
    shells: ['auto', 'bash', 'powershell'],
    schedulers: ['auto', 'slurm', 'pbs', 'nohup', 'windows', 'none'],
  },
  s3: { shells: [], schedulers: [] },
  local: {
    shells: ['auto', 'bash', 'powershell'],
    schedulers: ['auto', 'nohup', 'windows', 'none'],
  },
}

export function assertTargetShape(target, index = 0) {
  const label = target?.id ? `目标 ${target.id}` : `第 ${index + 1} 个目标`
  if (!target || typeof target !== 'object') throw new Error(`${label} 不是对象。`)
  if (!target.id || typeof target.id !== 'string') throw new Error(`${label} 缺少 id。`)
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(target.id)) {
    throw new Error(`${label} 的 id 只能包含字母、数字、下划线和连字符。`)
  }

  const descriptor = target.transport
  if (!descriptor || typeof descriptor !== 'object') {
    throw new Error(`${label} 缺少 transport。`)
  }
  const type = String(descriptor.type || 'ssh')
  const capabilities = TRANSPORT_CAPABILITIES[type]
  if (!capabilities) {
    throw new Error(`${label} 的 transport.type=${type} 不受支持（可选：${Object.keys(TRANSPORT_CAPABILITIES).join(' / ')}）。`)
  }

  const shell = String(target.shell || 'auto')
  const scheduler = String(target.scheduler || 'auto')
  if (!capabilities.shells.includes(shell)) {
    throw new Error(
      `${label} 的 shell=${shell} 与 transport=${type} 不兼容（可选：${capabilities.shells.join(' / ') || '无'}）。`,
    )
  }
  if (!capabilities.schedulers.includes(scheduler)) {
    throw new Error(
      `${label} 的 scheduler=${scheduler} 与 transport=${type} 不兼容（可选：${capabilities.schedulers.join(' / ') || '无'}）。`,
    )
  }

  if (type === 'ssh' && !descriptor.host) throw new Error(`${label} 缺少 transport.host。`)
  if (type === 's3' && !descriptor.bucket) throw new Error(`${label} 缺少 transport.bucket。`)
  if (type === 's3' && (shell !== 'auto' || scheduler !== 'auto')) {
    throw new Error(`${label} 是对象存储，不能配置 shell 或 scheduler。`)
  }
  return {
    id: target.id,
    description: String(target.description || ''),
    transport: { ...descriptor, type },
    shell,
    scheduler,
    workdir: target.workdir ? String(target.workdir) : '',
    dataRoots: Array.isArray(target.dataRoots) ? target.dataRoots.map(String) : [],
    limits: target.limits && typeof target.limits === 'object' ? { ...target.limits } : {},
  }
}

// ---------------------------------------------------------------------------
// SSH transport
// ---------------------------------------------------------------------------

const PROBE_MARK = '__PR_'

function parseProbeOutput(stdout) {
  const result = {}
  for (const line of normalizeTerminal(stdout).split('\n')) {
    const index = line.indexOf(PROBE_MARK)
    if (index === -1) continue
    const body = line.slice(index + PROBE_MARK.length)
    const split = body.indexOf('__')
    if (split === -1) continue
    result[body.slice(0, split).toLowerCase()] = body.slice(split + 2).trim()
  }
  return result
}

const POSIX_PROBE = [
  'printf "__PR_SHELL__%s\\n" "$(uname -s 2>/dev/null || echo unknown)"',
  'printf "__PR_RSYNC__%s\\n" "$(command -v rsync >/dev/null 2>&1 && echo yes || echo no)"',
  'printf "__PR_SBATCH__%s\\n" "$(command -v sbatch >/dev/null 2>&1 && echo yes || echo no)"',
  'printf "__PR_QSUB__%s\\n" "$(command -v qsub >/dev/null 2>&1 && echo yes || echo no)"',
  'printf "__PR_TMUX__%s\\n" "$(command -v tmux >/dev/null 2>&1 && echo yes || echo no)"',
  'printf "__PR_NOHUP__%s\\n" "$(command -v nohup >/dev/null 2>&1 && echo yes || echo no)"',
  'printf "__PR_HOME__%s\\n" "$HOME"',
  'printf "__PR_PWD__%s\\n" "$(pwd)"',
  'df -Pk . 2>/dev/null | tail -n 1',
].join('; ')

function diskFromDf(stdout) {
  const line = normalizeTerminal(stdout)
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
    .pop()
  if (!line) return null
  const columns = line.split(/\s+/)
  if (columns.length < 5) return null
  const kb = Number(columns[3])
  if (!Number.isFinite(kb)) return null
  return { path: columns[columns.length - 1], freeBytes: kb * 1024, totalBytes: Number(columns[1]) * 1024 || null }
}

// ---------------------------------------------------------------------------
// Verification helpers
// ---------------------------------------------------------------------------

/** PowerShell single-quote escaping, for paths embedded in -Command strings. */
export function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function firstHex(text) {
  const match = /([0-9a-f]{64})/i.exec(String(text || ''))
  return match ? match[1].toLowerCase() : ''
}

export function localFileSha256(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function localDirectoryFileCount(path) {
  const entries = await readdir(path, { recursive: true, withFileTypes: true })
  return entries.filter((entry) => entry.isFile()).length
}

/**
 * Ask the far side for the SHA-256 of one file without assuming a distro:
 * GNU coreutils, then macOS shasum, then openssl, then PowerShell.
 */
async function remoteFileSha256(exec, remotePath, signal) {
  const posix = [
    `p=${shellQuote(remotePath)}`,
    `if command -v sha256sum >/dev/null 2>&1; then sha256sum -- "$p" 2>/dev/null | awk '{print $1}'`,
    `elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$p" 2>/dev/null | awk '{print $1}'`,
    `elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 "$p" 2>/dev/null | sed 's/^.*= *//'`,
    `fi`,
  ].join('; ')

  const viaPosix = await exec(posix, { timeoutMs: VERIFY_TIMEOUT_MS, signal })
  const posixHash = firstHex(viaPosix.stdout)
  if (posixHash) return { hash: posixHash, via: 'sha256sum' }

  const viaPowerShell = await exec(
    `powershell -NoProfile -NonInteractive -Command "(Get-FileHash -Algorithm SHA256 -LiteralPath ${psQuote(remotePath)}).Hash"`,
    { timeoutMs: VERIFY_TIMEOUT_MS, signal },
  )
  const windowsHash = firstHex(viaPowerShell.stdout)
  if (windowsHash) return { hash: windowsHash, via: 'Get-FileHash' }
  return null
}

async function remoteFileCount(exec, remotePath, signal) {
  const posix = await exec(`find ${shellQuote(remotePath)} -type f 2>/dev/null | wc -l`, {
    timeoutMs: VERIFY_TIMEOUT_MS,
    signal,
  })
  const count = Number(String(posix.stdout || '').trim())
  if (Number.isInteger(count) && count >= 0) return count

  const windows = await exec(
    `powershell -NoProfile -NonInteractive -Command "(Get-ChildItem -LiteralPath ${psQuote(remotePath)} -Recurse -File -ErrorAction SilentlyContinue | Measure-Object).Count"`,
    { timeoutMs: VERIFY_TIMEOUT_MS, signal },
  )
  const windowsCount = Number(String(windows.stdout || '').trim())
  return Number.isInteger(windowsCount) && windowsCount >= 0 ? windowsCount : null
}

// ---------------------------------------------------------------------------
// Transfer task table
// ---------------------------------------------------------------------------

/**
 * One in-memory table of transfer attempts. A foreground transfer is recorded
 * too, so the model can inspect what happened without re-running it; a
 * background one only makes sense because this record outlives the call.
 */
export function createTransferRegistry() {
  const records = new Map()
  let sequence = 0

  function trim() {
    while (records.size > MAX_TASK_RECORDS) {
      const oldest = records.keys().next().value
      records.delete(oldest)
    }
  }

  function snapshot(record) {
    const value = record.value || {}
    return {
      taskId: record.id,
      status: record.status,
      direction: record.meta.direction,
      engine: value.engine || record.meta.engine || null,
      host: record.meta.host ?? null,
      target: record.meta.target,
      localPath: record.meta.localPath,
      remotePath: record.meta.remotePath,
      recursive: record.meta.recursive,
      bytes: value.bytes ?? null,
      verify: value.verify ?? null,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      error: record.error,
      output: value.output ? clip(value.output, 4_000).text : '',
    }
  }

  return {
    start(meta, work) {
      const id = `xfer${++sequence}`
      const controller = new AbortController()
      const record = {
        id,
        meta,
        agent: meta.agent,
        controller,
        status: 'running',
        startedAt: Date.now(),
        endedAt: null,
        error: null,
        value: null,
      }
      record.promise = (async () => {
        try {
          record.value = await work(controller.signal)
          record.status = 'done'
        } catch (error) {
          if (controller.signal.aborted) {
            record.status = 'cancelled'
          } else {
            record.status = 'failed'
            record.error = error.message
          }
        } finally {
          record.endedAt = Date.now()
        }
        return snapshot(record)
      })()
      records.set(id, record)
      trim()
      return record
    },
    /** Await one record and surface a failure as a tool error. */
    async wait(record) {
      const value = await record.promise
      if (record.status === 'failed') throw new Error(record.error)
      if (record.status === 'cancelled') throw new Error(`传输已取消（${record.id}）。`)
      return value
    },
    list(agent) {
      return [...records.values()]
        .filter((record) => record.agent === agent)
        .reverse()
        .map(snapshot)
    },
    get(id, agent) {
      const record = records.get(String(id || '').trim())
      if (!record || record.agent !== agent) return null
      return snapshot(record)
    },
    async cancel(id, agent) {
      const record = records.get(String(id || '').trim())
      if (!record || record.agent !== agent) return null
      if (record.status === 'running') {
        record.controller.abort()
        // Killing the child is what settles the record; wait briefly so the
        // answer already says cancelled instead of the stale running state.
        await Promise.race([record.promise, new Promise((settle) => setTimeout(settle, 2_000))])
      }
      return snapshot(record)
    },
  }
}

/**
 * Build an SSH transport for one target descriptor.
 * The returned object never validates sandbox policy; callers do.
 */
export function createSshTransport(target) {
  const descriptor = target.transport || {}
  const host = assertHost(descriptor.host)
  const user = descriptor.user ? String(descriptor.user).trim() : ''
  const port = assertPort(descriptor.port)
  const identity = descriptor.identity ? String(descriptor.identity) : ''
  const conn = {
    host,
    user,
    port,
    identity,
    target: buildTarget(host, user),
  }

  async function exec(command, options = {}) {
    const text = String(command ?? '').trim()
    if (!text) throw new Error('command 不能为空。')

    const cwd = options.cwd ? String(options.cwd).trim() : ''
    const remoteCommand = cwd ? `cd ${shellQuote(cwd)} && ${text}` : text
    const args = baseArgs({
      tty: options.tty === true,
      batch: true,
      port,
      identity,
      target: conn.target,
    })
    args.push(remoteCommand)

    const result = await runChild(sshBin(), args, {
      timeoutMs: options.timeoutMs,
      stdin: options.stdin,
      signal: options.signal,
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
      host: conn.host,
      target: conn.target,
      command: text,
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

  async function transfer(options) {
    const direction = options.direction === 'download' ? 'download' : 'upload'
    const recursive = options.recursive === true
    const localPath = String(options.localPath ?? '')
    const remotePath = String(options.remotePath ?? '')
    if (!localPath) throw new Error('localPath 不能为空。')
    if (!remotePath) throw new Error('remotePath 不能为空。')

    const requested = ['scp', 'rsync', 'base64'].includes(options.engine) ? options.engine : 'auto'
    // A directory is what rsync is actually for (partial + resume), so auto
    // prefers it there and keeps scp for the single-file case it always nails.
    const order = requested === 'auto' ? (recursive ? ['rsync', 'scp'] : ['scp', 'rsync']) : [requested]
    const attempts = []
    let used = null

    for (const engine of order) {
      try {
        const output = await runEngine(engine, { direction, localPath, remotePath, recursive, options })
        used = { engine, output }
        break
      } catch (error) {
        const unavailable = error.unavailable === true
        attempts.push({ engine, error: error.message })
        if (engine === 'base64') break
        if (requested !== 'auto' || !unavailable) throw error
      }
    }

    if (!used && !attempts.some((item) => item.engine === 'base64')) {
      // Every ssh-side copier is missing locally; a small file can still travel
      // as base64 inside one ssh stdin pipe, which is the only remaining wire.
      try {
        const output = await runEngine('base64', { direction, localPath, remotePath, recursive, options })
        used = { engine: 'base64', output }
      } catch (error) {
        attempts.push({ engine: 'base64', error: error.message })
      }
    }

    if (!used) {
      const detail = attempts.map((item) => `${item.engine}: ${item.error}`).join('\n')
      throw new Error(`传输失败，没有可用引擎：\n${detail}`)
    }

    let verify = null
    if (options.verify !== false) {
      try {
        verify = await verifyTransfer({
          exec,
          localPath,
          remotePath,
          recursive,
          signal: options.signal,
        })
      } catch (error) {
        if (options.verify === true) throw error
        verify = { mode: 'unknown', ok: null, reason: error.message }
      }
      if (options.verify === true && verify?.ok === false) {
        throw new Error(
          `校验失败：本地与远端内容不一致（${verify.mode}）。${verify.reason || ''} 传输结果不可信，重传前请先确认目标路径。`,
        )
      }
    }

    const localInfo = await stat(localPath).catch(() => null)
    return {
      direction,
      host: conn.host,
      target: conn.target,
      localPath,
      remotePath,
      recursive,
      engine: used.engine,
      bytes: localInfo?.isFile() ? localInfo.size : null,
      output: used.output,
      attempts: attempts.length ? attempts : undefined,
      verify,
    }
  }

  function engineError(message, unavailable) {
    const error = new Error(message)
    error.unavailable = unavailable
    return error
  }

  async function runEngine(engine, { direction, localPath, remotePath, recursive, options }) {
    if (engine === 'rsync') {
      return rsyncTransfer({ direction, localPath, remotePath, recursive, options })
    }
    if (engine === 'base64') {
      return base64Transfer({ direction, localPath, remotePath, recursive, options })
    }
    return scpTransfer({ direction, localPath, remotePath, recursive, options })
  }

  async function scpTransfer({ direction, localPath, remotePath, recursive, options }) {
    const build = (legacy) => {
      const list = []
      if (recursive) list.push('-r')
      if (legacy) list.push('-O')
      if (port) list.push('-P', String(port))
      if (identity) list.push('-i', identity)
      list.push('-o', `ConnectTimeout=${CONNECT_TIMEOUT_SEC}`)
      const remote = `${conn.target}:${shellQuote(remotePath)}`
      if (direction === 'upload') list.push(localPath, remote)
      else list.push(remote, localPath)
      return list
    }

    let result = await runChild(scpBin(), build(false), {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (
      !result.timedOut &&
      result.exitCode !== 0 &&
      /subsystem request failed|sftp|protocol error/i.test(result.stderr || '')
    ) {
      const legacy = await runChild(scpBin(), build(true), {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      })
      if (legacy.exitCode === 0) result = legacy
    }

    if (result.spawnError) {
      throw engineError(
        missingBinaryHint(result.spawnError) || `无法启动 scp：${result.spawnError.message}`,
        result.spawnError.code === 'ENOENT',
      )
    }

    const stderr = normalizeTerminal(result.stderr).trim()
    if (result.exitCode !== 0) {
      throw engineError(
        `scp ${direction === 'upload' ? '上传' : '下载'}失败（exit ${result.exitCode ?? '?'}）${stderr ? `：\n${stderr}` : '。'}${authHint(stderr)}`,
        ENGINE_UNAVAILABLE_RE.test(stderr),
      )
    }
    return stderr
  }

  async function rsyncTransfer({ direction, localPath, remotePath, recursive, options }) {
    if (!recursive && direction === 'upload') {
      const info = await stat(localPath).catch(() => null)
      if (info?.isDirectory()) throw new Error('本地是目录：rsync 传输目录需要 recursive=true。')
    }
    const remoteShell = ['ssh', '-o', `ConnectTimeout=${CONNECT_TIMEOUT_SEC}`, '-o', 'BatchMode=yes']
    if (port) remoteShell.push('-p', String(port))
    if (identity) remoteShell.push('-i', identity)

    const args = ['-a', '--partial', '--human-readable', '--info=progress2']
    if (options.bwlimit) args.push(`--bwlimit=${options.bwlimit}`)
    args.push('-e', remoteShell.map((part) => (/[\s"']/.test(part) ? JSON.stringify(part) : part)).join(' '))

    const remote = `${conn.target}:${shellQuote(remotePath)}`
    if (direction === 'upload') args.push(localPath, remote)
    else args.push(remote, localPath)

    const result = await runChild(rsyncBin(), args, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (result.spawnError) {
      throw engineError(
        `本机没有 rsync（${result.spawnError.code === 'ENOENT' ? 'ENOENT' : result.spawnError.message}）；可改用 engine="scp"。`,
        result.spawnError.code === 'ENOENT',
      )
    }
    const stderr = normalizeTerminal(result.stderr).trim()
    if (result.exitCode !== 0) {
      throw engineError(
        `rsync ${direction === 'upload' ? '上传' : '下载'}失败（exit ${result.exitCode ?? '?'}）${stderr ? `：\n${stderr}` : '。'}`,
        ENGINE_UNAVAILABLE_RE.test(stderr) || /rsync: (failed to exec|command not found)/i.test(stderr),
      )
    }
    return normalizeTerminal(result.stdout).trim() || stderr
  }

  async function base64Transfer({ direction, localPath, remotePath, recursive, options }) {
    if (recursive) {
      throw engineError('base64 引擎只支持单个文件；目录请用 recursive + rsync/scp。', false)
    }
    const args = baseArgs({ batch: true, port, identity, target: conn.target })

    if (direction === 'upload') {
      const info = await stat(localPath)
      if (!info.isFile()) throw new Error(`base64 上传只接受普通文件：${localPath}`)
      if (info.size > MAX_BASE64_BYTES) {
        throw new Error(
          `文件 ${info.size} 字节超过 base64 引擎上限 ${MAX_BASE64_BYTES} 字节；请改用 scp/rsync。`,
        )
      }
      const payload = (await readFile(localPath)).toString('base64')
      const result = await runChild(sshBin(), [...args, `base64 -d > ${shellQuote(remotePath)}`], {
        stdin: payload,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      })
      if (result.spawnError) throw engineError(`无法启动 ssh：${result.spawnError.message}`, true)
      const stderr = normalizeTerminal(result.stderr).trim()
      if (result.exitCode !== 0) {
        throw engineError(
          `base64 上传失败（exit ${result.exitCode ?? '?'}）：${stderr || '远端没有 base64 命令'}${authHint(stderr)}`,
          /base64: (not found|command not found)/i.test(stderr),
        )
      }
      return `base64 上传 ${info.size} 字节`
    }

    const result = await runChild(sshBin(), [...args, `base64 < ${shellQuote(remotePath)}`], {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (result.spawnError) throw engineError(`无法启动 ssh：${result.spawnError.message}`, true)
    const stderr = normalizeTerminal(result.stderr).trim()
    if (result.exitCode !== 0) {
      throw engineError(
        `base64 下载失败（exit ${result.exitCode ?? '?'}）：${stderr || '远端读取失败'}${authHint(stderr)}`,
        ENGINE_UNAVAILABLE_RE.test(stderr),
      )
    }
    const encoded = normalizeTerminal(result.stdout).replace(/\s+/g, '')
    const data = Buffer.from(encoded, 'base64')
    await mkdir(dirname(localPath), { recursive: true })
    await writeFile(localPath, data)
    return `base64 下载 ${data.length} 字节`
  }

  async function verifyTransfer({ exec: runCommand, localPath, remotePath, recursive, signal }) {
    const info = await stat(localPath)
    if (!recursive && info.isFile()) {
      const localHash = await localFileSha256(localPath)
      const remote = await remoteFileSha256(runCommand, remotePath, signal)
      if (!remote) {
        return { mode: 'sha256', ok: null, local: localHash, reason: '远端没有 sha256sum / shasum / Get-FileHash，无法校验' }
      }
      return {
        mode: 'sha256',
        ok: remote.hash === localHash,
        local: localHash,
        remote: remote.hash,
        via: remote.via,
      }
    }

    const localFiles = await localDirectoryFileCount(localPath)
    const remoteFiles = await remoteFileCount(runCommand, remotePath, signal)
    if (remoteFiles === null) {
      return { mode: 'manifest', ok: null, localFiles, reason: '远端没有 find/wc，无法统计文件数' }
    }
    return {
      mode: 'manifest',
      ok: remoteFiles === localFiles,
      localFiles,
      remoteFiles,
    }
  }

  /**
   * Spawn a child whose stdio is the remote login shell.
   * Session bookkeeping lives in the caller so this stays a thin wire.
   */
  function spawnShell(options = {}) {
    const args = baseArgs({
      tty: true,
      batch: true,
      port,
      identity,
      target: conn.target,
    })
    const [command, ...prefix] = sshBin()
    const child = spawn(command, [...prefix, ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    return child
  }

  async function probe(options = {}) {
    const workdir = options.workdir ? String(options.workdir) : ''
    const cwd = workdir || undefined
    const first = await exec('uname -s 2>/dev/null || echo unknown', {
      cwd,
      timeoutMs: PROBE_TIMEOUT_MS,
      signal: options.signal,
    })
    const os = (first.stdout || '').trim()

    if (first.exitCode === 0 && /^(linux|darwin|freebsd|openbsd|netbsd|sunos|aix)/i.test(os)) {
      const posix = await exec(POSIX_PROBE, { cwd, timeoutMs: PROBE_TIMEOUT_MS, signal: options.signal })
      const fields = parseProbeOutput(posix.stdout)
      const scheduler =
        fields.sbatch === 'yes' ? 'slurm'
          : fields.qsub === 'yes' ? 'pbs'
            : fields.nohup === 'yes' ? 'nohup'
              : 'none'
      return {
        ok: true,
        shell: 'bash',
        os: fields.shell || os,
        scheduler,
        capabilities: {
          rsync: fields.rsync === 'yes',
          slurm: fields.sbatch === 'yes',
          pbs: fields.qsub === 'yes',
          tmux: fields.tmux === 'yes',
          nohup: fields.nohup === 'yes',
        },
        home: fields.home || null,
        cwd: fields.pwd || null,
        disk: diskFromDf(posix.stdout),
      }
    }

    // Not a POSIX login shell: try PowerShell, then cmd, so a Windows host is
    // reported instead of silently degrading to "unknown".
    const ps = await exec(
      'powershell -NoProfile -NonInteractive -Command "$PSVersionTable.PSVersion.ToString()"',
      { cwd, timeoutMs: PROBE_TIMEOUT_MS, signal: options.signal },
    )
    if (ps.exitCode === 0 && /\d+\.\d+/.test(ps.stdout || '')) {
      const disk = await exec(
        'powershell -NoProfile -NonInteractive -Command "(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Free -ne $null } | Select-Object -First 1 | ForEach-Object { \'{0}|{1}|{2}\' -f $_.Name, $_.Free, $_.Used })"',
        { cwd, timeoutMs: PROBE_TIMEOUT_MS, signal: options.signal },
      )
      const parts = (disk.stdout || '').trim().split('|')
      return {
        ok: true,
        shell: 'powershell',
        os: 'windows',
        scheduler: 'windows',
        capabilities: { rsync: false, slurm: false, pbs: false, tmux: false, nohup: false },
        home: null,
        cwd: null,
        disk:
          parts.length === 3 && Number.isFinite(Number(parts[1]))
            ? { path: `${parts[0]}:`, freeBytes: Number(parts[1]), totalBytes: Number(parts[1]) + Number(parts[2] || 0) }
            : null,
      }
    }

    const cmd = await exec('cmd /c ver', { timeoutMs: PROBE_TIMEOUT_MS, signal: options.signal })
    if (cmd.exitCode === 0 && /windows/i.test(cmd.stdout || '')) {
      return {
        ok: true,
        shell: 'powershell',
        os: 'windows',
        scheduler: 'windows',
        capabilities: { rsync: false, slurm: false, pbs: false, tmux: false, nohup: false },
        home: null,
        cwd: null,
        disk: null,
      }
    }

    return {
      ok: false,
      shell: 'unknown',
      os: os || 'unknown',
      scheduler: 'none',
      capabilities: { rsync: false, slurm: false, pbs: false, tmux: false, nohup: false },
      home: null,
      cwd: null,
      disk: null,
      reason: '无法识别远端的登录 shell；请在目标配置里显式指定 shell 与 scheduler。',
    }
  }

  return {
    kind: 'ssh',
    conn,
    exec,
    transfer,
    spawnShell,
    probe,
    describe() {
      return { kind: 'ssh', target: conn.target, host: conn.host, port: conn.port }
    },
  }
}

export function awsBin() {
  return parseBin(process.env.PAPEREAD_AWS_BIN, 'aws')
}

/**
 * Object-storage transport: one bucket prefix, no shell, no scheduler.
 * `transfer` is the only verb, which is why the target-shape validator refuses
 * shell/scheduler config for it.
 */
export function createS3Transport(target) {
  const descriptor = target.transport || {}
  const bucket = String(descriptor.bucket || '').trim().replace(/^s3:\/\//, '').replace(/\/+$/, '')
  if (!bucket) throw new Error('S3 目标缺少 transport.bucket。')
  const prefix = String(descriptor.prefix || '').replace(/^\/+|\/+$/g, '')

  function globalArgs() {
    const args = []
    if (descriptor.region) args.push('--region', String(descriptor.region))
    if (descriptor.profile) args.push('--profile', String(descriptor.profile))
    if (descriptor.endpoint) args.push('--endpoint-url', String(descriptor.endpoint))
    return args
  }

  function uriOf(key) {
    const parts = [prefix, String(key || '').replace(/^\/+/, '')].filter(Boolean)
    return `s3://${bucket}/${parts.join('/')}`
  }

  async function run(args, options = {}) {
    const result = await runChild(awsBin(), [...args, ...globalArgs()], {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (result.spawnError) {
      throw new Error(
        result.spawnError.code === 'ENOENT'
          ? '本机没有 aws CLI：安装 AWS CLI 或用 PAPEREAD_AWS_BIN 指定路径。'
          : `无法启动 aws：${result.spawnError.message}`,
      )
    }
    const stderr = normalizeTerminal(result.stderr).trim()
    return { exitCode: result.exitCode, stdout: normalizeTerminal(result.stdout).trim(), stderr }
  }

  async function exec() {
    throw new Error('对象存储目标不能执行命令：它只支持 transfer（aws s3 cp）。')
  }

  async function transfer(options) {
    const direction = options.direction === 'download' ? 'download' : 'upload'
    const recursive = options.recursive === true
    const localPath = String(options.localPath ?? '')
    const remotePath = String(options.remotePath ?? '')
    if (!localPath) throw new Error('localPath 不能为空。')
    if (!remotePath) throw new Error('remotePath 不能为空（S3 上是对象 key）。')

    const remote = uriOf(remotePath)
    const args = ['s3', 'cp']
    if (recursive) args.push('--recursive')
    if (direction === 'upload') args.push(localPath, remote)
    else args.push(remote, localPath)

    const result = await run(args, options)
    if (result.exitCode !== 0) {
      throw new Error(
        `S3 ${direction === 'upload' ? '上传' : '下载'}失败（exit ${result.exitCode ?? '?'}）：${result.stderr || '未知错误'}`,
      )
    }

    let verify = null
    if (options.verify !== false) {
      if (!recursive) {
        const info = await stat(localPath).catch(() => null)
        const head = await run(['s3api', 'head-object', '--bucket', bucket, '--key', [prefix, remotePath.replace(/^\/+/, '')].filter(Boolean).join('/'), '--query', 'ContentLength', '--output', 'text'], options)
        const remoteBytes = Number(head.stdout)
        if (info?.isFile() && Number.isFinite(remoteBytes)) {
          verify = { mode: 'size', ok: remoteBytes === info.size, localBytes: info.size, remoteBytes }
        } else {
          verify = { mode: 'size', ok: null, reason: head.stderr || '无法读取远端对象大小' }
        }
      } else {
        verify = { mode: 'none', ok: null, reason: '目录传输请用 aws s3 sync 或逐文件核对' }
      }
    }

    const localInfo = await stat(localPath).catch(() => null)
    return {
      direction,
      host: `s3://${bucket}`,
      target: `s3://${bucket}`,
      localPath,
      remotePath,
      recursive,
      engine: 's3',
      bytes: localInfo?.isFile() ? localInfo.size : null,
      output: result.stdout,
      verify,
    }
  }

  async function probe() {
    const head = await run(['s3api', 'head-bucket', '--bucket', bucket])
    return {
      ok: head.exitCode === 0,
      shell: 'object-storage',
      os: 'object-storage',
      scheduler: 'none',
      capabilities: { rsync: false, slurm: false, pbs: false, tmux: false, nohup: false },
      home: null,
      cwd: null,
      disk: null,
      reason: head.exitCode === 0 ? undefined : head.stderr || '无法访问 bucket',
    }
  }

  return {
    kind: 's3',
    conn: { bucket, prefix, target: `s3://${bucket}` },
    exec,
    transfer,
    spawnShell() {
      throw new Error('对象存储没有交互式 shell。')
    },
    probe,
    describe() {
      return { kind: 's3', bucket, prefix }
    },
  }
}

/**
 * Resolve a descriptor into a live transport. The switch exists so the tool
 * layer never branches on transport type itself.
 */
export function createTransport(target) {
  const type = target?.transport?.type || 'ssh'
  if (type === 'ssh') return createSshTransport(target)
  if (type === 's3') return createS3Transport(target)
  throw new Error(`transport.type=${type} 尚未实现（当前支持：ssh / s3）。`)
}
