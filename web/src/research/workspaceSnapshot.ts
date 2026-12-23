import type { ChatState, GoalState, PlanItem } from '../lib/researchTypes'

export interface ResearchSource {
  url: string
  title: string
  snippet?: string
}
export interface WorkspaceSessionSnapshot {
  sessionId: string
  running: boolean
  goal: GoalState | null
  plan: PlanItem[]
  messages: number
  turns: number
  tools: number
  sources: ResearchSource[]
}

function safeWebUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch { return null }
}

/** Only actual recorded tool metadata is shown as sources; don't invent citations
 * from model prose or follow a link automatically. */
export function summarizeWorkspace(sessionId: string, chat: ChatState): WorkspaceSessionSnapshot {
  const sources = new Map<string, ResearchSource>()
  let tools = 0
  let plan: PlanItem[] = []
  for (const turn of chat.turns) {
    if (turn.plan.length) plan = turn.plan
    tools += turn.tools.length
    for (const tool of turn.tools) {
      const meta = tool.meta && typeof tool.meta === 'object' ? tool.meta as Record<string, unknown> : null
      if (!meta) continue
      const entries = Array.isArray(meta.sources) ? meta.sources : tool.name === 'web_fetch' ? [meta] : []
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue
        const data = entry as Record<string, unknown>
        const url = safeWebUrl(data.url)
        if (!url || sources.has(url)) continue
        sources.set(url, {
          url,
          title: typeof data.title === 'string' && data.title.trim() ? data.title : new URL(url).host,
          snippet: typeof data.snippet === 'string' ? data.snippet : undefined,
        })
      }
    }
  }
  return {
    sessionId, running: chat.running, goal: chat.goal ?? null, plan,
    messages: chat.messages.length, turns: chat.turns.length, tools,
    sources: [...sources.values()],
  }
}
