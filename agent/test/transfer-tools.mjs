/**
 * Transfer engine / verification / task-table contract test.
 *
 * Drives bundle/lib/ssh.js against fake ssh, scp and rsync executables so the
 * engine ladder (scp → rsync → base64), the dual-side SHA-256 check and the
 * background task table are exercised without a real server.
 * Run: node ./test/transfer-tools.mjs
 */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const agentDir = dirname(here)
const scratch = await mkdtemp(join(tmpdir(), 'paperead-xfer-'))
const workDir = join(scratch, 'workspace')
const fakeSsh = join(scratch, 'fake-ssh.mjs')
const fakeScp = join(scratch, 'fake-scp.mjs')
const fakeRsync = join(scratch, 'fake-rsync.mjs')
const captureFile = join(scratch, 'captured.txt')

const FAKE_SSH = `
import { appendFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const command = args[args.length - 1] || ''
const chunks = []
process.stdin.on('data', (chunk) => chunks.push(chunk))
process.stdin.on('end', () => {
  const input = Buffer.concat(chunks).toString('utf8')
  appendFileSync(process.env.FAKE_LOG, 'ssh: ' + command + '\\n')
  if (command.includes('sha256sum')) {
    process.stdout.write((process.env.FAKE_SHA || '') + '  /remote/file\\n')
    process.exit(0)
  }
  if (command.includes('base64 -d >')) {
    writeFileSync(process.env.FAKE_CAPTURE, Buffer.from(input, 'base64'))
    process.exit(0)
  }
  if (command.includes('base64 <')) {
    process.stdout.write(Buffer.from('remote-content').toString('base64') + '\\n')
    process.exit(0)
  }
  if (command.includes('find ')) {
    process.stdout.write('2\\n')
    process.exit(0)
  }
  process.stdout.write('ok\\n')
  process.exit(0)
})
process.stdin.resume()
`

const FAKE_SCP = `
import { appendFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_LOG, 'scp: ' + args.join(' ') + '\\n')
if (process.env.FAKE_SCP_MODE === 'fail') {
  process.stderr.write('scp: command not found\\n')
  process.exit(127)
}
if (process.env.FAKE_SCP_MODE === 'slow') {
  setTimeout(() => process.exit(0), 4000)
} else {
  const last = args[args.length - 1]
  if (!last.startsWith('fakehost:')) writeFileSync(last, 'remote-content')
  process.stderr.write('scp ok\\n')
  process.exit(0)
}
`

const FAKE_RSYNC = `
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_LOG, 'rsync: ' + args.join(' ') + '\\n')
if (process.env.FAKE_RSYNC_MODE === 'fail') {
  process.stderr.write('rsync: command not found\\n')
  process.exit(127)
}
process.stdout.write('sent 42 bytes\\n')
process.exit(0)
`

const FAKE_LOG = join(scratch, 'calls.log')

await mkdir(workDir, { recursive: true })
await mkdir(join(workDir, 'dataset'), { recursive: true })
await writeFile(join(workDir, 'data.csv'), 'a,b\n1,2\n')
await writeFile(join(workDir, 'dataset', 'one.txt'), 'one')
await writeFile(join(workDir, 'dataset', 'two.txt'), 'two')
await writeFile(FAKE_LOG, '')
await writeFile(fakeSsh, FAKE_SSH)
await writeFile(fakeScp, FAKE_SCP)
await writeFile(fakeRsync, FAKE_RSYNC)

const localSha = createHash('sha256').update(await readFile(join(workDir, 'data.csv'))).digest('hex')
process.env.FAKE_LOG = FAKE_LOG
process.env.FAKE_CAPTURE = captureFile
process.env.FAKE_SHA = localSha
process.env.PAPEREAD_SSH_BIN = JSON.stringify([process.execPath, fakeSsh])
process.env.PAPEREAD_SCP_BIN = JSON.stringify([process.execPath, fakeScp])
process.env.PAPEREAD_RSYNC_BIN = JSON.stringify([process.execPath, fakeRsync])
delete process.env.PAPEREAD_SSH_ALLOW_HOSTS

const { apply } = await import(pathToFileURL(resolve(agentDir, 'bundle/lib/ssh.js')).href)

const defs = new Map()
const ctx = {
  tools: { register: (def) => defs.set(def.name, def) },
  get: (key) =>
    key === 'sandboxPolicy' ? { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workDir }) } : undefined,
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

const signal = new AbortController().signal
const agent = { session: { id: 'sess-xfer' } }
const exec = { agent, signal }

async function call(name, args = {}) {
  const def = defs.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return def.execute(args, exec)
}

async function callArgs(name, args = {}) {
  const def = defs.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return def.execute(args, exec)
}

async function rejects(fn, label) {
  try {
    await fn()
    check(false, label, '没有抛错')
  } catch {
    check(true, label)
  }
}

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms))

