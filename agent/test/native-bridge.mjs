import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { NativeSessionBridge } from '../bundle/lib/native-bridge.js'

const home = mkdtempSync(join(tmpdir(), 'paperead-native-spool-'))
const id = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let status = 503
const recorded = []
const server = createServer(async (req,res) => {
  assert.equal(req.headers['x-internal-token'], 'synthetic-token')
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  res.setHeader('content-type','application/json')
  if (req.url.endsWith('/native/session')) return res.end(JSON.stringify({sessionId:id,projectId:'synthetic'}))
  if (status !== 200) { res.writeHead(status); return res.end('{}') }
  recorded.push(...body.events)
  return res.end(JSON.stringify({accepted:body.events.length}))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const opt = {home,apiBase:'http://127.0.0.1:'+server.address().port,token:'synthetic-token'}
const file = join(home,'paperead-native-spool',id+'.jsonl')
let bridge
try {
  assert.throws(()=>new NativeSessionBridge({...opt,apiBase:'https://example.com'}))
  bridge=new NativeSessionBridge(opt)
  bridge.close()
  await bridge.register(id,home,'startup')
  for (let seq=1;seq<=65;seq++) bridge.enqueue(id,{seq,at:1000+seq,type:'text.delta',text:'synthetic'})
  await bridge.flush()
  assert(existsSync(file),'queue survives unavailable API')
  bridge=new NativeSessionBridge(opt)
  bridge.close()
  status=200
  await bridge.flush()
  assert.equal(recorded.length,64)
  assert(existsSync(file),'tail survives batch acknowledgement')
  await bridge.flush()
  assert.equal(recorded.length,65)
  assert.equal(recorded[64].seq,65)
  assert(!existsSync(file))
  await bridge.register(id,home,'resume')
  bridge.enqueue(id,{seq:66,at:1066,type:'turn.end'})
  status=404
  await bridge.flush()
  assert(!existsSync(file))
  assert(!bridge.enrolled.has(id))
  bridge.enqueue(id,{seq:67,at:1067,type:'text.delta'})
  assert(!existsSync(file),'confirmed deleted sessions are not requeued')
  console.log('PASS restart retry, bounded batching, exact frame replay, deletion, remote-origin rejection')
} finally {
  bridge?.close()
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  // Only synthetic test data under our unique OS temp path.
  rmSync(home,{recursive:true,force:true})
}
