/**
 * Lazy MCP hub.
 *
 * dsh's own mcp-client registers every remote tool into the harness eagerly, so
 * each request carries the full schema cost of every configured server. This
 * hub keeps that out of the prompt: servers stay disconnected until the model
 * asks, and only two tools are ever registered:
 *
 *   mcp_search(query)  -> which tools exist, with a short signature
 *   mcp_call(tool, …)  -> actually run one
 *
 * The naming contract copies dsh (`mcp__<server>__<tool>`, 12-hex hash suffix
 * when normalization would be lossy) so a tool found here has the same stable
 * identity it would have there. Result projection is also dsh's rule: text
 * blocks are joined, unsupported blocks become explicit placeholders instead of
 * silently disappearing, and `isError` becomes a thrown tool error.
 *
 * File: <data dir>/mcp-servers.json
 *   { "servers": [ { "name": "fs", "command": "npx", "args": ["-y", "server-fs"] } ] }
 * `mcpServers` (Claude/dsh shape) and a bare array are accepted too.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { resolveDataDir } from './targets.js'

export const name = 'research-mcp-hub'
export const inject = ['tools']

const FILE_NAME = 'mcp-servers.json'
const CONNECT_TIMEOUT_MS = 20_000
const CALL_TIMEOUT_MS = 120_000
const TOOLS_TTL_MS = 5 * 60 * 1000
const FAILURE_TTL_MS = 30_000
const IDLE_CLOSE_MS = 5 * 60 * 1000
const MAX_SEARCH_RESULTS = 12
const MAX_PUBLIC_NAME = 64
const HASH_LENGTH = 12

/** Credential-shaped parent variables never reach a third-party server. */
const SECRET_NAME_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE)/i
const INTERNAL_PREFIX_RE = /^(PAPEREAD_|DSH_)/i

export function serversFile() {
  return process.env.PAPEREAD_MCP_SERVERS || join(resolveDataDir(), FILE_NAME)
}

/**
 * Parent env minus credentials and this app's own control variables, plus the
 * descriptor's explicit env. A server that genuinely needs a key can declare it
 * in its own config, which is a deliberate act rather than an ambient leak.
 */
export function scrubbedEnv(extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (SECRET_NAME_RE.test(key) || INTERNAL_PREFIX_RE.test(key)) continue
    env[key] = value
  }
  return { ...env, ...extra }
}

/** dsh's public naming: stable, ≤64 chars, `[A-Za-z0-9_-]`, collision-free. */
export function publicToolName(serverName, rawName) {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(/[^A-Za-z0-9_-]/g, '_')
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME) return normalized
  const hash = createHash('sha256')
    .update(`${serverName}\0${rawName}`)
    .digest('hex')
    .slice(0, HASH_LENGTH)
  return `${normalized.slice(0, MAX_PUBLIC_NAME - HASH_LENGTH - 1)}_${hash}`
}

