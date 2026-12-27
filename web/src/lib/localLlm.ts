/** Mobile reading AI without uploading or registering a local PDF.
 *
 * Literal mobile keys use the native Rust transport. Browser previews and
 * desktop-held key references instead use Paperead's authenticated,
 * bounded, stateless text-only reading endpoint.
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { apiFetch, isNativeMobileShell } from './mobile'
import { canRunLocally, serverReachable } from './connectivity'

export interface LocalLlmConfig {
  baseUrl: string
  apiKey: string
  model: string
}
export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}
interface LlmEvent { type: 'delta' | 'done' | 'error'; text?: string; message?: string }
export interface StreamLocalChatOptions {
  config: LocalLlmConfig
  messages: LocalChatMessage[]
  onDelta: (text: string) => void
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

export function isKeyReference(key: string): boolean {
  return /^(stored:model:|env:)/i.test(key.trim())
}
export function canStreamLocal(): boolean { return isNativeMobileShell() }
export function canUseNativeLlm(config: LocalLlmConfig): boolean {
  return canRunLocally() && config.apiKey.trim().length >= 8 && !isKeyReference(config.apiKey)
}
export function isLocalReadingDocument(id: string): boolean {
  return id.startsWith('localpdf-') || id.startsWith('story-')
}
/** A cached copy may belong to a different paired computer. Never send a
 * local-only ID to its paper-specific endpoints. Verify ownership cheaply. */
export async function canUseBackendPaper(id: string, cached = false): Promise<boolean> {
  if (isLocalReadingDocument(id)) return false
  if (!await serverReachable()) return false
  if (!cached) return true
  try {
    const response = await apiFetch(`/api/papers/${encodeURIComponent(id)}/reading-available`, {
      cache: 'no-store', signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return false
    const data = await response.json()
    return data?.available === true
  } catch { return false }
}

const abortError = () => new DOMException('已停止生成', 'AbortError')
export const READING_MAX_MESSAGE_CHARS = 240_000
export const READING_MAX_TOTAL_CHARS = 260_000
export const READING_MAX_TOTAL_BYTES = 1_048_576

function validOptions(opts: StreamLocalChatOptions): void {
  const { messages, config } = opts
  if (!config.baseUrl.trim() || !config.model.trim() || config.apiKey.trim().length < 8)
    throw new Error('请先配置有效的回答模型与 API Key。')
  const lengths = messages.map(m => Array.from(m.content).length)
  const utf8Bytes = messages.reduce((sum,m) => sum + new TextEncoder().encode(m.content).byteLength,0)
  if (!messages.length || messages.length > 12 || messages.at(-1)?.role !== 'user' ||
      messages.some((m,i) => !['system','user','assistant'].includes(m.role) || !m.content.trim() || lengths[i] > READING_MAX_MESSAGE_CHARS) ||
      lengths.reduce((sum,n)=>sum+n,0) > READING_MAX_TOTAL_CHARS || utf8Bytes > READING_MAX_TOTAL_BYTES)
    throw new Error('阅读 AI 内容超出安全传输上限，请缩短问题或调整文献范围。')
  if (opts.signal?.aborted) throw abortError()
}

async function nativeChat(options: StreamLocalChatOptions): Promise<string> {
  if (!canUseNativeLlm(options.config)) throw new Error('本机没有可用的模型密钥。')
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID() : `llm-${Date.now()}-${Math.random().toString(16).slice(2)}`
  let full = '', failure = '', finished = false
  const channel = new Channel<LlmEvent>()
  channel.onmessage = event => {
    if (finished || options.signal?.aborted) return
    if (event.type === 'delta' && event.text) {
      full += event.text
      options.onDelta(event.text)
    } else if (event.type === 'error') failure = event.message || '模型调用失败'
  }
  let rejectAbort: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject })
  const onAbort = () => {
    void invoke('llm_cancel', { id }).catch(() => undefined)
    rejectAbort?.(abortError())
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (options.signal?.aborted) throw abortError()
    const task = invoke('llm_stream', {
      request: {
        id, baseUrl: options.config.baseUrl, apiKey: options.config.apiKey,
        model: options.config.model, messages: options.messages,
        temperature: options.temperature, maxTokens: options.maxTokens,
      }, onEvent: channel,
    })
    await Promise.race([task, aborted])
  } catch (error) {
    if (options.signal?.aborted) throw abortError()
    throw new Error(failure || (typeof error === 'string' ? error : error instanceof Error ? error.message : '模型调用失败'))
  } finally {
    finished = true
    options.signal?.removeEventListener('abort', onAbort)
  }
  if (failure) throw new Error(failure)
  if (!full.trim()) throw new Error('模型没有返回正文，请检查模型配置。')
  return full
}

async function backendChat(options: StreamLocalChatOptions): Promise<string> {
  const response = await apiFetch('/api/reading/prompt/stream', {
    method: 'POST', signal: options.signal,
    headers: {'Content-Type':'application/json','X-Paperead-Local-Action':'reading-prompt'},
    body: JSON.stringify({
      config: {base_url:options.config.baseUrl,api_key:options.config.apiKey,model:options.config.model},
      messages: options.messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: Math.max(1, Math.min(8000, options.maxTokens ?? 4000)),
    }),
  })
  if (!response.ok) {
    // Don't echo FastAPI validation input (which can include a user's key).
    if (response.status === 403) throw new Error('连接授权已失效，请重新配对电脑。')
    if (response.status === 422) throw new Error('模型配置或阅读文本不符合要求，请检查模型密钥和接口地址。')
    if (response.status === 404) throw new Error('电脑端版本尚未支持本机阅读 AI，请更新电脑端。')
    throw new Error(`阅读 AI 请求失败（HTTP ${response.status}）`)
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream'))
    throw new Error('电脑端未返回有效的阅读 AI 流，请检查连接。')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('无法读取模型回答')
  const decoder = new TextDecoder()
  let buffer = '', full = '', done = false
  const consume = (line: string) => {
    if (!line.startsWith('data:')) return
    let event: LlmEvent
    try { event = JSON.parse(line.slice(5).trim()) } catch { return }
    if (event.type === 'delta' && event.text) { full += event.text; options.onDelta(event.text) }
    else if (event.type === 'done') done = true
    else if (event.type === 'error') throw new Error(event.message || '阅读 AI 请求失败')
  }
  try {
    while (!done) {
      const next = await reader.read()
      if (next.done) {
        buffer += decoder.decode()
        if (buffer.trim()) consume(buffer)
        break
      }
      buffer += decoder.decode(next.value, {stream:true})
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        consume(buffer.slice(0,newline).trim())
        buffer = buffer.slice(newline+1)
      }
      if (buffer.length > 256*1024) throw new Error('模型流格式异常')
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  if (options.signal?.aborted) throw abortError()
  if (!done || !full.trim()) throw new Error('模型回答未完整结束，请重试。')
  return full
}

/** Select a transport before making a provider request. Never retry another
 * paid transport just because a model rejected a request. */
export async function streamLocalChat(options: StreamLocalChatOptions): Promise<string> {
  validOptions(options)
  if (canUseNativeLlm(options.config)) return nativeChat(options)
  if (await serverReachable()) {
    if (options.signal?.aborted) throw abortError()
    return backendChat(options)
  }
  if (isKeyReference(options.config.apiKey)) {
    throw new Error('当前模型使用电脑端保存的密钥；请连接电脑，或在手机上配置独立 API Key。')
  }
  throw new Error('电脑端服务不可达，本机也没有可用的模型通道。')
}
