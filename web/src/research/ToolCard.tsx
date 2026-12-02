import { useState } from 'react'
import {
  IconBot,
  IconBook,
  IconChevron,
  IconCode,
  IconDownload,
  IconEdit,
  IconExternalLink,
  IconFileSearch,
  IconList,
  IconSearch,
  IconWrench,
} from '../components/icons'
import {
  asText,
  formatDuration,
  toolSubtitle,
  toolTitle,
  type OpenFileTarget,
  type ToolCall,
} from '../lib/researchTypes'

interface DiffEntry {
  path: string
  oldText: string | null
  newText: string
}

interface ReadLine {
  number: number
  text: string
}

interface ReadMeta {
  path: string
  offset?: number
  lines: ReadLine[]
}

/** 工具图标：按名称归类，未知工具回落到通用图标。 */
export function toolIcon(name: string) {
  if (name === 'read' || name === 'glob' || name === 'grep' || name === 'file_read') {
    return <IconFileSearch />
  }
  if (name === 'write' || name === 'edit' || name.includes('write')) return <IconEdit />
  if (
    name === 'pwsh' ||
    name === 'bash' ||
    name.startsWith('ssh_') ||
    name.startsWith('job_') ||
    name.startsWith('remote_')
  ) {
    return <IconCode />
  }
  if (name === 'web_fetch') return <IconExternalLink />
  if (name.startsWith('subagent') || name === 'send_message' || name === 'list_agents') {
    return <IconBot />
  }
  if (name.includes('search')) return <IconSearch />
  if (name === 'paper_read' || name === 'paper_get' || name === 'notes_read') return <IconBook />
  if (name.includes('import') || name.includes('ingest')) return <IconDownload />
  if (name.includes('read')) return <IconList />
  return <IconWrench />
}

function doneText(tool: ToolCall): string {
  if (!tool.startedAt || !tool.endedAt) return '已完成'
  const elapsed = tool.endedAt - tool.startedAt
  return elapsed >= 1000 ? formatDuration(elapsed) : '已完成'
}

function statusText(tool: ToolCall): string {
  if (tool.status === 'draft' || tool.status === 'running') return '运行中'
  if (tool.status === 'error') return '失败'
  return doneText(tool)
}

function metaRecord(tool: ToolCall): Record<string, unknown> | null {
  return tool.meta && typeof tool.meta === 'object'
    ? (tool.meta as Record<string, unknown>)
    : null
}

const TERMINAL_TOOLS = new Set(['pwsh', 'bash', 'run_command', 'ssh_exec'])

function isTerminalTool(name: string): boolean {
  return TERMINAL_TOOLS.has(name)
}

function isSshTool(name: string): boolean {
  return name.startsWith('ssh_')
}

function sshTargetOf(tool: ToolCall): { target: string; sessionId: string } {
  const meta = metaRecord(tool)
  const input =
    tool.input && typeof tool.input === 'object'
      ? (tool.input as Record<string, unknown>)
      : {}
  return {
    target:
      typeof meta?.target === 'string'
        ? meta.target
        : typeof input.host === 'string'
          ? input.host
          : '',
    sessionId:
      typeof meta?.sessionId === 'string'
        ? meta.sessionId
        : typeof input.sessionId === 'string'
          ? input.sessionId
          : '',
  }
}

