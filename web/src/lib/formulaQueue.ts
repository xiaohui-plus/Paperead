/** Shared by visible equations only. At most two model requests at once;
 * never enqueue every formula in a document or repeat the same failing request. */
export class FormulaQueue {
  private running = 0
  private pending = new Map<string, { promise: Promise<string | null>; live: (() => boolean)[] }>()
  private cached = new Map<string, string>()
  private failed = new Set<string>()
  private queue: (() => void)[] = []

  constructor(private readonly concurrency = 2, private readonly capacity = 600) {}

  private bounded<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key)
    map.set(key, value)
    if (map.size > this.capacity) map.delete(map.keys().next().value!)
  }

  get(key: string) { return this.cached.get(key) }

  request(key: string, generation: string, task: () => Promise<string>, live: () => boolean, manual = false): Promise<string | null> {
    const cached = this.cached.get(key)
    if (cached && !manual) return Promise.resolve(cached)
    const attemptKey = JSON.stringify([key, generation])
    const existing = this.pending.get(attemptKey)
    if (existing) { existing.live.push(live); return existing.promise }
    if (this.failed.has(attemptKey) && !manual) return Promise.resolve(null)
    if (manual) this.failed.delete(attemptKey)
    let resolve!: (text: string | null) => void
    const promise = new Promise<string | null>(done => { resolve = done })
    const entry = { promise, live: [live] }
    this.pending.set(attemptKey, entry)
    this.queue.push(() => {
      if (!entry.live.some(check => check())) {
        this.pending.delete(attemptKey)
        resolve(null)
        return
      }
      this.running += 1
      void Promise.resolve().then(task).then(text => {
        if (!text.trim()) throw new Error('empty formula')
        this.bounded(this.cached, key, text)
        this.failed.delete(attemptKey)
        resolve(text)
      }).catch(() => {
        this.failed.add(attemptKey)
        if (this.failed.size > this.capacity) this.failed.delete(this.failed.values().next().value!)
        resolve(null)
      }).finally(() => {
        this.pending.delete(attemptKey)
        this.running -= 1
        this.drain()
      })
    })
    this.drain()
    return promise
  }

  private drain() {
    while (this.running < this.concurrency && this.queue.length) this.queue.shift()!()
  }
}
