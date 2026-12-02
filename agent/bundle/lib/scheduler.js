/**
 * Remote scheduler adapters.
 *
 * A target's `scheduler` field answers "where do long-running jobs go". Four
 * worlds exist in practice and they are tried in the order lab users actually
 * hit them: Slurm clusters first, then plain POSIX boxes (nohup), then Windows
 * hosts (Start-Process), then PBS/Torque. Detection is advisory — an explicit
 * descriptor value always wins — but `remote_targets probe` reports what the
 * far side really has, so the model rarely has to guess.
 *
 * All adapters share one contract, so the tool layer never branches:
 *   submit({ command, name, cwd, logPath, queue, cpus, gpus, walltime }) -> { remoteId, pid, logPath }
 *   status(record)                                                        -> { state, exitCode }
 *   logs(record, { lines })                                               -> string
 *   cancel(record)                                                        -> void
 *
 * Every script writes an `<log>.exit` marker after the payload command, which
 * is the only exit signal nohup/Start-Process can offer; Slurm and PBS prefer
 * their own state when it is available.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { clampInt, psQuote } from './transport.js'
import { probeTarget, resolveTarget, transportForTarget } from './targets.js'

export const name = 'research-remote-jobs'
export const inject = ['tools', 'sandboxPolicy']

/** Preference order when a host could carry more than one scheduler. */
export const SCHEDULER_ORDER = ['slurm', 'nohup', 'windows', 'pbs']

const JOB_DIR = 'paperead-jobs'
const MAX_LOG_LINES = 2_000
const DEFAULT_LOG_LINES = 200

/** POSIX double-quote escaping; keeps `$HOME` expandable while defusing quotes. */
function dq(value) {
  return `"${String(value).replace(/(["\\$`])/g, '\\$1')}"`
}