/** Accept every config shape people already have on disk. */
export function normalizeServers(parsed, file) {
  const list = Array.isArray(parsed)
    ? parsed.map((item) => ({ ...item, name: item?.name }))
    : Array.isArray(parsed?.servers)
      ? parsed.servers
      : parsed?.mcpServers && typeof parsed.mcpServers === 'object'
        ? Object.entries(parsed.mcpServers).map(([key, value]) => ({ name: key, ...value }))
        : null
  if (!list) {
    throw new Error(`MCP 配置 ${file} 需要是数组、{"servers":[...]} 或 {"mcpServers":{...}}。`)
  }

  const seen = new Set()
  return list.map((item, index) => {
    const label = `第 ${index + 1} 个 MCP server`
    if (!item || typeof item !== 'object') throw new Error(`${label} 不是对象。`)
    const serverName = String(item.name || '').trim()
    if (!serverName) throw new Error(`${label} 缺少 name。`)
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(serverName)) {
      throw new Error(`${label} 的 name 只能包含字母、数字、下划线和连字符：${serverName}`)
    }
    if (seen.has(serverName)) throw new Error(`MCP server 重名：${serverName}`)
    seen.add(serverName)

    const url = item.url ? String(item.url) : ''
    const command = item.command ? String(item.command) : ''
    const transport = String(item.transport || (url ? 'http' : 'stdio'))
    if (transport !== 'stdio' && transport !== 'http' && transport !== 'streamable-http') {
      throw new Error(`${label} 的 transport=${transport} 不受支持（可选 stdio / http）。`)
    }
    if (transport === 'stdio' && !command) throw new Error(`${label} 缺少 command。`)
    if (transport !== 'stdio' && !url) throw new Error(`${label} 缺少 url。`)

    return {
      name: serverName,
      description: item.description ? String(item.description) : '',
      transport: transport === 'stdio' ? 'stdio' : 'http',
      command,
      args: Array.isArray(item.args) ? item.args.map(String) : [],
      env: item.env && typeof item.env === 'object' ? Object.fromEntries(Object.entries(item.env).map(([k, v]) => [k, String(v)])) : {},
      cwd: item.cwd ? String(item.cwd) : undefined,
      url,
      headers: item.headers && typeof item.headers === 'object' ? item.headers : undefined,
      timeoutMs: Number(item.timeoutMs) > 0 ? Number(item.timeoutMs) : CALL_TIMEOUT_MS,
    }
  })
}

export async function loadServers() {
  const file = serversFile()
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { file, servers: [], missing: true }
    throw new Error(`无法读取 MCP 配置 ${file}：${error.message}`)
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`MCP 配置 ${file} 不是合法 JSON：${error.message}`)
  }
  return { file, servers: normalizeServers(parsed, file), missing: false }
}

/** One-line model-facing signature: required params, then a few optional ones. */
function signatureOf(schema) {
  const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {}
  const required = Array.isArray(schema?.required) ? schema.required : []
  const parts = []
  for (const key of Object.keys(properties)) {
    const marker = required.includes(key) ? '' : '?'
    parts.push(`${key}${marker}`)
  }
  return parts.length ? parts.slice(0, 8).join(', ') : ''
}

