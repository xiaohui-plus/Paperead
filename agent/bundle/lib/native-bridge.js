/**
 * A bounded, durable native-to-Paperead event bridge. DSH remains the actual
 * conversation engine; the catalog and UI projection are mirrored after
 * explicit registration of a root workspace. Never send to a remote host.
 */
import { mkdirSync, appendFileSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const SESSION_ID = /^(?:[a-f0-9]{32}|s_[a-f0-9]{12}|(?:session-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/
export class NativeSessionBridge {
  constructor({ home, apiBase, token }) {
    const url = new URL(apiBase)
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !token || !home)
      throw new Error('Native session bridge requires authenticated local API')
    this.base = url.origin
    this.token = token
    this.dir = join(resolve(home), 'paperead-native-spool')
    mkdirSync(this.dir, { recursive: true })
    this.enrolled = new Set()
    this.projects = new Map()
    this.flushing = false
    this.timer = setInterval(() => void this.flush(), 250)
    this.timer.unref()
  }
  async post(path, body) {
    const response = await fetch(this.base + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'x-internal-token': this.token },
      body: JSON.stringify(body),
    })
    return response
  }
  async register(sessionId, cwd, source) {
    if (!SESSION_ID.test(sessionId) || !cwd) throw new Error('Invalid native root session')
    const response = await this.post('/internal/research/native/session', { sessionId, cwd, source })
    if (!response.ok) throw new Error('Native session must belong to an existing Paperead project (' + response.status + ')')
    const result = await response.json()
    if (result.sessionId !== sessionId || typeof result.projectId !== 'string' || !result.projectId)
      throw new Error('Native project registration rejected')
    this.enrolled.add(sessionId)
    this.projects.set(sessionId, result.projectId)
    return result
  }
  enqueue(sessionId, event) {
    if (!this.enrolled.has(sessionId)) return
    // One append per frame; no API call or user-visible wait on streaming path.
    // On app restart unacknowledged frames are retried with the same seq/at.
    appendFileSync(join(this.dir, sessionId + '.jsonl'), JSON.stringify(event) + '\n', 'utf8')
  }
  async flush() {
    if (this.flushing) return
    this.flushing = true
    try {
      for (const name of readdirSync(this.dir)) {
        if (!name.endsWith('.jsonl') || !SESSION_ID.test(name.slice(0, -6))) continue
        const id = name.slice(0, -6)
        const file = join(this.dir, name)
        if (!existsSync(file)) continue
        const contents = readFileSync(file, 'utf8')
        const lines = contents.split('\n').filter(Boolean).slice(0, 64)
        if (!lines.length) { unlinkSync(file); continue }
        const prefix = lines.join('\n') + '\n'
        let response
        try {
          response = await this.post('/internal/research/native/sessions/' + id + '/events', { events: lines.map(line => JSON.parse(line)) })
        } catch { continue }
        // A confirmed deletion must not resurrect a catalog entry.
        if (response.status === 404) { unlinkSync(file); this.enrolled.delete(id); this.projects.delete(id); continue }
        if (!response.ok) continue
        const result = await response.json()
        if (result.accepted !== lines.length) continue
        const current = readFileSync(file, 'utf8')
        if (!current.startsWith(prefix)) continue
        const tail = current.slice(prefix.length)
        if (!tail) unlinkSync(file)
        else {
          const temp = file + '.' + randomUUID() + '.tmp'
          writeFileSync(temp, tail, { flag: 'wx' })
          renameSync(temp, file)
        }
      }
    } catch (error) {
      // Retry on the next tick; never discard the durable queue on failure.
      console.warn('[native-bridge] event retry pending:', error?.code || 'unavailable')
    } finally { this.flushing = false }
  }
  close() { clearInterval(this.timer) }
}