function safeName(value) {
  const text = String(value || '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 64)
  return text || 'job'
}

function joinRemote(dir, file) {
  return `${String(dir).replace(/[\\/]+$/, '')}/${file}`
}

function firstLine(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || ''
}

function exitCodeOf(text) {
  const match = /-?\d+/.exec(String(text || ''))
  return match ? Number(match[0]) : null
}

/** Slurm/PBS ids may carry a cluster suffix; the numeric head is what commands take. */
function numericId(value) {
  const match = /^\d+/.exec(String(value || '').trim())
  return match ? match[0] : ''
}

/**
 * Pick the scheduler for one target. The descriptor is authoritative; detection
 * only fills in `auto`, and the shared order keeps two capable hosts consistent.
 */
export function chooseScheduler(target, probe) {
  const declared = target.scheduler && target.scheduler !== 'auto' ? target.scheduler : ''
  if (declared) return { kind: declared, declared: true }

  // Detection already encodes the real precedence (a PBS cluster still has
  // nohup installed, and queueing must win over plain nohup there).
  const detected = ['slurm', 'pbs', 'nohup', 'windows'].includes(probe?.scheduler) ? probe.scheduler : ''
  if (detected) return { kind: detected, declared: false, detected: true }

  const caps = probe?.capabilities || {}
  const candidates = {
    slurm: caps.slurm === true,
    nohup: caps.nohup === true,
    windows: probe?.shell === 'powershell',
    pbs: caps.pbs === true,
  }
  for (const kind of SCHEDULER_ORDER) {
    if (candidates[kind]) return { kind, declared: false }
  }
  return { kind: 'none', declared: false }
}

const SLURM_STATES = {
  PENDING: 'queued',
  CONFIGURING: 'queued',
  REQUEUED: 'queued',
  RESIZING: 'queued',
  RUNNING: 'running',
  COMPLETING: 'running',
  SUSPENDED: 'running',
  COMPLETED: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  TIMEOUT: 'failed',
  OUT_OF_MEMORY: 'failed',
  NODE_FAIL: 'failed',
  PREEMPTED: 'failed',
  BOOT_FAIL: 'failed',
  DEADLINE: 'failed',
}

function mapSlurmState(raw) {
  const key = String(raw || '').trim().toUpperCase().split(/\s+/)[0]
  return SLURM_STATES[key] || 'unknown'
}

const PBS_STATES = {
  Q: 'queued',
  H: 'queued',
  W: 'queued',
  T: 'queued',
  R: 'running',
  E: 'running',
  B: 'running',
  C: 'done',
  F: 'failed',
}

/**
 * Build the adapter for one target. The adapter is stateless: every call
 * carries its own record, so a lost in-memory table still leaves the job
 * addressable by `remoteId` + `logPath`.
 */
export function createJobAdapter({ kind, transport, probe }) {
  const home = probe?.home || ''
  const posixBase = joinRemote(home || '$HOME', `.${JOB_DIR}`)
  const windowsBase = `%USERPROFILE%\\${JOB_DIR}`

  async function run(command, options = {}) {
    const result = await transport.exec(command, {
      timeoutMs: options.timeoutMs ?? 60_000,
      stdin: options.stdin,
      cwd: options.cwd,
      signal: options.signal,
    })
    if (result.exitCode !== 0) {
      const detail = (result.output || '').trim()
      throw new Error(
        `远端命令失败（exit ${result.exitCode ?? '?'}）：${detail || '没有输出'}${result.hint || ''}`,
      )
    }
    return result
  }

  function posixAdapter(delegate, executable) {
    return {
      kind,
      executable,
      describe() {
        return { kind, home: home || '$HOME', dir: posixBase }
      },
      async submit(job, options) {
        await run(`mkdir -p ${dq(posixBase)}`, { signal: options.signal })
        const scriptPath = joinRemote(posixBase, `${job.name}.sh`)
        await run(`cat > ${dq(scriptPath)}`, { stdin: job.script, signal: options.signal })
        return delegate({ job, scriptPath, options })
      },
      async status(record, options) {
        const marker = record.exitPath
        const probeCommand = [
          `if [ -f ${dq(marker)} ]; then echo "EXIT $(cat ${dq(marker)})"`,
          `elif [ -n ${dq(String(record.pid || ''))} ] && kill -0 ${Number(record.pid) || 0} 2>/dev/null; then echo RUNNING`,
          `else echo GONE; fi`,
        ].join('; ')
        const result = await run(probeCommand, { signal: options.signal })
        const line = firstLine(result.stdout)
        if (line.startsWith('EXIT')) {
          const code = exitCodeOf(line)
          return { state: code === 0 ? 'done' : 'failed', exitCode: code, source: 'marker' }
        }
        if (line === 'RUNNING') return { state: 'running', exitCode: null, source: 'pid' }
        return { state: 'unknown', exitCode: null, source: 'pid' }
      },
      async logs(record, options) {
        const lines = clampInt(options.lines, 1, MAX_LOG_LINES, DEFAULT_LOG_LINES)
        const result = await run(`tail -n ${lines} ${dq(record.logPath)} 2>/dev/null || echo "(还没有日志)"`, {
          signal: options.signal,
        })
        return result.stdout.trim() || '(还没有日志)'
      },
      async cancel(record, options) {
        await run(`if [ -n ${dq(String(record.pid || ''))} ]; then kill ${Number(record.pid) || 0} 2>/dev/null || true; fi`, {
          signal: options.signal,
        })
        await run(`echo 130 > ${dq(record.exitPath)}`, { signal: options.signal })
      },
    }
  }

  if (kind === 'slurm') {
    return posixAdapter(async ({ job, scriptPath, options }) => {
      const result = await run(`cd ${dq(job.cwd)} && sbatch --parsable ${dq(scriptPath)}`, {
        signal: options.signal,
      })
      const remoteId = firstLine(result.stdout).split(';')[0].trim()
      if (!/^\d+/.test(remoteId)) {
        throw new Error(`sbatch 没有返回作业号：${firstLine(result.stdout) || '(空输出)'}`)
      }
      return { remoteId, pid: null }
    }, 'sbatch')
  }

  if (kind === 'pbs') {
    return posixAdapter(async ({ job, scriptPath, options }) => {
      const result = await run(`cd ${dq(job.cwd)} && qsub ${dq(scriptPath)}`, { signal: options.signal })
      const remoteId = firstLine(result.stdout)
      if (!remoteId) throw new Error('qsub 没有返回作业号。')
      return { remoteId, pid: null }
    }, 'qsub')
  }

  if (kind === 'nohup') {
    return posixAdapter(async ({ job, scriptPath, options }) => {
      const result = await run(
        `cd ${dq(job.cwd)} && nohup bash ${dq(scriptPath)} > /dev/null 2>&1 & echo $!`,
        { signal: options.signal },
      )
      const pid = Number(firstLine(result.stdout))
      if (!Number.isInteger(pid) || pid <= 0) throw new Error(`nohup 没有返回 pid：${firstLine(result.stdout)}`)
      return { remoteId: String(pid), pid }
    }, 'nohup')
  }

  if (kind === 'windows') {
    const quote = (value) => `"${String(value).replace(/"/g, '""')}"`
    return {
      kind,
      executable: 'Start-Process',
      describe() {
        return { kind, home: '%USERPROFILE%', dir: windowsBase }
      },
      async submit(job, options) {
        await run(`if not exist "${windowsBase}" mkdir "${windowsBase}"`, { signal: options.signal })
        const scriptPath = `${windowsBase}\\${job.name}.ps1`
        await run(
          `powershell -NoProfile -NonInteractive -Command "$input | Set-Content -LiteralPath ${psQuote(scriptPath)} -Encoding UTF8"`,
          { stdin: job.script, signal: options.signal },
        )
        const command = [
          `$p = Start-Process -FilePath 'powershell'`,
          `-ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${psQuote(scriptPath)}`,
          `-WindowStyle Hidden -PassThru`,
          `-RedirectStandardOutput ${psQuote(job.logPath)}`,
          `-RedirectStandardError ${psQuote(job.logPath)}`,
          `; $p.Id`,
        ].join(' ')
        const result = await run(`powershell -NoProfile -NonInteractive -Command ${quote(command)}`, {
          signal: options.signal,
        })
        const pid = Number(firstLine(result.stdout))
        if (!Number.isInteger(pid) || pid <= 0) {
          throw new Error(`Start-Process 没有返回 pid：${firstLine(result.stdout) || '(空输出)'}`)
        }
        return { remoteId: String(pid), pid }
      },
      async status(record, options) {
        const pid = Number(record.pid) || 0
        const command = [
          `if (Test-Path -LiteralPath ${psQuote(record.exitPath)}) { 'EXIT ' + (Get-Content -LiteralPath ${psQuote(record.exitPath)} -Raw).Trim() }`,
          `elseif (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'RUNNING' }`,
          `else { 'GONE' }`,
        ].join(' ')
        const result = await run(`powershell -NoProfile -NonInteractive -Command ${quote(command)}`, {
          signal: options.signal,
        })
        const line = firstLine(result.stdout)
        if (line.startsWith('EXIT')) {
          const code = exitCodeOf(line)
          return { state: code === 0 ? 'done' : 'failed', exitCode: code, source: 'marker' }
        }
        return { state: line === 'RUNNING' ? 'running' : 'unknown', exitCode: null, source: 'process' }
      },
      async logs(record, options) {
        const lines = clampInt(options.lines, 1, MAX_LOG_LINES, DEFAULT_LOG_LINES)
        const command = `if (Test-Path -LiteralPath ${psQuote(record.logPath)}) { Get-Content -LiteralPath ${psQuote(record.logPath)} -Tail ${lines} } else { '(还没有日志)' }`
        const result = await run(`powershell -NoProfile -NonInteractive -Command ${quote(command)}`, {
          signal: options.signal,
        })
        return result.stdout.trim() || '(还没有日志)'
      },
      async cancel(record, options) {
        const pid = Number(record.pid) || 0
        await run(
          `powershell -NoProfile -NonInteractive -Command ${quote(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue; Set-Content -LiteralPath ${psQuote(record.exitPath)} -Value 130 -Encoding ascii`)}`,
          { signal: options.signal },
        )
      },
    }
  }

  throw new Error(`未知调度器 ${kind}；可选：${SCHEDULER_ORDER.join(' / ')}。`)
}

/** Build the submit payload (script text + paths) for one adapter kind. */
export function buildJobPayload({ kind, name, command, cwd, queue, cpus, gpus, walltime, probe }) {
  const safe = safeName(name)
  const home = probe?.home || ''
  const posixBase = joinRemote(home || '$HOME', `.${JOB_DIR}`)
  const windowsBase = `%USERPROFILE%\\${JOB_DIR}`
  const workdir = cwd || probe?.cwd || home || '.'

  if (kind === 'windows') {
    const logPath = `${windowsBase}\\${safe}.log`
    const exitPath = `${windowsBase}\\${safe}.exit`
    const script = [
      `Set-Location -LiteralPath ${psQuote(workdir)}`,
      command,
      `$code = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } elseif ($?) { 0 } else { 1 }`,
      `Set-Content -LiteralPath ${psQuote(exitPath)} -Value $code -Encoding ascii`,
    ].join('\n')
    return { name: safe, cwd: workdir, logPath, exitPath, script }
  }

  const logPath = joinRemote(posixBase, `${safe}.log`)
  const exitPath = joinRemote(posixBase, `${safe}.exit`)
  const directives = []

  if (kind === 'slurm') {
    const resources = []
    if (cpus) resources.push(`--cpus-per-task=${clampInt(cpus, 1, 512, 1)}`)
    if (gpus) resources.push(`--gres=gpu:${clampInt(gpus, 1, 64, 1)}`)
    if (walltime) resources.push(`--time=${String(walltime).replace(/[^0-9:-]/g, '')}`)
    directives.push(`#SBATCH --job-name=${safe}`)
    directives.push(`#SBATCH --output=${logPath}`)
    directives.push(`#SBATCH --error=${logPath}`)
    if (queue) directives.push(`#SBATCH --partition=${safeName(queue)}`)
    directives.push(...resources.map((item) => `#SBATCH ${item}`))
  } else if (kind === 'pbs') {
    directives.push(`#PBS -N ${safe}`)
    directives.push(`#PBS -o ${logPath}`)
    directives.push(`#PBS -e ${logPath}`)
    if (queue) directives.push(`#PBS -q ${safeName(queue)}`)
    if (cpus) directives.push(`#PBS -l nodes=1,ppn=${clampInt(cpus, 1, 512, 1)}`)
    if (walltime) directives.push(`#PBS -l walltime=${String(walltime).replace(/[^0-9:]/g, '')}`)
  }

  // Slurm and PBS redirect the script's output themselves; only nohup needs the
  // shell to do it, and truncating a scheduler-owned log would erase its header.
  const body = kind === 'slurm' || kind === 'pbs' ? command : `{ ${command}\n} > ${dq(logPath)} 2>&1`
  const script = [
    '#!/bin/bash',
    ...directives,
    `cd ${dq(workdir)} || exit 97`,
    body,
    'code=$?',
    `echo $code > ${dq(exitPath)}`,
    'exit $code',
  ].join('\n')

  return { name: safe, cwd: workdir, logPath, exitPath, script }
}

function schedulerStatusText(state) {
  if (state === 'queued') return '排队中'
  if (state === 'running') return '运行中'
  if (state === 'done') return '已完成'
  if (state === 'failed') return '失败'
  if (state === 'cancelled') return '已取消'
  return '状态未知'
}

/** Resolve the remote world for one call: target + probe + adapter. */
async function openTarget(targetId, options = {}) {
  const target = await resolveTarget(targetId)
  const probe = await probeTarget(target, { signal: options.signal, refresh: options.refresh })
  if (target.transport.type !== 'ssh') {
    throw new Error(`目标 ${target.id} 是 ${target.transport.type}，没有调度器；只有 ssh 目标能提交作业。`)
  }
  if (!probe.ok) {
    throw new Error(`目标 ${target.id} 探测失败：${probe.reason || '无法连接'}；先确认能 ssh 登录。`)
  }
  const chosen = chooseScheduler(target, probe)
  if (chosen.kind === 'none') {
    throw new Error(
      `目标 ${target.id} 上没有可用的调度器（探测到 shell=${probe.shell}）；用 ssh_exec 直接跑，或在配置里指定 scheduler。`,
    )
  }
  const transport = transportForTarget(target)
  const adapter = createJobAdapter({ kind: chosen.kind, transport, probe })
  return { target, probe, chosen, adapter }
}

export function apply(ctx) {
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const jobs = new Map()
  let sequence = 0

  function policyOf(exec) {
    return sandboxPolicy?.resolve({ session: exec?.agent?.session }) || {}
  }

  function assertWritable(exec) {
    if (policyOf(exec).mode === 'read-only') {
      throw new Error('当前是只读模式：提交或取消远端作业会改动远端，请先切换到「工作区写入」或「完全权限」。')
    }
  }

  function jobsOf(agent) {
    return [...jobs.values()].filter((job) => job.agent === agent)
  }

  function summary(job) {
    return {
      jobId: job.id,
      targetId: job.targetId,
      scheduler: job.scheduler,
      status: job.status,
      state: job.state,
      exitCode: job.exitCode,
      name: job.name,
      command: job.command,
      cwd: job.cwd,
      remoteId: job.remoteId,
      pid: job.pid,
      logPath: job.logPath,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    }
  }

  function recordOf(exec, jobId) {
    const job = jobs.get(String(jobId || '').trim())
    if (!job) throw new Error(`没有找到作业 ${jobId || '(空)'}；用 action="list" 查看当前作业。`)
    if (job.agent !== exec.agent) throw new Error('该作业属于另一个 agent，不能访问。')
    return job
  }

  async function submit(exec, args) {
    assertWritable(exec)
    const { target, probe, chosen, adapter } = await openTarget(args.target, { signal: exec.signal })
    const name = safeName(args.name || `job${sequence + 1}`)
    const payload = buildJobPayload({
      kind: chosen.kind,
      name,
      command: String(args.command || '').trim(),
      cwd: args.cwd || target.workdir || '',
      queue: args.queue,
      cpus: args.cpus,
      gpus: args.gpus,
      walltime: args.walltime,
      probe,
    })
    if (!payload.script.trim()) throw new Error('command 不能为空。')

    const started = await adapter.submit(payload, { signal: exec.signal })
    const job = {
      id: `job${++sequence}`,
      agent: exec.agent,
      targetId: target.id,
      scheduler: chosen.kind,
      name: payload.name,
      command: String(args.command || '').trim(),
      cwd: payload.cwd,
      logPath: payload.logPath,
      exitPath: payload.exitPath,
      remoteId: started.remoteId,
      pid: started.pid ?? null,
      state: 'queued',
      status: 'queued',
      exitCode: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    jobs.set(job.id, job)
    return { action: 'submit', job: summary(job), scheduler: chosen.kind, declared: chosen.declared, probe: { shell: probe.shell, scheduler: probe.scheduler } }
  }

  async function refreshJob(exec, args) {
    const job = recordOf(exec, args.jobId)
    const target = await resolveTarget(job.targetId)
    const probe = await probeTarget(target, { signal: exec.signal })
    const transport = transportForTarget(target)
    const adapter = createJobAdapter({ kind: job.scheduler, transport, probe })

    if (job.scheduler === 'slurm' && job.remoteId) {
      const id = numericId(job.remoteId)
      const squeue = await transport.exec(`squeue -h -j ${id} -o '%T' 2>/dev/null`, {
        timeoutMs: 30_000,
        signal: exec.signal,
      })
      const live = firstLine(squeue.stdout)
      if (live) {
        job.state = mapSlurmState(live)
      } else {
        const sacct = await transport.exec(
          `sacct -j ${id} -n -X -o State,ExitCode -P 2>/dev/null | head -n 1`,
          { timeoutMs: 30_000, signal: exec.signal },
        )
        const line = firstLine(sacct.stdout)
        if (line) {
          const [state, exit] = line.split('|')
          job.state = mapSlurmState(state)
          const code = exit?.split(':')[0]
          job.exitCode = code === undefined || code === '' ? null : Number(code)
        } else {
          job.state = 'unknown'
        }
      }
    } else if (job.scheduler === 'pbs' && job.remoteId) {
      const qstat = await transport.exec(
        `qstat -f ${dq(String(job.remoteId))} 2>/dev/null | grep -E 'job_state|Exit_status'`,
        { timeoutMs: 30_000, signal: exec.signal },
      )
      const text = qstat.stdout
      const state = /job_state\s*=\s*(\w)/.exec(text)
      const exit = /Exit_status\s*=\s*(-?\d+)/.exec(text)
      if (state) job.state = PBS_STATES[state[1].toUpperCase()] || 'unknown'
      if (exit) job.exitCode = Number(exit[1])
      if (!state && !exit) {
        const marker = await transport.exec(`cat ${dq(job.exitPath)} 2>/dev/null`, {
          timeoutMs: 30_000,
          signal: exec.signal,
        })
        const code = exitCodeOf(marker.stdout)
        job.state = code === null ? 'unknown' : code === 0 ? 'done' : 'failed'
        job.exitCode = code
      }
    } else {
      const state = await adapter.status(job, { signal: exec.signal })
      job.state = state.state
      job.exitCode = state.exitCode
    }

    job.status = job.state
    job.updatedAt = Date.now()
    return job
  }

  ctx.tools.register(
    defineTool({
      name: 'remote_jobs',
      description:
        'Submit and track long-running remote jobs. The scheduler is chosen per target in this order: slurm (sbatch/squeue/sacct) → nohup (plain POSIX host) → windows (Start-Process) → pbs (qsub/qstat); an explicit scheduler in the target descriptor wins. action="submit" starts a command detached and returns a jobId; "status" reads the live state and exit code; "logs" tails the job log; "cancel" stops it; "list" shows this agent\'s jobs. Use remote_targets probe first if you do not know what the host supports.',
      parameters: {
        action: {
          type: 'string',
          enum: ['submit', 'status', 'logs', 'cancel', 'list'],
          description: 'submit = start a job (default when command is given); status/logs/cancel act on a jobId; list = this agent\'s jobs.',
        },
        target: { type: 'string', description: 'Target id from remote-targets.json. Required for submit.' },
        command: { type: 'string', description: 'Shell command to run on the remote host (submit).' },
        name: { type: 'string', description: 'Job name; also the script/log file stem.' },
        cwd: { type: 'string', description: 'Remote working directory for the job; defaults to the target workdir.' },
        queue: { type: 'string', description: 'Scheduler partition/queue (slurm -p, pbs -q).' },
        cpus: { type: 'number', description: 'CPU count (slurm --cpus-per-task, pbs ppn).' },
        gpus: { type: 'number', description: 'GPU count (slurm --gres=gpu:N).' },
        walltime: { type: 'string', description: 'Time limit, e.g. 04:00:00 or 2-00:00:00.' },
        jobId: { type: 'string', description: 'Job id returned by submit.' },
        lines: { type: 'number', description: `Log lines to tail, default ${DEFAULT_LOG_LINES}, max ${MAX_LOG_LINES}.` },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (Array.isArray(value?.jobs)) {
            if (!value.jobs.length) return [{ type: 'text', text: '当前没有远端作业。' }]
            return [
              {
                type: 'text',
                text: value.jobs
                  .map(
                    (job) =>
                      `${job.jobId} · ${job.scheduler} · ${schedulerStatusText(job.status)} · ${job.name}${job.exitCode === null || job.exitCode === undefined ? '' : ` (exit ${job.exitCode})`} · ${job.targetId}`,
                  )
                  .join('\n'),
              },
            ]
          }
          const job = value?.job
          if (!job) return [{ type: 'text', text: '(无结果)' }]
          const head = `${job.jobId} · ${job.scheduler} · ${schedulerStatusText(job.status)}${job.exitCode === null || job.exitCode === undefined ? '' : ` · exit ${job.exitCode}`} · ${job.name}`
          const where = `\n目标 ${job.targetId} · ${job.remoteId ? `remote ${job.remoteId}` : '本地记录'} · 日志 ${job.logPath}`
          const log = value?.log ? `\n\n${value.log}` : ''
          return [{ type: 'text', text: `${head}${where}${log}` }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'remote_jobs',
          action: value?.action ?? 'list',
          scheduler: value?.job?.scheduler ?? value?.scheduler ?? null,
          status: value?.job?.status ?? null,
          exitCode: value?.job?.exitCode ?? null,
          count: Array.isArray(value?.jobs) ? value.jobs.length : value?.job ? 1 : 0,
        }),
      },
      async execute(args, exec) {
        const action = String(args?.action || (args?.command ? 'submit' : 'list'))
        if (action === 'submit') return submit(exec, args)
        if (action === 'list') {
          return {
            action,
            jobs: jobsOf(exec.agent)
              .sort((left, right) => right.createdAt - left.createdAt)
              .slice(0, 20)
              .map(summary),
          }
        }
        const job = await refreshJob(exec, args)
        if (action === 'status') return { action, job: summary(job) }
        if (action === 'cancel') {
          assertWritable(exec)
          const target = await resolveTarget(job.targetId)
          const probe = await probeTarget(target, { signal: exec.signal })
          const transport = transportForTarget(target)
          const adapter = createJobAdapter({ kind: job.scheduler, transport, probe })
          if (job.scheduler === 'slurm') {
            const id = numericId(job.remoteId)
            if (!id) throw new Error(`作业 ${job.id} 的 Slurm 作业号不可识别：${job.remoteId}`)
            await transport.exec(`scancel ${id}`, {
              timeoutMs: 30_000,
              signal: exec.signal,
            })
          } else if (job.scheduler === 'pbs') {
            await transport.exec(`qdel ${dq(String(job.remoteId))}`, {
              timeoutMs: 30_000,
              signal: exec.signal,
            })
          } else {
            await adapter.cancel(job, { signal: exec.signal })
          }
          job.state = 'cancelled'
          job.status = 'cancelled'
          job.updatedAt = Date.now()
          return { action, job: summary(job) }
        }
        if (action === 'logs') {
          const target = await resolveTarget(job.targetId)
          const probe = await probeTarget(target, { signal: exec.signal })
          const adapter = createJobAdapter({ kind: job.scheduler, transport: transportForTarget(target), probe })
          const log = await adapter.logs(job, { lines: args?.lines, signal: exec.signal })
          return { action, job: summary(job), log }
        }
        throw new Error(`未知 action：${action}（可选 submit / status / logs / cancel / list）。`)
      },
      presentCall(args) {
        const action = String(args?.action || (args?.command ? 'submit' : 'list'))
        const titles = {
          submit: '提交远端作业',
          status: '作业状态',
          logs: '作业日志',
          cancel: '取消作业',
          list: '远端作业列表',
        }
        return {
          card: 'generic',
          kind: 'remote_jobs',
          title: titles[action] || '远端作业',
          rawInput: { target: args?.target, command: args?.command, jobId: args?.jobId },
        }
      },
      presentResult(_args, value) {
        const job = value?.job
        if (!job) return { card: 'generic', title: '远端作业', content: `${value?.jobs?.length ?? 0} 个作业` }
        return {
          card: 'generic',
          title: `${job.jobId} · ${schedulerStatusText(job.status)}`,
          content: `${job.scheduler} · ${job.name}`,
        }
      },
    }),
  )
}
