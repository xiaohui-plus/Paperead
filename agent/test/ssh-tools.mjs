/**
 * SSH tool-family contract test.
 *
 * Drives the real tool definitions from bundle/lib/ssh.js against a fake ssh
 * executable (and a fake scp) so the session protocol, host allow-list, mode
 * gate and workspace path confinement are all exercised without a real server.
 * Run: node ./test/ssh-tools.mjs
 */
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const agentDir = dirname(here)
const scratch = await mkdtemp(join(tmpdir(), 'paperead-ssh-'))
const workDir = join(scratch, 'workspace')
const fakeSsh = join(scratch, 'fake-ssh.mjs')
const fakeScp = join(scratch, 'fake-scp.mjs')

const FAKE_SSH = `
const args = process.argv.slice(2)
const tty = args.includes('-tt')
const command = tty ? '' : (args[args.length - 1] || '')
if (!tty) {
  if (command.includes('exit 42')) { process.stdout.write('bye\\n'); process.exit(42) }
  if (command.includes('to-stderr')) process.stderr.write('err-line\\n')
  process.stdout.write('ran: ' + command + '\\n')
  process.exit(command.includes('to-stderr') ? 3 : 0)
} else {
  const prompt = 'fake$ '
  process.stdout.write('Welcome to fake-ssh\\n' + prompt)
  let line = ''
  process.stdin.on('data', (chunk) => {
    for (const char of chunk.toString('utf8')) {
      if (char === '\\u0003') { line = ''; process.stdout.write('^C\\n' + prompt); continue }
      if (char === '\\n') {
        const text = line.trim()
        line = ''
        if (text.startsWith('echo ')) process.stdout.write(text.slice(5) + '\\n' + prompt)
        else if (text === 'exit') { process.stdout.write('logout\\n'); process.exit(0) }
        else if (text) process.stdout.write('unknown: ' + text + '\\n' + prompt)
        else process.stdout.write(prompt)
        continue
      }
      if (char !== '\\r') line += char
    }
  })
  process.stdin.on('end', () => { process.stdout.write('logout\\n'); process.exit(0) })
}
`

const FAKE_SCP = `
process.stderr.write('scp ok: ' + process.argv.slice(2).join(' ') + '\\n')
process.exit(0)
`

await mkdir(workDir, { recursive: true })
await writeFile(join(workDir, 'data.csv'), 'a,b\n1,2\n')
await writeFile(fakeSsh, FAKE_SSH)
await writeFile(fakeScp, FAKE_SCP)

process.env.PAPEREAD_SSH_BIN = JSON.stringify([process.execPath, fakeSsh])
process.env.PAPEREAD_SCP_BIN = JSON.stringify([process.execPath, fakeScp])

const { apply } = await import(pathToFileURL(resolve(agentDir, 'bundle/lib/ssh.js')).href)

const defs = new Map()
let mode = 'workspace-write'
const ctx = {
  tools: { register: (def) => defs.set(def.name, def) },
  get: (key) =>
    key === 'sandboxPolicy'
      ? { resolve: () => ({ mode, workspaceRoot: workDir }) }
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

const signal = new AbortController().signal
const exec = { agent: { session: { id: 'sess-1' } }, signal }
const otherExec = { agent: { session: { id: 'sess-2' } }, signal }

async function call(name, args = {}, target = exec) {
  const def = defs.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return def.execute(args, target)
}

async function rejects(fn, label) {
  try {
    await fn()
    check(false, label, '没有抛错')
  } catch {
    check(true, label)
  }
}

try {
  const expected = ['ssh_exec', 'ssh_open', 'ssh_send', 'ssh_read', 'ssh_close', 'ssh_list', 'ssh_transfer']
  check(expected.every((name) => defs.has(name)), '七个 ssh 工具已注册', [...defs.keys()].join(','))

  const ok = await call('ssh_exec', { host: 'fakehost', command: 'hello' })
  check(ok.exitCode === 0 && ok.output.includes('ran: hello'), 'ssh_exec 正常执行')

  const cwd = await call('ssh_exec', { host: 'fakehost', command: 'pwd', cwd: '/srv/x' })
  check(cwd.output.includes("cd '/srv/x' && pwd"), 'ssh_exec cwd 拼接')

  const failed = await call('ssh_exec', { host: 'fakehost', command: 'exit 42' })
  check(failed.exitCode === 42, 'ssh_exec 透传退出码')

  const err = await call('ssh_exec', { host: 'fakehost', command: 'to-stderr' })
  check(err.exitCode === 3 && err.stderr.includes('err-line'), 'ssh_exec 分离 stderr')

  await rejects(() => call('ssh_exec', { host: 'bad host', command: 'x' }), '拒绝非法主机名')
  await rejects(() => call('ssh_exec', { host: '-oProxyCommand=x', command: 'x' }), '拒绝 - 开头主机')

  process.env.PAPEREAD_SSH_ALLOW_HOSTS = '*.example.com'
  await rejects(() => call('ssh_exec', { host: 'fakehost', command: 'x' }), '主机白名单拦截')
  delete process.env.PAPEREAD_SSH_ALLOW_HOSTS

  mode = 'read-only'
  await rejects(() => call('ssh_exec', { host: 'fakehost', command: 'x' }), '只读模式禁止 ssh_exec')
  await rejects(() => call('ssh_open', { host: 'fakehost' }), '只读模式禁止 ssh_open')
  const roList = await call('ssh_list')
  check(Array.isArray(roList.sessions) && roList.sessions.length === 0, '只读模式仍可 ssh_list')
  mode = 'workspace-write'

  const opened = await call('ssh_open', { host: 'fakehost' })
  check(/^ssh\d+$/.test(opened.sessionId), 'ssh_open 返回会话 id', opened.sessionId)
  check(opened.initialOutput.includes('Welcome to fake-ssh'), 'ssh_open 返回 MOTD')

  const sent = await call('ssh_send', { sessionId: opened.sessionId, input: 'echo hi' })
  check(sent.output.includes('hi'), 'ssh_send 返回远端输出')

  const interrupted = await call('ssh_send', { sessionId: opened.sessionId, signal: 'interrupt' })
  check(interrupted.output.includes('^C'), 'ssh_send 发送 Ctrl-C')

  const listed = await call('ssh_list')
  check(listed.sessions.length === 1 && listed.sessions[0].closed === false, 'ssh_list 显示运行中会话')

  await rejects(() => call('ssh_read', { sessionId: opened.sessionId }, otherExec), '会话按 agent 隔离')

  await call('ssh_close', { sessionId: opened.sessionId })
  const empty = await call('ssh_list')
  check(empty.sessions.length === 0, '关闭后会话列表为空')

  await rejects(
    () =>
      call('ssh_transfer', {
        direction: 'upload',
        host: 'fakehost',
        localPath: '../../escape.txt',
        remotePath: '/tmp/x',
      }),
    '传输拒绝工作区外路径',
  )

  const uploaded = await call('ssh_transfer', {
    direction: 'upload',
    host: 'fakehost',
    localPath: 'data.csv',
    remotePath: '/tmp/x.csv',
  })
  check(uploaded.direction === 'upload' && uploaded.output.includes('scp ok'), 'ssh_transfer 上传')

  const downloaded = await call('ssh_transfer', {
    direction: 'download',
    host: 'fakehost',
    localPath: 'down.csv',
    remotePath: '/tmp/x.csv',
  })
  check(downloaded.direction === 'download', 'ssh_transfer 下载')
} finally {
  await call('ssh_close', { sessionId: 'all' }).catch(() => {})
  await rm(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nSSH TOOL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)