try {
  check(defs.has('remote_transfers'), 'remote_transfers 已注册', [...defs.keys()].join(','))

  // ---- engine ladder ---------------------------------------------------
  const autoFile = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'data.csv',
    remotePath: '/remote/data.csv',
  })
  check(autoFile.engine === 'scp', 'auto 单文件走 scp', autoFile.engine)
  check(autoFile.verify?.mode === 'sha256' && autoFile.verify.ok === true, '上传后 sha256 双端一致', JSON.stringify(autoFile.verify))

  const mismatch = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'data.csv',
    remotePath: '/remote/data.csv',
    verify: true,
  })
  check(mismatch.verify.ok === true, 'verify=true 且一致时通过')

  process.env.FAKE_SHA = 'f'.repeat(64)
  await rejects(
    () =>
      call('ssh_transfer', {
        direction: 'upload',
        host: 'fakehost',
        localPath: 'data.csv',
        remotePath: '/remote/data.csv',
        verify: true,
      }),
    'verify=true 遇到不一致直接失败',
  )
  const softMismatch = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'data.csv',
    remotePath: '/remote/data.csv',
  })
  check(softMismatch.verify?.ok === false, '默认模式记录不一致但不中断', JSON.stringify(softMismatch.verify))
  process.env.FAKE_SHA = localSha

  const forcedRsync = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'data.csv',
    remotePath: '/remote/data.csv',
    engine: 'rsync',
  })
  check(forcedRsync.engine === 'rsync', 'engine=rsync 强制走 rsync', forcedRsync.engine)

  const recursiveAuto = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'dataset',
    remotePath: '/remote/dataset',
    recursive: true,
  })
  check(recursiveAuto.engine === 'rsync', 'auto 目录优先 rsync', recursiveAuto.engine)
  check(recursiveAuto.verify?.mode === 'manifest' && recursiveAuto.verify.ok === true, '目录按文件数校验', JSON.stringify(recursiveAuto.verify))

  // ---- fallbacks -------------------------------------------------------
  process.env.FAKE_RSYNC_MODE = 'fail'
  const rsyncDown = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'dataset',
    remotePath: '/remote/dataset',
    recursive: true,
  })
  check(rsyncDown.engine === 'scp', 'rsync 不可用时回退 scp', rsyncDown.engine)
  delete process.env.FAKE_RSYNC_MODE

  const download = await call('ssh_transfer', {
    direction: 'download',
    host: 'fakehost',
    localPath: 'from-remote.bin',
    remotePath: '/remote/from-remote.bin',
  })
  check(download.engine === 'scp', '下载默认 scp', download.engine)
  check((await readFile(join(workDir, 'from-remote.bin'), 'utf8')) === 'remote-content', '下载落盘')

  process.env.FAKE_SCP_MODE = 'fail'
  delete process.env.PAPEREAD_RSYNC_BIN
  const base64Upload = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'data.csv',
    remotePath: '/remote/data.csv',
  })
  check(base64Upload.engine === 'base64', 'scp/rsync 都不可用时退到 base64', base64Upload.engine)
  const captured = await readFile(captureFile, 'utf8')
  check(captured === 'a,b\n1,2\n', 'base64 上传内容完整', JSON.stringify(captured.slice(0, 40)))

  await rejects(
    () =>
      call('ssh_transfer', {
        direction: 'upload',
        host: 'fakehost',
        localPath: 'dataset',
        remotePath: '/remote/dataset',
        recursive: true,
      }),
    'base64 拒绝目录',
  )

  process.env.PAPEREAD_SCP_BIN = JSON.stringify([process.execPath, fakeScp])
  process.env.PAPEREAD_RSYNC_BIN = JSON.stringify([process.execPath, fakeRsync])
  delete process.env.FAKE_SCP_MODE

  // ---- task table ------------------------------------------------------
  const listed = await call('remote_transfers', { action: 'list' })
  check(Array.isArray(listed.tasks) && listed.tasks.length >= 5, '任务表记录所有传输', String(listed.tasks?.length))
  check(listed.tasks.every((task) => task.taskId && task.status), '任务条目带 id 与状态')

  const wrote = await writeFile(join(workDir, 'big.bin'), 'x'.repeat(1024))
  void wrote
  process.env.FAKE_SCP_MODE = 'slow'
  const background = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'big.bin',
    remotePath: '/remote/big.bin',
    background: true,
  })
  check(background.background === true && /^xfer\d+$/.test(background.taskId), '后台传输立即返回 taskId', JSON.stringify(background.taskId))

  const running = await call('remote_transfers', { action: 'get', taskId: background.taskId })
  check(running.task.status === 'running', '后台任务状态为 running', running.task.status)

  const cancelled = await call('remote_transfers', { action: 'cancel', taskId: background.taskId })
  check(cancelled.task.status === 'cancelled', '取消后台任务', cancelled.task.status)

  await sleep(200)
  delete process.env.FAKE_SCP_MODE

  const finished = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'big.bin',
    remotePath: '/remote/big.bin',
    background: true,
  })
  for (let index = 0; index < 40; index += 1) {
    const state = await call('remote_transfers', { action: 'get', taskId: finished.taskId })
    if (state.task.status !== 'running') {
      check(state.task.status === 'done', '后台任务完成后状态为 done', state.task.status)
      break
    }
    await sleep(100)
  }

  await rejects(() => call('remote_transfers', { action: 'get', taskId: 'xfer999' }), '未知 taskId 报错')

  const meta = defs.get('ssh_transfer').output.presentationMeta({}, autoFile)
  check(meta.engine === 'scp' && meta.verifyOk === true, 'presentationMeta 带引擎与校验结果', JSON.stringify(meta))

  const context = { agent: { session: { id: 'sess-other' } }, signal }
  const isolated = await defs
    .get('remote_transfers')
    .execute({ action: 'list' }, context)
  check(isolated.tasks.length === 0, '任务表按 agent 隔离', String(isolated.tasks.length))
} catch (error) {
  failures += 1
  console.error(`\nFATAL ${error.stack || error.message}`)
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
}

console.log(failures === 0 ? '\nTRANSFER CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