function sshInputOf(tool: ToolCall): string {
  if (!tool.input || typeof tool.input !== 'object') return ''
  const record = tool.input as Record<string, unknown>
  for (const key of ['command', 'input', 'signal']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function sshOutputOf(tool: ToolCall): string {
  const lines = asText(tool.result).split('\n')
  if (lines.length && /^\[[^\]]*(exit code|session)/i.test(lines[0])) lines.shift()
  return lines.join('\n').trim()
}

function terminalCommand(tool: ToolCall): string {
  if (tool.input && typeof tool.input === 'object') {
    const record = tool.input as Record<string, unknown>
    for (const key of ['command', 'cmd']) {
      if (typeof record[key] === 'string' && record[key].trim()) {
        return record[key].trim()
      }
    }
  }
  return (tool.argumentsText || '').trim()
}

/** DSH 的终端结果把退出码写在文本里；旧的自研终端则放在 meta。 */
function terminalExitCode(tool: ToolCall): number | null {
  const meta = metaRecord(tool)
  if (typeof meta?.exitCode === 'number') return meta.exitCode
  const text = asText(tool.result)
  const match =
    /\[exit code:\s*(-?\d+)\]/i.exec(text) ?? /exit\s+code[:\s]+(-?\d+)/i.exec(text)
  return match ? Number(match[1]) : null
}

function terminalOutput(tool: ToolCall): string {
  return asText(tool.result)
    .replace(/\[exit code:\s*-?\d+\]/gi, '')
    .replace(/exit\s+code[:\s]+-?\d+/gi, '')
    .trim()
}

function exitPill(tool: ToolCall) {
  if (!isTerminalTool(tool.name)) return null
  const code = terminalExitCode(tool)
  if (code === null) return null
  return (
    <span className="tool-pill" data-ok={code === 0 || undefined} data-fail={code !== 0 || undefined}>
      exit {code}
    </span>
  )
}

function TerminalBlock({ tool }: { tool: ToolCall }) {
  const command = terminalCommand(tool)
  const output = terminalOutput(tool)
  return (
    <div className="tool-terminal">
      {command && (
        <div className="tool-terminal-cmd">
          <span className="tool-terminal-prompt" aria-hidden="true">
            $
          </span>
          <pre>{command}</pre>
        </div>
      )}
      <pre className="tool-terminal-output">{output || '（无输出）'}</pre>
    </div>
  )
}

function SshBlock({ tool }: { tool: ToolCall }) {
  const { target, sessionId } = sshTargetOf(tool)
  const input = sshInputOf(tool)
  const output = sshOutputOf(tool)
  return (
    <div className="tool-terminal">
      {(target || sessionId) && (
        <div className="tool-terminal-head">
          {target && <span>{target}</span>}
          {sessionId && <em>{sessionId}</em>}
        </div>
      )}
      {input && (
        <div className="tool-terminal-cmd">
          <span className="tool-terminal-prompt" aria-hidden="true">
            $
          </span>
          <pre>{input}</pre>
        </div>
      )}
      <pre className="tool-terminal-output">{output || '（无输出）'}</pre>
    </div>
  )
}

const REMOTE_TOOLS = new Set(['remote_transfers', 'remote_jobs', 'mcp_search', 'mcp_call'])

function isRemoteTool(name: string): boolean {
  return REMOTE_TOOLS.has(name)
}

function formatBytes(value: number): string {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

const JOB_STATUS_TEXT: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  unknown: '状态未知',
}

type RemoteChip = { text: string; tone?: 'ok' | 'fail' }

/** 远端作业 / 传输 / MCP 的工具 meta 都是扁平的，这里归拢成一行状态标签。 */
function remoteChips(tool: ToolCall): RemoteChip[] {
  const meta = metaRecord(tool)
  if (!meta) return []
  const chips: RemoteChip[] = []
  if (typeof meta.scheduler === 'string') chips.push({ text: meta.scheduler })
  if (typeof meta.status === 'string') {
    const text = JOB_STATUS_TEXT[meta.status] || meta.status
    chips.push({ text, tone: meta.status === 'failed' ? 'fail' : meta.status === 'done' ? 'ok' : undefined })
  }
  if (typeof meta.engine === 'string') chips.push({ text: meta.engine })
  if (typeof meta.bytes === 'number') chips.push({ text: formatBytes(meta.bytes) })
  if (typeof meta.verifyOk === 'boolean') {
    chips.push({ text: meta.verifyOk ? '校验通过' : '校验失败', tone: meta.verifyOk ? 'ok' : 'fail' })
  }
  if (typeof meta.server === 'string') chips.unshift({ text: meta.server })
  if (typeof meta.tool === 'string' && typeof meta.server === 'string') chips.push({ text: meta.tool })
  if (typeof meta.exitCode === 'number') {
    chips.push({ text: `exit ${meta.exitCode}`, tone: meta.exitCode === 0 ? 'ok' : 'fail' })
  }
  return chips
}

/** ssh_transfer / remote_* / mcp_*：一行状态标签 + 结果正文。 */
function RemoteBlock({ tool }: { tool: ToolCall }) {
  const chips = remoteChips(tool)
  const meta = metaRecord(tool)
  const local = typeof meta?.localPath === 'string' ? meta.localPath : ''
  const target = typeof meta?.target === 'string' ? meta.target : ''
  const remotePath = typeof meta?.remotePath === 'string' ? meta.remotePath : ''
  const path = local && remotePath ? `${local} ↔ ${target}:${remotePath}` : ''
  return (
    <div className="tool-terminal">
      {(chips.length > 0 || path) && (
        <div className="tool-terminal-head">
          {chips.map((chip, index) =>
            chip.tone ? (
              <span
                key={`${chip.text}-${index}`}
                className="tool-pill"
                data-ok={chip.tone === 'ok' || undefined}
                data-fail={chip.tone === 'fail' || undefined}
              >
                {chip.text}
              </span>
            ) : (
              <span key={`${chip.text}-${index}`}>{chip.text}</span>
            ),
          )}
          {path && <em>{path}</em>}
        </div>
      )}
      <pre className="tool-terminal-output">{terminalOutput(tool) || '（无输出）'}</pre>
    </div>
  )
}

type WebSource = {  url: string
  title?: string
  snippet?: string
  publishedAt?: string
}

/** web_search 的 presentationMeta 带结构化来源；web_fetch 带 url 与状态码。 */
function webSources(tool: ToolCall): WebSource[] {
  const meta = metaRecord(tool)
  const raw = meta?.sources
  if (!Array.isArray(raw)) return []
  const sources: WebSource[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.url !== 'string') continue
    sources.push({
      url: record.url,
      title: typeof record.title === 'string' ? record.title : undefined,
      snippet: typeof record.snippet === 'string' ? record.snippet : undefined,
      publishedAt: typeof record.publishedAt === 'string' ? record.publishedAt : undefined,
    })
  }
  return sources
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function WebBlock({ tool }: { tool: ToolCall }) {
  const meta = metaRecord(tool)
  if (tool.name === 'web_fetch') {
    const url = typeof meta?.url === 'string' ? meta.url : ''
    const status = typeof meta?.statusCode === 'number' ? meta.statusCode : null
    return (
      <div className="tool-web">
        <div className="tool-web-head">
          {url && <span className="tool-web-target">{hostOf(url)}</span>}
          {status !== null && (
            <span className="tool-pill" data-ok={status < 400 || undefined} data-fail={status >= 400 || undefined}>
              {status}
            </span>
          )}
        </div>
        <pre className="tool-web-body">{terminalOutput(tool) || '（无正文）'}</pre>
      </div>
    )
  }
  const sources = webSources(tool)
  if (!sources.length) return null
  return (
    <div className="tool-web">
      <ol className="tool-web-sources">
        {sources.map((source, index) => (
          <li key={`${source.url}-${index}`}>
            <a href={source.url} target="_blank" rel="noreferrer">
              <span className="tool-web-title">{source.title || source.url}</span>
              <span className="tool-web-host">{hostOf(source.url)}</span>
              <IconExternalLink />
            </a>
            {source.snippet && <p className="tool-web-snippet">{source.snippet}</p>}
          </li>
        ))}
      </ol>
    </div>
  )
}

function isWebTool(name: string): boolean {
  return name === 'web_search' || name === 'web_fetch'
}

/** write/edit 的工具结果 meta 带 diffs；渲染成行级增删视图。 */
function diffEntries(tool: ToolCall): DiffEntry[] | null {
  const meta = metaRecord(tool)
  const raw = meta?.diffs
  if (!Array.isArray(raw)) return null
  const entries: DiffEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.path !== 'string') continue
    entries.push({
      path: record.path,
      oldText: typeof record.oldText === 'string' ? record.oldText : null,
      newText: typeof record.newText === 'string' ? record.newText : '',
    })
  }
  return entries.length ? entries : null
}

