/**
 * P1: full-composition regression against a stub LLM.
 *
 * Covers the parts of the production shape that A0 never exercised:
 *   - the real dsh-base tool inventory (research tools + files/search/terminal/jobs/subagents)
 *   - reasoning / tool draft / tool start / tool end / text / turn end ordering
 *   - todo/write -> plan.update
 *   - tool/result.meta survives the projection (echo presentationMeta)
 *   - session title through the LLM provider (not the fallback)
 *   - process restart -> resume -> turn counter continues
 *
 * Compaction is loaded but not triggered: reaching 80% of a real context window
 * would require a fake token budget the adapter does not expose. That row stays
 * covered by the upgrade checklist in docs/dsh-integration-notes.md.
 *
 * Run: node test/full-regression.mjs
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const agentDir = dirname(dirname(fileURLToPath(import.meta.url)))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const failures = []
function check(ok, label, detail) {
  const line = ok ? `  PASS  ${label}` : `  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`
  console.log(line)
  if (!ok) failures.push(label)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function startChild(label, script, env) {
  const child = spawn(process.execPath, [script], {
    cwd: agentDir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = []
  const relay = (stream, name) => {
    stream.setEncoding('utf8')
    stream.on('data', (text) => {
      log.push(text)
      for (const line of text.split('\n')) {
        if (line.trim()) console.log(`[${label}:${name}] ${line}`)
      }
    })
  }
  relay(child.stdout, 'out')
  relay(child.stderr, 'err')
  child.on('exit', (code) => log.push(`[exit ${code}]`))
  return { child, log }
}

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${url} -> ${res.status} ${String(text).slice(0, 400)}`)
  return body
}

async function waitFor(label, predicate, timeoutMs = 90_000, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  throw new Error(`${label} timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ''}`)
}

/**
 * Open the SSE feed, then run `onOpen` so the message POST lands after the
 * subscription exists. Resolves after turn.end plus a grace window, which is
 * where the title LLM call shows up.
 */
async function collectTurn(base, sessionId, token, text, { graceMs = 6_000, timeoutMs = 120_000 } = {}) {
  const controller = new AbortController()
  const res = await fetch(`${base}/v1/sessions/${encodeURIComponent(sessionId)}/events?after=0`, {
    signal: controller.signal,
    headers: { accept: 'text/event-stream', 'x-agent-token': token },
  })
  if (!res.ok) throw new Error(`SSE ${res.status}`)

  const events = []
  let settle
  const finished = new Promise((resolve) => {
    settle = resolve
  })
  let graceTimer
  const finish = () => {
    clearTimeout(graceTimer)
    clearTimeout(hardTimer)
    controller.abort()
    settle(events)
  }
  const hardTimer = setTimeout(finish, timeoutMs)

  ;(async () => {
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true })
        let boundary = buffer.indexOf('\n\n')
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue
            let event
            try {
              event = JSON.parse(line.slice(6))
            } catch {
              continue
            }
            events.push(event)
            if (event.type === 'turn.end') clearTimeout(graceTimer)
            if (event.type === 'turn.end') graceTimer = setTimeout(finish, graceMs)
          }
          boundary = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // Abort after settle is expected.
    }
    finish()
  })()

  await fetchJson(`${base}/v1/sessions/${encodeURIComponent(sessionId)}/messages`, {
    method: 'POST',
    headers: { 'x-agent-token': token },
    body: JSON.stringify({ text }),
  })
  return finished
}

function firstIndex(events, type) {
  return events.findIndex((event) => event.type === type)
}

const root = await mkdtemp(join(tmpdir(), 'paperead-regress-'))
const recordPath = join(root, 'requests.json')
const dataHome = join(root, 'dsh-home')
const token = 'regress-token'
const sessionId = 's_' + randomUUID().replaceAll('-', '').slice(0, 12)

let mock
let agent
let base
let zoteroBridge
const zoteroRequests = []
const env = {}

