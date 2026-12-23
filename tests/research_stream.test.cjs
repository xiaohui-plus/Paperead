const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../web/node_modules/typescript')

test('research stream recovers after a fresh offline notice and ignores historical offline state', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/src/lib/researchStream.ts'), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } })
  const states = [], events = []
  let requests = 0
  const sse = event => new TextEncoder().encode('data: ' + JSON.stringify(event) + String.fromCharCode(10, 10))
  const fetch = async (_url, { signal }) => {
    requests++
    const offline = requests === 1
    return new Response(new ReadableStream({
      start(controller) {
        if (offline) {
          controller.enqueue(sse({seq: 0, at: 1, type:'notice', code:'agent.offline'}))
          controller.close()
        } else {
          // A previous saved failure is historical; the new stream is live.
          controller.enqueue(sse({seq: 1, at: 2, type:'notice', code:'agent.offline'}))
          controller.enqueue(sse({seq: 2, at: 3, type:'turn.start'}))
          signal.addEventListener('abort', () => controller.close(), {once:true})
        }
      },
    }), {headers:{'Content-Type':'text/event-stream'}})
  }
  const exports = {}
  vm.runInNewContext(outputText, {
    exports, fetch, window: {setTimeout, clearTimeout},
    AbortController, TextDecoder, Date, Response, ReadableStream,
  })
  const stop = exports.streamSessionEvents('synthetic-test', 0, {
    onState: state => states.push(state), onEvent: event => events.push(event),
  })
  try {
    const deadline = Date.now() + 4000
    while (!events.some(event => event.seq === 2) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(requests, 2)
    assert.ok(states.includes('offline'))
    assert.equal(states.at(-1), 'live')
    assert.ok(events.some(event => event.seq === 2))
  } finally { stop() }
})