/** read 的工具结果 meta 带行号文本；用于阅读卡片。 */
function readMeta(tool: ToolCall): ReadMeta | null {
  const meta = metaRecord(tool)
  const raw = meta?.lines
  if (typeof meta?.path !== 'string' || !Array.isArray(raw)) return null
  const lines: ReadLine[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.number !== 'number' || typeof record.text !== 'string') continue
    lines.push({ number: record.number, text: record.text })
  }
  return lines.length
    ? {
        path: meta.path,
        offset: typeof meta.offset === 'number' ? meta.offset : undefined,
        lines,
      }
    : null
}

type DiffRow = { kind: 'same' | 'add' | 'del'; text: string }

/** 行级朴素 LCS；超大文件退化成「旧文全部删除 + 新文全部新增」。 */
function lineDiff(oldText: string | null, newText: string): DiffRow[] {
  const before = oldText ? oldText.split('\n') : []
  const after = newText.split('\n')
  if (before.length * after.length > 250_000) {
    return [
      ...before.map((text) => ({ kind: 'del' as const, text })),
      ...after.map((text) => ({ kind: 'add' as const, text })),
    ]
  }
  const dp: number[][] = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  )
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      dp[i][j] =
        before[i] === after[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      rows.push({ kind: 'same', text: before[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ kind: 'del', text: before[i] })
      i += 1
    } else {
      rows.push({ kind: 'add', text: after[j] })
      j += 1
    }
  }
  while (i < before.length) {
    rows.push({ kind: 'del', text: before[i] })
    i += 1
  }
  while (j < after.length) {
    rows.push({ kind: 'add', text: after[j] })
    j += 1
  }
  return rows
}

