/**
 * Remote scheduler adapter contract test.
 *
 * Four fake hosts behind one fake ssh executable: a Slurm login node, a plain
 * POSIX box (nohup), a PBS cluster and a Windows host. Exercises scheduler
 * selection, script generation, submit/status/logs/cancel and the read-only
 * gate without touching a real cluster.
 * Run: node ./test/jobs-tools.mjs
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const agentDir = dirname(here)
const scratch = await mkdtemp(join(tmpdir(), 'paperead-jobs-'))
const fakeSsh = join(scratch, 'fake-ssh.mjs')
const configFile = join(scratch, 'remote-targets.json')
const scriptCapture = join(scratch, 'script.txt')
const callLog = join(scratch, 'calls.log')

const FAKE_SSH = `
import { appendFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const command = args[args.length - 1] || ''
const host = args[args.length - 2] || ''
appendFileSync(process.env.FAKE_CALLS, host + ' :: ' + command + '\\n')

const chunks = []
process.stdin.on('data', (chunk) => chunks.push(chunk))
process.stdin.on('end', () => {
  const input = Buffer.concat(chunks).toString('utf8')
  const reply = (text, code = 0) => { process.stdout.write(text + '\\n'); process.exit(code) }

  if (command.includes('__PR_SHELL__')) {
    const slurm = host === 'slurmhost' ? 'yes' : 'no'
    const pbs = host === 'pbshost' ? 'yes' : 'no'
    reply([
      '__PR_SHELL__Linux',
      '__PR_RSYNC__yes',
      '__PR_SBATCH__' + slurm,
      '__PR_QSUB__' + pbs,
      '__PR_TMUX__yes',
      '__PR_NOHUP__yes',
      '__PR_HOME__/home/deng',
      '__PR_PWD__/data/projects',
      '/dev/sda1 100000 40000 60000000 40% /data',
    ].join('\\n'))
  }
  if (command.includes('uname -s')) {
    if (host === 'winhost') reply('unknown')
    reply('Linux')
  }
  if (command.includes('PSVersionTable')) reply('5.1.20348')
  if (command.includes('Get-PSDrive')) reply('C|1000|500')
  if (command.includes('cat > ') || command.includes('Set-Content -LiteralPath')) {
    writeFileSync(process.env.FAKE_SCRIPT, input)
    reply('')
  }
  if (command.includes('sbatch --parsable')) reply('12345')
  if (command.includes('squeue')) reply(process.env.FAKE_SLURM_LIVE || '')
  if (command.includes('sacct')) reply(process.env.FAKE_SLURM_DONE || '')
  if (command.includes('scancel')) reply('')
  if (command.includes('qsub')) reply('999.server')
  if (command.includes('qstat')) reply(process.env.FAKE_PBS_STATE || '')
  if (command.includes('qdel')) reply('')
  if (command.includes('nohup bash')) reply('4242')
  if (command.includes('kill -0')) reply(process.env.FAKE_NOHUP_STATE || 'RUNNING')
  if (command.includes('tail -n')) reply('epoch 1 loss 0.5')
  if (command.includes('Test-Path -LiteralPath') && command.includes('Get-Process')) {
    reply(process.env.FAKE_WIN_STATE || 'RUNNING')
  }
  if (command.includes('Stop-Process')) reply('')
  if (command.includes('Start-Process')) reply('7777')
  if (command.includes('mkdir') || command.includes('if not exist')) reply('')
  reply('ok')
})
process.stdin.resume()
`

await writeFile(fakeSsh, FAKE_SSH)
await writeFile(callLog, '')
await writeFile(
  configFile,
  JSON.stringify({
    targets: [
      { id: 'slurm-host', transport: { type: 'ssh', host: 'slurmhost' }, workdir: '/data/projects' },
      { id: 'nohup-host', transport: { type: 'ssh', host: 'nohuphost' }, workdir: '/data/projects' },
      { id: 'pbs-host', transport: { type: 'ssh', host: 'pbshost' }, workdir: '/data/projects' },
      { id: 'win-host', transport: { type: 'ssh', host: 'winhost' } },
    ],
  }),
)

process.env.PAPEREAD_DATA = scratch
process.env.PAPEREAD_REMOTE_TARGETS = configFile
process.env.PAPEREAD_SSH_BIN = JSON.stringify([process.execPath, fakeSsh])
process.env.FAKE_CALLS = callLog
process.env.FAKE_SCRIPT = scriptCapture
delete process.env.PAPEREAD_SSH_ALLOW_HOSTS

const { apply, chooseScheduler } = await import(
  pathToFileURL(resolve(agentDir, 'bundle/lib/scheduler.js')).href
)

const defs = new Map()
let mode = 'workspace-write'
const ctx = {
  tools: { register: (def) => defs.set(def.name, def) },
  get: (key) =>
    key === 'sandboxPolicy' ? { resolve: () => ({ mode, workspaceRoot: scratch }) } : undefined,
  on: () => {},
}
apply(ctx)

let failures = 0
function check(ok, label, detail = '') {
  if (ok) {
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

const exec = { agent: { session: { id: 'sess-jobs' } }, signal: new AbortController().signal }

async function call(args) {
  return defs.get('remote_jobs').execute(args, exec)
}

async function rejects(fn, label) {
  try {
    await fn()
    check(false, label, '没有抛错')
  } catch {
    check(true, label)
  }
}

async function calls() {
  return readFile(callLog, 'utf8')
}

try {
  check(defs.has('remote_jobs'), 'remote_jobs 已注册')

  check(
    chooseScheduler({ scheduler: 'auto' }, { scheduler: 'pbs', capabilities: { nohup: true } }).kind === 'pbs',
    '探测到 pbs 时优先于 nohup',
  )
  check(
    chooseScheduler({ scheduler: 'slurm' }, { scheduler: 'nohup' }).kind === 'slurm',
    '描述里显式 scheduler 覆盖探测',
  )
  check(
    chooseScheduler({ scheduler: 'auto' }, { scheduler: 'none', capabilities: { pbs: true, nohup: true } }).kind ===
      'nohup',
    '无探测结论时按 slurm→nohup→windows→pbs 顺序',
  )

  // ---- slurm -----------------------------------------------------------
  process.env.FAKE_SLURM_LIVE = 'RUNNING'
  const submitted = await call({ action: 'submit', target: 'slurm-host', command: 'python train.py', name: 'train', cpus: 4 })
  check(submitted.job.scheduler === 'slurm', 'slurm 目标选中 sbatch', submitted.job.scheduler)
  check(submitted.job.remoteId === '12345', 'sbatch 返回作业号', submitted.job.remoteId)
  check(submitted.job.logPath.endsWith('train.log'), '日志按作业名命名', submitted.job.logPath)

  const script = await readFile(scriptCapture, 'utf8')
  check(script.includes('#SBATCH --job-name=train'), '脚本含 SBATCH 作业名')
  check(script.includes('#SBATCH --cpus-per-task=4'), '脚本含 CPU 申请')
  check(script.includes('cd "/data/projects"'), '脚本切到目标 workdir')
  check(script.includes('python train.py'), '脚本包含用户命令')

  const live = await call({ action: 'status', jobId: submitted.job.jobId })
  check(live.job.status === 'running', 'squeue 报告 running', live.job.status)

  delete process.env.FAKE_SLURM_LIVE
  process.env.FAKE_SLURM_DONE = 'COMPLETED|0:0'
  const done = await call({ action: 'status', jobId: submitted.job.jobId })
  check(done.job.status === 'done' && done.job.exitCode === 0, 'sacct 报告完成与退出码', JSON.stringify(done.job))

  const logs = await call({ action: 'logs', jobId: submitted.job.jobId, lines: 20 })
  check(logs.log.includes('loss 0.5'), 'logs 返回尾部日志', logs.log)

  const cancelled = await call({ action: 'cancel', jobId: submitted.job.jobId })
  check(cancelled.job.status === 'cancelled', 'cancel 标记取消', cancelled.job.status)
  check((await calls()).includes('scancel 12345'), 'cancel 调用 scancel')

  // ---- nohup -----------------------------------------------------------
  process.env.FAKE_NOHUP_STATE = 'RUNNING'
  const nohupJob = await call({ action: 'submit', target: 'nohup-host', command: 'bash run.sh', name: 'plain' })
  check(nohupJob.job.scheduler === 'nohup', '无调度器的主机走 nohup', nohupJob.job.scheduler)
  check(nohupJob.job.remoteId === '4242', 'nohup 记录 pid', nohupJob.job.remoteId)
  const nohupLive = await call({ action: 'status', jobId: nohupJob.job.jobId })
  check(nohupLive.job.status === 'running', 'kill -0 报告运行中', nohupLive.job.status)

  process.env.FAKE_NOHUP_STATE = 'EXIT 0'
  const nohupDone = await call({ action: 'status', jobId: nohupJob.job.jobId })
  check(nohupDone.job.status === 'done' && nohupDone.job.exitCode === 0, 'exit 标记报告完成', JSON.stringify(nohupDone.job))

  await call({ action: 'cancel', jobId: nohupJob.job.jobId })
  check((await calls()).includes('kill 4242'), 'cancel 对 nohup 发 kill')

  // ---- pbs -------------------------------------------------------------
  process.env.FAKE_PBS_STATE = 'job_state = R\nExit_status = 0'
  const pbsJob = await call({ action: 'submit', target: 'pbs-host', command: 'Rscript run.R', name: 'pbsrun', queue: 'batch' })
  check(pbsJob.job.scheduler === 'pbs', 'qsub 主机选中 pbs', pbsJob.job.scheduler)
  check(pbsJob.job.remoteId === '999.server', 'qsub 返回作业号', pbsJob.job.remoteId)
  const pbsScript = await readFile(scriptCapture, 'utf8')
  check(pbsScript.includes('#PBS -N pbsrun') && pbsScript.includes('#PBS -q batch'), 'PBS 脚本含队列指令')
  const pbsLive = await call({ action: 'status', jobId: pbsJob.job.jobId })
  check(pbsLive.job.status === 'running', 'qstat 报告运行中', pbsLive.job.status)
  await call({ action: 'cancel', jobId: pbsJob.job.jobId })
  check((await calls()).includes('qdel'), 'cancel 调用 qdel')

  // ---- windows ---------------------------------------------------------
  process.env.FAKE_WIN_STATE = 'RUNNING'
  const winJob = await call({ action: 'submit', target: 'win-host', command: 'python -c "print(1)"', name: 'winjob' })
  check(winJob.job.scheduler === 'windows', 'Windows 主机走 Start-Process', winJob.job.scheduler)
  check(winJob.job.remoteId === '7777', 'Start-Process 返回 pid', winJob.job.remoteId)
  check((await readFile(scriptCapture, 'utf8')).includes('Set-Content'), 'Windows 脚本写退出标记')
  const winLive = await call({ action: 'status', jobId: winJob.job.jobId })
  check(winLive.job.status === 'running', 'Get-Process 报告运行中', winLive.job.status)
  await call({ action: 'cancel', jobId: winJob.job.jobId })
  check((await calls()).includes('Stop-Process'), 'cancel 调用 Stop-Process')

  // ---- table and gates -------------------------------------------------
  const list = await call({ action: 'list' })
  check(list.jobs.length === 4, '作业表记录四次提交', String(list.jobs.length))

  mode = 'read-only'
  await rejects(() => call({ action: 'submit', target: 'slurm-host', command: 'x', name: 'ro' }), '只读模式禁止提交作业')
  const roStatus = await call({ action: 'status', jobId: submitted.job.jobId })
  check(roStatus.job.jobId === submitted.job.jobId, '只读模式仍可查询状态')
  mode = 'workspace-write'

  await rejects(() => call({ action: 'submit', target: 'nope', command: 'x' }), '未知目标被拒绝')
  await rejects(() => call({ action: 'status', jobId: 'job404' }), '未知作业被拒绝')

  const other = { agent: { session: { id: 'sess-other' } }, signal: exec.signal }
  const isolated = await defs.get('remote_jobs').execute({ action: 'list' }, other)
  check(isolated.jobs.length === 0, '作业表按 agent 隔离')
} catch (error) {
  failures += 1
  console.error(`\nFATAL ${error.stack || error.message}`)
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
}

console.log(failures === 0 ? '\nJOB CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