function clipText(text, max = 400) {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * Project MCP content blocks into model-visible text. Mirrors dsh: text runs
 * coalesce, and every unsupported block states what was dropped rather than
 * vanishing from the result.
 */
export function projectContent(content, toolName) {
  if (!Array.isArray(content)) {
    if (content === undefined || content === null) return `(${toolName} 没有返回内容)`
    return typeof content === 'string' ? content : JSON.stringify(content, null, 2)
  }
  const lines = []
  for (const block of content) {
    if (!block || typeof block !== 'object') {
      lines.push('[unsupported MCP content block: expected an object]')
      continue
    }
    if (block.type === 'text') {
      if (typeof block.text === 'string') lines.push(block.text)
      continue
    }
    if (block.type === 'image') {
      lines.push(`[图片结果未内联：${block.mimeType || '未知类型'}，${block.data ? `${Math.round((block.data.length * 3) / 4)} 字节` : '无数据'}]`)
      continue
    }
    if (block.type === 'resource_link') {
      lines.push(block.name && block.uri ? `资源：${block.name}（${block.uri}）` : '[resource link 缺少 name 或 uri]')
      continue
    }
    if (block.type === 'audio') {
      lines.push(`[音频结果不支持：${block.mimeType || '未知类型'}]`)
      continue
    }
    if (block.type === 'resource') {
      lines.push('[内嵌资源未展开；请让 server 用文本或 resource_link 返回]')
      continue
    }
    lines.push(`[unsupported MCP content type: ${block.type}]`)
  }
  return lines.join('\n') || `(${toolName} 返回了空内容)`
}

function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

/** Owns connection lifecycle, the per-server tool cache and idle teardown. */
export function createHub() {
  const states = new Map()

  function stateOf(server) {
    let state = states.get(server.name)
    if (!state) {
      state = { server, client: null, transport: null, tools: null, toolsAt: 0, error: null, errorAt: 0, idleTimer: null }
      states.set(server.name, state)
    }
    state.server = server
    return state
  }

  function touchIdle(state) {
    clearTimeout(state.idleTimer)
    state.idleTimer = setTimeout(() => {
      close(state).catch(() => {})
    }, IDLE_CLOSE_MS)
    state.idleTimer.unref?.()
  }

  async function close(state) {
    clearTimeout(state.idleTimer)
    const client = state.client
    state.client = null
    state.tools = null
    state.toolsAt = 0
    if (client) await client.close().catch(() => {})
  }

  function buildTransport(server) {
    if (server.transport === 'stdio') {
      return new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: scrubbedEnv(server.env),
        cwd: server.cwd,
        stderr: 'ignore',
      })
    }
    return new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: server.headers ? { headers: server.headers } : undefined,
    })
  }

  async function connect(state) {
    // A failed connect is cached briefly: a broken server must not cost 20s on
    // every search, but a fixed one should recover without a restart.
    if (state.error && Date.now() - state.errorAt < FAILURE_TTL_MS) {
      throw new Error(state.error)
    }
    if (state.client) return state.client

    const server = state.server
    const client = new Client({ name: 'paperead-mcp-hub', version: '0.1.0' }, { capabilities: {} })
    try {
      const transport = buildTransport(server)
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `${server.name} 连接`)
      state.client = client
      state.transport = transport
      state.error = null
      touchIdle(state)
      return client
    } catch (error) {
      await client.close().catch(() => {})
      state.error = `连接 MCP server ${server.name} 失败：${error.message}`
      state.errorAt = Date.now()
      throw new Error(state.error)
    }
  }

  async function listTools(state, { refresh = false } = {}) {
    if (!refresh && state.tools && Date.now() - state.toolsAt < TOOLS_TTL_MS) return state.tools
    const client = await connect(state)
    const tools = []
    let cursor
    do {
      const page = await client.listTools(cursor === undefined ? undefined : { cursor })
      for (const tool of page.tools || []) tools.push(tool)
      cursor = page.nextCursor
    } while (cursor)
    state.tools = tools
    state.toolsAt = Date.now()
    touchIdle(state)
    return tools
  }

  return {
    states,
    stateOf,
    connect,
    listTools,
    async call(state, rawName, args, options = {}) {
      const client = await connect(state)
      touchIdle(state)
      const result = await client.callTool(
        { name: rawName, arguments: args },
        undefined,
        { timeout: options.timeoutMs || state.server.timeoutMs, signal: options.signal },
      )
      const text = projectContent(result?.content, rawName)
      if (result?.isError === true) throw new Error(text)
      return {
        text,
        structured: result?.structuredContent ?? null,
        blocks: Array.isArray(result?.content) ? result.content.length : 0,
      }
    },
    async closeAll() {
      for (const state of states.values()) await close(state)
    },
  }
}

/** Token search over name + description; exact/prefix name hits dominate. */
export function scoreTool(query, serverName, tool) {
  const tokens = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fa5]+/)
    .filter((token) => token.length > 1)
  if (!tokens.length) return 1

  const name = String(tool.name || '').toLowerCase()
  const description = String(tool.description || '').toLowerCase()
  const haystack = `${name} ${description} ${serverName.toLowerCase()}`
  let score = 0
  for (const token of tokens) {
    if (name === token) score += 12
    else if (name.startsWith(token)) score += 8
    else if (name.includes(token)) score += 5
    else if (description.includes(token)) score += 2
    else if (haystack.includes(token)) score += 1
    else score -= 3
  }
  return score
}

const EXAMPLE = {
  servers: [
    {
      name: 'filesystem',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:/data'],
    },
    {
      name: 'lab-db',
      transport: 'http',
      url: 'http://127.0.0.1:8931/mcp',
      headers: { authorization: 'Bearer <token>' },
    },
  ],
}