const DIFF_PREVIEW_ROWS = 240
const READ_PREVIEW_ROWS = 400

function DiffBlock({ entry, onOpen }: { entry: DiffEntry; onOpen?: (path: string) => void }) {
  const rows = lineDiff(entry.oldText, entry.newText)
  const hidden = Math.max(0, rows.length - DIFF_PREVIEW_ROWS)
  return (
    <div className="tool-diff">
      <div className="tool-diff-head">
        {onOpen ? (
          <button
            type="button"
            className="tool-path"
            title={entry.path}
            onClick={() => onOpen(entry.path)}
          >
            {entry.path}
          </button>
        ) : (
          <span>{entry.path}</span>
        )}
        {entry.oldText === null && <em>新建</em>}
      </div>
      <pre className="tool-diff-body">
        {rows.slice(0, DIFF_PREVIEW_ROWS).map((row, index) => (
          <span key={index} className="tool-diff-line" data-kind={row.kind}>
            {row.kind === 'add' ? '+ ' : row.kind === 'del' ? '- ' : '  '}
            {row.text || ' '}
          </span>
        ))}
        {hidden > 0 && (
          <span className="tool-diff-line" data-kind="more">
            … 还有 {hidden} 行未显示
          </span>
        )}
      </pre>
    </div>
  )
}