try {
  const mockPort = await freePort()
  mock = startChild('mock', join(agentDir, 'test', 'mock-llm.mjs'), {
    MOCK_LLM_PORT: String(mockPort),
    MOCK_LLM_RECORD: recordPath,
  })
  await waitFor('mock-llm', async () => {
    const res = await fetch(`http://127.0.0.1:${mockPort}/__record`)
    return res.ok
  }, 15_000)

  const bridgePort = await freePort()
  const nativeCatalog = new Map([[sessionId, 'synthetic-project']])
  const nativeEvents = new Map()
  zoteroBridge = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname.startsWith('/internal/research/native/') && req.headers['x-internal-token'] === 'fake-internal') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      if (url.pathname === '/internal/research/native/session') {
        if (body.cwd.toLowerCase() !== agentDir.toLowerCase() ||
            (!nativeCatalog.has(body.sessionId) && body.source !== 'startup'))
          return res.writeHead(409).end()
        nativeCatalog.set(body.sessionId, 'synthetic-project')
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ sessionId: body.sessionId, projectId: 'synthetic-project' }))
      }
      const id = url.pathname.split('/')[4]
      if (!nativeCatalog.has(id)) return res.writeHead(404).end()
      const events = nativeEvents.get(id) || []
      events.push(...body.events)
      nativeEvents.set(id, events)
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ accepted: body.events.length }))
    }
    if (url.pathname === '/internal/research/zotero/search' && req.headers['x-internal-token'] === 'fake-internal') {
      zoteroRequests.push(Object.fromEntries(url.searchParams))
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        results: [{ itemId: 'zotero:user:123:ITEM0001', title: 'Synthetic paper', evidence: 'metadata_only' }],
        total: 1,
      }))
    }
    return res.writeHead(404).end()
  })
  await new Promise(resolve => zoteroBridge.listen(bridgePort, '127.0.0.1', resolve))

  Object.assign(env, {
    DSH_HOME: dataHome,
    PAPEREAD_API_BASE: `http://127.0.0.1:${bridgePort}`,
    PAPEREAD_INTERNAL_TOKEN: 'fake-internal',
    PAPEREAD_AGENT_COMPOSE: 'full',
    PAPEREAD_AGENT_TOKEN: token,
    PAPEREAD_LLM_BASE: `http://127.0.0.1:${mockPort}/v1`,
    PAPEREAD_LLM_KEY: 'test-key',
    PAPEREAD_MODEL: 'deepseek-v4-flash',
  })

  let agentPort = await freePort()
  base = `http://127.0.0.1:${agentPort}`
  agent = startChild('agent', join(agentDir, 'src', 'bin.mjs'), {
    ...env,
    PAPEREAD_AGENT_PORT: String(agentPort),
  })
  await waitFor('agent health', async () => {
    const res = await fetch(`${base}/v1/health`)
    return res.ok
  })
  console.log('\n[1] full composition booted\n')
  const untrusted = await fetch(`${base}/v1/sessions`)
  check([401,403].includes(untrusted.status), 'private Agent bridge rejects missing token', untrusted.status)

  // ---- turn 1: tools, todo, title, meta -------------------------------
  const first = await collectTurn(base, sessionId, token, '请先列出研究计划，然后回声确认。')
  const types = first.map((event) => event.type)
  check(types.includes('turn.start') && types.includes('turn.end'), 'turn envelope', types.join(','))
  check(
    firstIndex(first, 'turn.start') < firstIndex(first, 'tool.draft') &&
      firstIndex(first, 'tool.draft') < firstIndex(first, 'tool.start') &&
      firstIndex(first, 'tool.start') < firstIndex(first, 'tool.end') &&
      firstIndex(first, 'tool.end') < firstIndex(first, 'turn.end'),
    'chunk/tool/turn ordering',
    types.join(','),
  )

  const turnEnd = first.findLast((event) => event.type === 'turn.end')
  check(turnEnd?.reason?.kind === 'completed', 'turn.end.reason.kind = completed', JSON.stringify(turnEnd?.reason))

  const plan = first.find((event) => event.type === 'plan.update')
  check(
    Array.isArray(plan?.items) && plan.items.length === 1 && plan.items[0].status === 'in_progress',
    'todo/write -> plan.update',
    JSON.stringify(plan?.items),
  )

  const ends = first.filter((event) => event.type === 'tool.end')
  const names = ends.map((event) => event.name)
  check(ends.length >= 2, 'two tool results projected', String(ends.length))
  check(names.includes('todo_write') && names.includes('echo'), 'tool.end carries names', JSON.stringify(names))
  check(ends.every((event) => typeof event.callId === 'string' && event.callId), 'tool.end carries callId', JSON.stringify(ends.map((event) => event.callId)))
  const echoEnd = ends.find((event) => event.name === 'echo')
  check(echoEnd?.meta?.kind === 'echo' && echoEnd.meta.text === 'pong', 'presentationMeta survives in tool/result.meta', JSON.stringify(echoEnd?.meta))

  const title = first.findLast((event) => event.type === 'title.update')
  check(title?.source === 'provider' && typeof title.title === 'string' && title.title.length > 0, 'LLM title (source=provider)', JSON.stringify(title))

  const sessions = await fetchJson(`${base}/v1/sessions`, { headers: { 'x-agent-token': token } })
  check(sessions.sessions?.[0]?.title === title?.title, 'GET /v1/sessions returns last title', JSON.stringify(sessions.sessions))

  const subagentList = await fetchJson(`${base}/v1/sessions/${sessionId}/subagents`, {
    headers: { 'x-agent-token': token },
  })
  check(
    Array.isArray(subagentList.subagents),
    'GET /v1/sessions/:id/subagents returns a list',
    JSON.stringify(subagentList),
  )

  const permissionPath = `${base}/v1/sessions/${sessionId}/commands`
  const callPermission = preset => fetchJson(permissionPath, {
    method: 'POST', headers: { 'x-agent-token': token },
    body: JSON.stringify({ line: `/permission ${preset}` }),
  })
  const readonly = await callPermission('read-only')
  check(readonly.kind === 'success' && readonly.text === 'preset read-only', 'official read-only permission preset', JSON.stringify(readonly))
  const rw = await callPermission('workspace-write')
  check(rw.kind === 'success' && rw.text === 'preset workspace-write', 'official workspace-write permission preset', JSON.stringify(rw))

  const search = await fetchJson(base + '/v1/session-search', {
    method: 'POST', headers: { 'x-agent-token': token },
    body: JSON.stringify({ query: '研究计划', sessionIds: [sessionId] }),
  })
  check(search.items.some(item => item.sessionId === sessionId), 'official SQLite full-text search finds Chinese prompt')
  const emptySearch = await fetchJson(base + '/v1/session-search', {
    method: 'POST', headers: { 'x-agent-token': token },
    body: JSON.stringify({ query: '研究计划', sessionIds: [] }),
  })
  check(emptySearch.items.length === 0, 'session search is restricted to approved IDs')
  if (process.env.PAPEREAD_AGENT_NATIVE_WEB === '1') {
    const settingsPath = base + '/v1/native/settings/permission'
    const settings = await fetchJson(settingsPath, { headers: { 'x-agent-token': token } })
    check(settings.writable === true, 'original Harness permission settings are writable')
    const edited = await fetchJson(settingsPath, { method: 'POST', headers: { 'x-agent-token': token },
      body: JSON.stringify({ defaultPreset: 'read-only' }) })
    check(edited.value?.defaultPreset === 'read-only', 'official config editor persists read-only default')
    const request = { method: 'POST', headers: { 'x-agent-token': token },
      body: JSON.stringify({ sessionId, cwd: agentDir, title: 'Synthetic Paperead project' }) }
    const deniedNative = await fetch(base + '/v1/native/workspace', { ...request, headers: { 'content-type': 'application/json', connection: 'close' } })
    check([401, 403].includes(deniedNative.status), 'native workspace rejects unauthenticated callers')
    await deniedNative.text()
    const linked = await fetchJson(base + '/v1/native/workspace', request)
    check(linked.linked === true && linked.sessionId === sessionId, 'official workspace links existing Paperead session')
    const login = await fetch(linked.loginUrl, { redirect: 'manual' })
    check([302, 303, 307].includes(login.status) && !!login.headers.get('set-cookie'), 'official login issues authenticated browser cookie')
    const created = await fetchJson(base + '/v1/native/session', { method:'POST',
      headers:{ 'x-agent-token':token }, body:JSON.stringify({ cwd:agentDir, title:'Synthetic project' }) })
    check(created.projectId === 'synthetic-project' && nativeCatalog.has(created.sessionId), 'native session registered before its first turn')
    const bad = await fetch(base + '/v1/native/session', { method:'POST', headers:{ 'x-agent-token':token, 'content-type':'application/json' },
      body:JSON.stringify({cwd:root}) })
    check(bad.status === 409, 'unbound workspace fails closed')

  }

  // ---- tool inventory from the stub's request log ---------------------
  const records = JSON.parse(await readFile(recordPath, 'utf8'))
  const mainRequests = records.filter((entry) => entry.kind === 'main')
  const inventory = [...new Set(mainRequests.flatMap((entry) => entry.tools))]
  check(inventory.includes('todo_write') && inventory.includes('echo'), 'main request exposes todo_write + echo', inventory.join(','))
  check(
    mainRequests.some((entry) => entry.mentionsLatexSkill),
    'built-in write-latex skill reaches the model request',
    JSON.stringify(mainRequests.map((entry) => entry.mentionsLatexSkill)),
  )
  const required = [
    'todo_write',
    'echo',
    'read',
    'write',
    'edit',
    'glob',
    'grep',
    'job_output',
    'job_list',
    'job_kill',
    'subagent',
    'subagent_fork',
    'send_message',
    'list_agents',
    'project_update',
    'artifact_write',
    'library_search',
    'paper_read',
    'zotero_collections',
    'zotero_search',
    'zotero_read',
    'export_document',
    'notes_search',
    'notes_read',
    'web_search',
    'web_fetch',
    'get_goal',
    'create_goal',
    'update_goal',
    'ssh_exec',
    'ssh_open',
    'ssh_send',
    'ssh_read',
    'ssh_close',
    'ssh_list',
    'ssh_transfer',
  ]
  const missing = required.filter((name) => !inventory.includes(name))
  check(missing.length === 0, 'full tool inventory reaches the model', missing.join(','))
  const retired = ['file_read', 'project_write', 'run_command'].filter((name) =>
    inventory.includes(name),
  )
  check(retired.length === 0, 'retired research wrappers are gone', retired.join(','))
  const shells = ['pwsh', 'bash'].filter((name) => inventory.includes(name))
  check(shells.length >= 1, 'platform shell tool is visible', inventory.join(','))
  check(records.some((entry) => entry.kind === 'title'), 'title request reached the provider', String(records.length))

  const zoteroTurn = await collectTurn(base, 'zotero-regression-' + Date.now(), token,
    'ZOTERO_TOOL_REGRESSION')
  check(zoteroRequests.length === 1 && zoteroRequests[0].q === 'immune HCC' &&
    zoteroRequests[0].collection === 'COLL0001' && zoteroRequests[0].limit === '5',
    'Zotero tool actually invokes the authenticated Python bridge', JSON.stringify(zoteroRequests))
  check(zoteroTurn.some(e => e.type === 'tool.end' && e.name === 'zotero_search' && !e.isError) &&
    zoteroTurn.some(e => e.type === 'turn.end'), 'Zotero tool turn completed')

  // ---- restart + resume ------------------------------------------------
  console.log('\n[2] restart and resume\n')
  agent.child.kill()
  await new Promise((resolve) => agent.child.once('exit', resolve))
  agentPort = await freePort()
  base = `http://127.0.0.1:${agentPort}`
  agent = startChild('agent2', join(agentDir, 'src', 'bin.mjs'), {
    ...env,
    PAPEREAD_AGENT_PORT: String(agentPort),
  })
  await waitFor('agent health (restart)', async () => {
    const res = await fetch(`${base}/v1/health`)
    return res.ok
  })

  await fetchJson(`${base}/v1/sessions`, {
    method: 'POST',
    headers: { 'x-agent-token': token },
    body: JSON.stringify({ sessionId }),
  })
  if (process.env.PAPEREAD_AGENT_NATIVE_WEB === '1') {
    const persisted = await fetchJson(base + '/v1/native/settings/permission', { headers: { 'x-agent-token': token } })
    check(persisted.value?.defaultPreset === 'read-only', 'native default retained after restart')
  }
  const second = await collectTurn(base, sessionId, token, '继续。')
  const secondEnd = second.findLast((event) => event.type === 'turn.end')
  check(secondEnd?.turn === 2, 'resume continues at turn 2', JSON.stringify(secondEnd))
  check(second.some((event) => event.type === 'text.delta'), 'resumed turn streams text', second.map((event) => event.type).join(','))
} catch (error) {
  failures.push(error.message)
  console.error(`\nFATAL ${error.stack || error.message}`)
  if (agent) console.error(`--- agent log tail ---\n${agent.log.join('').slice(-4000)}`)
  if (mock) console.error(`--- mock log tail ---\n${mock.log.join('').slice(-2000)}`)
} finally {
  zoteroBridge?.close()
  agent?.child.kill()
  mock?.child.kill()
  await sleep(500)
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
}

console.log(failures.length ? `\nFAILED (${failures.length}): ${failures.join(' | ')}` : '\nALL CHECKS PASSED')
process.exit(failures.length ? 1 : 0)
