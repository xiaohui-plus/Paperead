/**
 * MCP hub contract test.
 *
 * Starts test/mock-mcp-server.mjs as a real stdio MCP server and drives
 * bundle/lib/mcp-hub.js: lazy discovery, namespaced naming, call projection,
 * server-side error mapping, config-shape tolerance and env scrubbing.
 * Run: node ./test/mcp-tools.mjs
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const agentDir = dirname(here)
const scratch = await mkdtemp(join(tmpdir(), 'paperead-mcp-'))
const configFile = join(scratch, 'mcp-servers.json')
const serverPath = join(here, 'mock-mcp-server.mjs')

process.env.PAPEREAD_MCP_SERVERS = configFile
process.env.PAPEREAD_AGENT_TOKEN = 'should-not-leak'
process.env.FAKE_SERVICE_KEY = 'should-not-leak'

const moduleUrl = pathToFileURL(resolve(agentDir, 'bundle/lib/mcp-hub.js')).href
const { apply, publicToolName, scrubbedEnv, normalizeServers, scoreTool } = await import(moduleUrl)

const defs = new Map()
const ctx = {
  tools: { register: (def) => defs.set(def.name, def) },
  get: () => undefined,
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

const exec = { agent: { session: { id: 'sess-mcp' } }, signal: new AbortController().signal }

async function call(name, args = {}) {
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

try {
  check(defs.has('mcp_search') && defs.has('mcp_call'), 'mcp_search / mcp_call 已注册', [...defs.keys()].join(','))
  check(defs.size === 2, '只注册两个工具（其余按需揭示）', String(defs.size))

  // ---- naming + env + config shapes -----------------------------------
  check(publicToolName('fs', 'read_file') === 'mcp__fs__read_file', '公共名保持 mcp__server__tool')
  const lossy = publicToolName('my server', 'read.file')
  check(/^mcp__my_server__read_file_[0-9a-f]{12}$/.test(lossy), '非法字符触发哈希后缀', lossy)
  check(publicToolName('a'.repeat(80), 'b'.repeat(40)).length <= 64, '公共名不超过 64 字符')

  const env = scrubbedEnv({ EXPLICIT: 'ok' })
  check(env.PAPEREAD_AGENT_TOKEN === undefined && env.FAKE_SERVICE_KEY === undefined, '父进程凭证不进 MCP 子进程')
  check(env.EXPLICIT === 'ok' && typeof (env.Path || env.PATH) === 'string', '显式 env 与 PATH 保留')

  const mapped = normalizeServers(
    { mcpServers: { alpha: { command: 'node', args: ['x.js'] } } },
    'inline',
  )
  check(mapped.length === 1 && mapped[0].name === 'alpha' && mapped[0].transport === 'stdio', '兼容 mcpServers 映射写法')

  let badConfig = ''
  try {
    normalizeServers({ servers: [{ command: 'node' }] }, 'inline')
  } catch (error) {
    badConfig = error.message
  }
  check(badConfig.includes('name'), '缺少 name 的配置被拒绝', badConfig)

  check(scoreTool('echo', 'fake', { name: 'echo' }) > scoreTool('echo', 'fake', { name: 'add' }), '名称命中得分更高')

  // ---- missing config --------------------------------------------------
  await rm(configFile, { force: true })
  const missing = await call('mcp_search', {})
  check(missing.missing === true && missing.example?.servers?.length > 0, '未配置时返回示例')

  // ---- real stdio server ----------------------------------------------
  await writeFile(
    configFile,
    JSON.stringify({
      servers: [
        {
          name: 'fake',
          description: 'test server',
          command: process.execPath,
          args: [serverPath],
          cwd: agentDir,
        },
      ],
    }),
  )

  const list = await call('mcp_search', {})
  check(list.servers?.[0]?.connected === true, '无查询时连接并列出 server', JSON.stringify(list.servers))
  check(list.servers?.[0]?.toolCount === 3, 'server 工具数正确', String(list.servers?.[0]?.toolCount))

  const found = await call('mcp_search', { query: 'echo text' })
  check(found.tools?.length === 1 && found.tools[0].name === 'mcp__fake__echo', '检索返回命名空间名', JSON.stringify(found.tools))
  check(found.tools[0].signature === 'text', '检索给出参数签名', found.tools[0].signature)
  check(found.tools[0].required.includes('text'), '检索标出必填参数')

  const echoed = await call('mcp_call', { tool: 'mcp__fake__echo', arguments: { text: 'hi' } })
  check(echoed.text === 'echo:hi', '按命名空间名调用', echoed.text)
  check(echoed.name === 'mcp__fake__echo' && echoed.server === 'fake', '结果回带身份')

  const summed = await call('mcp_call', { tool: 'add', server: 'fake', arguments: { a: 2, b: 3 } })
  check(summed.text === 'sum=5', '原始名 + server 也能调用', summed.text)

  await rejects(() => call('mcp_call', { tool: 'mcp__fake__explode' }), 'server 端 isError 变成本地失败')
  await rejects(() => call('mcp_call', { tool: 'mcp__fake__nope' }), '不存在的工具报错')
  await rejects(() => call('mcp_call', { tool: 'mcp__ghost__echo' }), '不存在的 server 报错')
  await rejects(() => call('mcp_call', { tool: 'echo' }), '裸名缺 server 时报错')

  const filtered = await call('mcp_search', { query: 'add', server: 'fake' })
  check(filtered.tools?.every((tool) => tool.server === 'fake'), 'server 过滤生效')
  await rejects(() => call('mcp_search', { server: 'nope' }), '未知 server 过滤报错')

  const meta = defs.get('mcp_call').output.presentationMeta({}, echoed)
  check(meta.kind === 'mcp_call' && meta.server === 'fake', 'presentationMeta 带 server/tool', JSON.stringify(meta))
} catch (error) {
  failures += 1
  console.error(`\nFATAL ${error.stack || error.message}`)
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
}

console.log(failures === 0 ? '\nMCP HUB CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
