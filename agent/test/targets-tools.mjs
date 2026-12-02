/**
 * Remote target registry contract test.
 *
 * Exercises bundle/lib/targets.js against a fake ssh executable: config
 * loading, descriptor validation (impossible transport/shell/scheduler
 * pairings), capability probing and the probe cache. No real server is used.
 * Run: node ./test/targets-tools.mjs
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const agentDir = dirname(here)
const scratch = await mkdtemp(join(tmpdir(), 'paperead-targets-'))
const fakeSsh = join(scratch, 'fake-ssh.mjs')
const configFile = join(scratch, 'remote-targets.json')

const FAKE_SSH = `
const args = process.argv.slice(2)
const command = args[args.length - 1] || ''

if (command.includes('__PR_SHELL__')) {
  process.stdout.write([
    '__PR_SHELL__Linux',
    '__PR_RSYNC__yes',
    '__PR_SBATCH__yes',
    '__PR_QSUB__no',
    '__PR_TMUX__yes',
    '__PR_NOHUP__yes',
    '__PR_HOME__/home/deng',
    '__PR_PWD__/data/projects',
    '/dev/sda1 100000 40000 60000000 40% /data'
  ].join('\\n') + '\\n')
  process.exit(0)
}
if (command.includes('uname -s')) {
  process.stdout.write('Linux\\n')
  process.exit(0)
}
process.stdout.write('ok: ' + command + '\\n')
process.exit(0)
`

await writeFile(fakeSsh, FAKE_SSH)

process.env.PAPEREAD_DATA = scratch
process.env.PAPEREAD_REMOTE_TARGETS = configFile
process.env.PAPEREAD_SSH_BIN = JSON.stringify([process.execPath, fakeSsh])
delete process.env.PAPEREAD_SSH_ALLOW_HOSTS

const moduleUrl = pathToFileURL(resolve(agentDir, 'bundle/lib/targets.js')).href
const { apply, loadTargets, clearProbeCache, targetsFile } = await import(moduleUrl)

const defs = new Map()
const ctx = {
  tools: { register: (def) => defs.set(def.name, def) },
  get: (key) =>
    key === 'sandboxPolicy'
      ? { resolve: () => ({ mode: 'read-only', workspaceRoot: scratch }) }
      : undefined,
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

async function call(name, args = {}) {
  const def = defs.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return def.execute(args, { agent: { session: { id: 'sess-1' } }, signal: new AbortController().signal })
}

async function rejects(fn, label, matcher) {
  try {
    await fn()
    check(false, label, '没有抛错')
  } catch (error) {
    const matched = matcher ? matcher.test(error.message) : true
    check(matched, label, error.message)
  }
}

const GOOD = {
  targets: [
    {
      id: 'lab-gpu',
      description: '实验室 Slurm 集群',
      transport: { type: 'ssh', host: 'gpu01', user: 'deng' },
      shell: 'auto',
      scheduler: 'auto',
      workdir: '/data/projects',
      dataRoots: ['D:/rawdata'],
    },
  ],
}

try {
  check(defs.has('remote_targets'), 'remote_targets 已注册', [...defs.keys()].join(','))

  const empty = await call('remote_targets')
  check(empty.missing === true && empty.targets.length === 0, '缺配置文件时报未配置')
  check(empty.example?.targets?.length === 1, '未配置时给出示例')
  check(targetsFile() === configFile, '配置路径可由 PAPEREAD_REMOTE_TARGETS 覆盖', targetsFile())

  await writeFile(configFile, JSON.stringify(GOOD))
  const listed = await call('remote_targets')
  check(listed.missing === false && listed.targets.length === 1, '读取一个目标')
  check(listed.targets[0].id === 'lab-gpu' && listed.targets[0].probed === false, 'list 不触发探测')

  const probed = await call('remote_targets', { action: 'probe', target: 'lab-gpu' })
  const probe = probed.targets[0].probe
  check(probe.ok === true, 'probe 成功', JSON.stringify(probe))
  check(probe.shell === 'bash' && probe.os === 'Linux', 'probe 识别 POSIX shell')
  check(probe.scheduler === 'slurm', 'probe 识别 Slurm', probe.scheduler)
  check(probe.capabilities.rsync === true && probe.capabilities.pbs === false, 'probe 能力矩阵')
  check(probe.disk?.freeBytes === 60000000 * 1024, 'probe 解析剩余磁盘', String(probe.disk?.freeBytes))

  const cached = await call('remote_targets')
  check(cached.targets[0].probed === true, '探测结果被缓存')

  clearProbeCache()
  const afterClear = await call('remote_targets')
  check(afterClear.targets[0].probed === false, 'clearProbeCache 生效')

  // Read-only mode must not block inspection: probing only reads.
  const reloaded = await call('remote_targets', { action: 'reload', target: 'lab-gpu' })
  check(reloaded.targets[0].probe.ok === true, '只读模式下仍可探测')

  await rejects(
    () => call('remote_targets', { action: 'probe', target: 'nope' }),
    '未知目标被拒绝',
    /没有找到目标/,
  )

  await writeFile(
    configFile,
    JSON.stringify({
      targets: [{ id: 'bucket', transport: { type: 's3', bucket: 'b' }, shell: 'auto', scheduler: 'slurm' }],
    }),
  )
  await rejects(() => loadTargets(), '对象存储 + scheduler 组合被拒绝', /不兼容/)

  await writeFile(
    configFile,
    JSON.stringify({ targets: [{ id: 'win', transport: { type: 'ssh', host: 'h' }, shell: 'zsh' }] }),
  )
  await rejects(() => loadTargets(), '未知 shell 被拒绝', /不兼容/)

  await writeFile(
    configFile,
    JSON.stringify({
      targets: [
        { id: 'dup', transport: { type: 'ssh', host: 'a' } },
        { id: 'dup', transport: { type: 'ssh', host: 'b' } },
      ],
    }),
  )
  await rejects(() => loadTargets(), '重复 id 被拒绝', /重复/)

  await writeFile(configFile, '{ not json')
  await rejects(() => loadTargets(), '非法 JSON 被拒绝', /不是合法 JSON/)

  await writeFile(configFile, JSON.stringify({ targets: [{ transport: { type: 'ssh', host: 'a' } }] }))
  await rejects(() => loadTargets(), '缺少 id 被拒绝', /缺少 id/)
} finally {
  await rm(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nREMOTE TARGET CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