function ReadBlock({ meta, onOpen }: { meta: ReadMeta; onOpen?: (path: string) => void }) {
  const hidden = Math.max(0, meta.lines.length - READ_PREVIEW_ROWS)
  return (
    <div className="tool-read">
      <div className="tool-read-head">
        {onOpen ? (
          <button
            type="button"
            className="tool-path"
            title={meta.path}
            onClick={() => onOpen(meta.path)}
          >
            {meta.path}
          </button>
        ) : (
          <span>{meta.path}</span>
        )}
        {meta.offset ? <em>从第 {meta.offset} 行继续</em> : null}
      </div>
      <pre className="tool-read-body">
        {meta.lines.slice(0, READ_PREVIEW_ROWS).map((line) => (
          <span key={line.number} className="tool-read-line">
            <span className="tool-read-number">{line.number}</span>
            {line.text || ' '}
          </span>
        ))}
        {hidden > 0 && (
          <span className="tool-read-line" data-more="true">
            … 还有 {hidden} 行未显示
          </span>
        )}
      </pre>
    </div>
  )
}

/** 工具结果若是 JSON，展开时缩进显示；截断导致解析失败则原样返回。 */
function resultText(tool: ToolCall): string {
  const raw = asText(tool.result)
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return raw
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return raw
  }
}

function detailText(tool: ToolCall): string {
  if (tool.input !== undefined) {
    try {
      return JSON.stringify(tool.input, null, 2)
    } catch {
      return String(tool.input)
    }
  }
  return tool.argumentsText || '（参数尚未到达）'
}

export function ToolCard({
  tool,
  dense = false,
  onOpenFile,
}: {
  tool: ToolCall
  dense?: boolean
  onOpenFile?: (target: OpenFileTarget) => void
}) {
  const openFile = onOpenFile
    ? (path: string) => onOpenFile({ kind: 'file', path })
    : undefined
  const [open, setOpen] = useState(false)
  const failed = tool.status === 'error'
  const error = asText(tool.error)
  const summary = failed ? error || '工具调用失败' : toolSubtitle(tool)
  const diffs = failed ? null : diffEntries(tool)
  const read = failed ? null : readMeta(tool)
  const terminal = isTerminalTool(tool.name)
  const ssh = !failed && isSshTool(tool.name) && tool.name !== 'ssh_transfer'
  const web = !failed && isWebTool(tool.name)
  const remote = !failed && (isRemoteTool(tool.name) || tool.name === 'ssh_transfer')
  const specialized = Boolean(diffs || read || terminal || web || ssh || remote)
  return (
    <div className="tool-row" data-status={tool.status} data-dense={dense} data-open={open}>
      <button
        type="button"
        className="tool-row-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="tool-leading">{toolIcon(tool.name)}</span>
        <strong className="tool-title">{toolTitle(tool.name)}</strong>
        {summary && (
          <>
            <span className="tool-sep" aria-hidden="true" />
            <span className="tool-summary" data-error={failed || undefined}>
              {summary}
            </span>
          </>
        )}
        {exitPill(tool)}
        <em className="tool-suffix">{statusText(tool)}</em>
        <span className="tool-chevron">
          <IconChevron />
        </span>
      </button>
      {open && (
        <div className="tool-body">
          {diffs?.map((entry, index) => (
            <DiffBlock key={`${entry.path}-${index}`} entry={entry} onOpen={openFile} />
          ))}
          {read && <ReadBlock meta={read} onOpen={openFile} />}
          {terminal && !ssh && <TerminalBlock tool={tool} />}
          {ssh && <SshBlock tool={tool} />}
          {remote && <RemoteBlock tool={tool} />}
          {web && <WebBlock tool={tool} />}
          {!specialized && (
            <div className="tool-io">
              <span className="tool-io-label">IN</span>
              <pre className="tool-io-text">{detailText(tool)}</pre>
            </div>
          )}
          {failed && error && (
            <div className="tool-io" data-error="true">
              <span className="tool-io-label">OUT</span>
              <pre className="tool-io-text">{error}</pre>
            </div>
          )}
          {!failed && tool.result && !specialized && (
            <div className="tool-io" data-result="true">
              <span className="tool-io-label">OUT</span>
              <pre className="tool-io-text">{resultText(tool)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}