export function apply(ctx) {
  const hub = createHub()

  async function loadOrReport() {
    const loaded = await loadServers()
    return loaded
  }

  ctx.tools.register(
    defineTool({
      name: 'mcp_search',
      description:
        'Discover tools exposed by MCP servers configured on this machine. Nothing from those servers is loaded into the prompt up front: call this first with a short query (e.g. "postgres query", "browser screenshot"), then call the matching tool through mcp_call with the returned name. An empty query lists servers and their tool counts instead of searching.',
      parameters: {
        query: { type: 'string', description: 'What you want to do, in a few keywords. Omit to list servers.' },
        server: { type: 'string', description: 'Restrict to one server name.' },
        limit: { type: 'number', description: `Maximum results, default 8, max ${MAX_SEARCH_RESULTS}.` },
        refresh: { type: 'boolean', description: 'Ignore the cached tool list and re-read it from the server.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          if (value?.missing) {
            return [
              {
                type: 'text',
                text: `还没有配置 MCP server。\n配置文件：${value.file}\n\n示例：\n${JSON.stringify(value.example, null, 2)}`,
              },
            ]
          }
          if (Array.isArray(value?.tools) && value.tools.length) {
            const lines = value.tools.map((tool) => {
              const sig = tool.signature ? `(${tool.signature})` : '()'
              return `${tool.name}${sig}\n    ${tool.description || '（无描述）'}`
            })
            return [{ type: 'text', text: `${lines.join('\n')}\n\n用 mcp_call 以 name 调用。` }]
          }
          const servers = Array.isArray(value?.servers) ? value.servers : []
          const lines = servers.map(
            (server) =>
              `${server.name} · ${server.transport} · ${server.connected ? `${server.toolCount} 个工具` : server.error ? `不可用：${server.error}` : '未连接'}`,
          )
          return [{ type: 'text', text: lines.length ? lines.join('\n') : `MCP 配置 ${value?.file} 里没有 server。` }]
        },
        presentationMeta: (_args, value) => ({
          kind: 'mcp_search',
          count: Array.isArray(value?.tools) ? value.tools.length : Array.isArray(value?.servers) ? value.servers.length : 0,
        }),
      },
      async execute(args, exec) {
        const { file, servers, missing } = await loadOrReport()
        if (missing) return { file, servers: [], tools: [], missing: true, example: EXAMPLE }

        const filter = args?.server ? String(args.server).trim() : ''
        const selected = filter ? servers.filter((server) => server.name === filter) : servers
        if (filter && !selected.length) {
          throw new Error(`没有配置名为 ${filter} 的 MCP server（已配置：${servers.map((item) => item.name).join(', ')}）。`)
        }

        const query = String(args?.query || '').trim()
        const refresh = args?.refresh === true
        const limit = Math.min(MAX_SEARCH_RESULTS, Math.max(1, Number(args?.limit) || 8))

        // Connect every selected server in parallel: one dead server must not
        // delay the tools the user actually has.
        const statuses = await Promise.all(
          selected.map(async (server) => {
            const state = hub.stateOf(server)
            try {
              const tools = await hub.listTools(state, { refresh })
              return { server, state, tools, error: null }
            } catch (error) {
              return { server, state, tools: [], error: error.message }
            }
          }),
        )

        const summaries = statuses.map((entry) => ({
          name: entry.server.name,
          transport: entry.server.transport,
          description: entry.server.description || undefined,
          connected: Boolean(entry.state.client),
          toolCount: entry.tools.length,
          error: entry.error || undefined,
        }))

        if (!query) return { file, servers: summaries, tools: [] }

        const matches = []
        for (const entry of statuses) {
          for (const tool of entry.tools) {
            const score = scoreTool(query, entry.server.name, tool)
            if (score <= 0) continue
            matches.push({
              name: publicToolName(entry.server.name, tool.name),
              server: entry.server.name,
              tool: tool.name,
              description: clipText(tool.description, 500),
              signature: signatureOf(tool.inputSchema),
              score,
              required: Array.isArray(tool.inputSchema?.required) ? tool.inputSchema.required : [],
            })
          }
        }
        matches.sort((left, right) => right.score - left.score)
        return { file, servers: summaries, tools: matches.slice(0, limit) }
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'mcp_search',
          title: args?.query ? `MCP 检索：${args.query}` : 'MCP 工具目录',
          rawInput: { query: args?.query, server: args?.server },
        }
      },
      presentResult(_args, value) {
        if (value?.missing) return { card: 'generic', title: 'MCP 未配置', content: value.file }
        const count = Array.isArray(value?.tools) ? value.tools.length : 0
        return {
          card: 'generic',
          title: count ? `找到 ${count} 个 MCP 工具` : 'MCP server 状态',
          content: count ? value.tools.map((tool) => tool.name).join(', ') : `${value?.servers?.length ?? 0} 个 server`,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'mcp_call',
      description:
        'Call one MCP tool discovered with mcp_search. Pass either the namespaced name returned by mcp_search (mcp__server__tool) or the raw tool name plus a server. The result is the server\'s text output; a server-side error is reported as a failed call rather than silently empty output.',
      parameters: {
        tool: { type: 'string', required: true, description: 'Namespaced name (mcp__server__tool) or raw tool name.' },
        server: { type: 'string', description: 'Server name; required when tool is a raw name.' },
        arguments: {
          type: 'object',
          additionalProperties: true,
          description: 'Arguments object matching the tool signature reported by mcp_search.',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [
          { type: 'text', text: value?.text ? `[${value.server}/${value.tool}]\n${value.text}` : `[${value?.server}/${value?.tool}] 无输出` },
        ],
        presentationMeta: (_args, value) => ({
          kind: 'mcp_call',
          server: value?.server ?? null,
          tool: value?.tool ?? null,
          name: value?.name ?? null,
        }),
      },
      async execute(args, exec) {
        const { file, servers, missing } = await loadServers()
        if (missing) throw new Error(`还没有配置 MCP server：${file}。`)

        const rawTool = String(args?.tool || '').trim()
        if (!rawTool) throw new Error('tool 不能为空：先用 mcp_search 找。')
        const explicitServer = args?.server ? String(args.server).trim() : ''

        const namespaced = /^mcp__(.+?)__(.+)$/.exec(rawTool)
        const serverName = namespaced ? namespaced[1] : explicitServer
        const toolName = namespaced ? namespaced[2] : rawTool
        if (!serverName) {
          throw new Error(`无法从 ${rawTool} 判断服务器；请传 server 参数，或用 mcp_search 返回的完整名称。`)
        }

        const server = servers.find((item) => item.name === serverName)
        if (!server) {
          throw new Error(`没有配置 MCP server ${serverName}（已配置：${servers.map((item) => item.name).join(', ') || '无'}）。`)
        }

        const state = hub.stateOf(server)
        // Tool lists can change server-side; one refresh keeps a stale cache from
        // turning into a confusing "tool not found".
        let tools = await hub.listTools(state)
        if (!tools.some((tool) => tool.name === toolName)) {
          tools = await hub.listTools(state, { refresh: true })
        }
        if (!tools.some((tool) => tool.name === toolName)) {
          const available = tools.map((tool) => tool.name).slice(0, 20).join(', ')
          throw new Error(`MCP server ${serverName} 没有工具 ${toolName}（现有：${available || '无'}）。`)
        }

        const payload = args?.arguments && typeof args.arguments === 'object' ? args.arguments : {}
        const result = await hub.call(state, toolName, payload, { signal: exec?.signal })
        return {
          server: serverName,
          tool: toolName,
          name: publicToolName(serverName, toolName),
          text: result.text,
          structured: result.structured,
          blocks: result.blocks,
        }
      },
      presentCall(args) {
        return {
          card: 'generic',
          kind: 'mcp_call',
          title: `MCP 调用：${args?.tool || ''}`,
          rawInput: { server: args?.server, tool: args?.tool },
        }
      },
      presentResult(_args, value) {
        return {
          card: 'generic',
          title: `${value?.server}/${value?.tool}`,
          content: clipText(value?.text, 200) || '（无输出）',
        }
      },
    }),
  )

  ctx.on?.('dispose', () => {
    hub.closeAll().catch(() => {})
  })
}
