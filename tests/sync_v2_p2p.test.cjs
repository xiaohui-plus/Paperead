const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path')
const ts=require('../web/node_modules/typescript')
function load(name,dependencies={}){
 const filename=path.resolve(__dirname,'../web/src/lib/'+name+'.ts')
 const compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const m={exports:{}};new Function('module','exports','require',compiled)(m,m.exports,id=>dependencies[id]??require(id));return m.exports
}
const protocol=load('syncV2Protocol'),p2p=load('syncV2P2P',{'./syncV2Protocol':protocol})
const {DirectSession,directIce,validDescription}=p2p
const wait=ms=>new Promise(r=>setTimeout(r,ms))
class Channel extends EventTarget{
 label='paperead-sync-v2-file';readyState='open';bufferedAmount=0;frames=[]
 send(bytes){
  if(this.readyState!=='open')throw Error('closed')
  this.frames.push(bytes.byteLength)
  const data=new Uint8Array(bytes).slice().buffer
  queueMicrotask(()=>{if(this.peer.readyState==='open')this.peer.dispatchEvent(new MessageEvent('message',{data}))})
 }
 close(){if(this.readyState==='closed')return;this.readyState='closed';this.dispatchEvent(new Event('close'));this.peer?.close()}
}
class Peer extends EventTarget{
 connectionState='connected';iceGatheringState='complete';signalingState='stable'
 createDataChannel(){const a=new Channel(),b=new Channel();a.peer=b;b.peer=a;this.channel=a;this.remote.channel=b
  queueMicrotask(()=>{const e=new Event('datachannel');e.channel=b;this.remote.dispatchEvent(e)})
  return a
 }
 async createOffer(){return {type:'offer',sdp:'v=0\r\nmock offer'}}
 async createAnswer(){return {type:'answer',sdp:'v=0\r\nmock answer'}}
 async setLocalDescription(d){this.localDescription=d}
 async setRemoteDescription(d){this.remoteDescription=d}
 close(){if(this.signalingState==='closed')return;this.signalingState='closed';this.connectionState='closed';this.channel?.close();this.dispatchEvent(new Event('connectionstatechange'))}
}
async function pair(receive,start=0){
 const a=new Peer(),b=new Peer();a.remote=b;b.remote=a
 const sender=new DirectSession(b,false,start)
 const receiver=new DirectSession(a,true,start,receive)
 const offer=await receiver.offer(),answer=await sender.answer(offer)
 await receiver.acceptAnswer(answer);await receiver.acceptAnswer(answer);await wait(0)
 assert(receiver.ready&&sender.ready);return {sender,receiver,a,b}
}
test('offer/answer are bounded, ICE config acquired only via authenticated relay and expiry fallback',async()=>{
 assert(validDescription({version:1,sdp:'v=0\r\n'}))
 assert(!validDescription({version:2,sdp:'v=0\r\n'}))
 assert(!validDescription({version:1,sdp:'v=0'+ 'x'.repeat(100000)}))
 const c={request:async(method,route,_body,options)=>{assert.equal(method,'GET');assert.equal(route,'/ice');assert.equal(options.timeout,1800);return {iceServers:[{urls:'stun:paperead.cn:3478'},{urls:'turn:paperead.cn:3478',username:'123:device',credential:'temp'}],expiresAt:Date.now()+1000}}}
 assert.equal((await directIce(c)).iceServers.length,2)
 assert.deepEqual((await directIce({request:async()=>{throw Error('unavailable')}})).iceServers,[{urls:'stun:paperead.cn:3478'}])
 assert.deepEqual((await directIce({request:async()=>({iceServers:[{urls:'stun:bad'}],expiresAt:Date.now()-1})})).iceServers,[{urls:'stun:paperead.cn:3478'}])
})
test('4 MiB authenticated chunk splits into bounded frames, backpressure and durable ACK',async()=>{
 let unblock, entered=false
 const gate=new Promise(r=>{unblock=r})
 const key=protocol.newSecret(),raw=new Uint8Array(protocol.CHUNK_SIZE)
 raw.fill(23)
 const aad='g:d:h:7',encrypted=await protocol.seal(key,aad,raw)
 const {sender,receiver,b}=await pair(async(index,received)=>{
  assert.equal(index,7);assert.deepEqual(new Uint8Array(await protocol.unseal(key,aad,received)),raw)
  entered=true;await gate
 },7)
 try{
  b.channel.bufferedAmount=700000
  let completed=false
  const sent=sender.sendChunk(7,encrypted).then(ok=>{completed=true;return ok})
  await wait(30);assert.equal(b.channel.frames.length,0)
  b.channel.bufferedAmount=0
  for(let i=0;!entered&&i<100;i++)await wait(5)
  assert(entered);assert(!completed)
  assert(b.channel.frames.length>250)
  assert(Math.max(...b.channel.frames)<=16*1024)
  unblock();assert(await sent)
 }finally{sender.close();receiver.close()}
})
test('receiver authentication failure rejects chunk and sender can fall back',async()=>{
 const {sender,receiver}=await pair(async()=>{throw Error('bad ciphertext')},4)
 assert.equal(await sender.sendChunk(4,new Uint8Array(80)),false)
 assert(sender.failed);assert(receiver.failed)
})
test('disconnect before durable acknowledgment never reports success; resume at first missing index',async()=>{
 let done
 const {sender,receiver}=await pair(()=>new Promise(r=>{done=r}),5)
 const pending=sender.sendChunk(5,new Uint8Array(64))
 for(let i=0;!done&&i<100;i++)await wait(1)
 assert(done);receiver.close();assert.equal(await pending,false)
 done()
 const received=[]
 const fresh=await pair(async(i)=>{received.push(i)},5)
 assert(await fresh.sender.sendChunk(5,new Uint8Array(64)))
 assert(await fresh.sender.sendChunk(6,new Uint8Array(64)))
 assert.deepEqual(received,[5,6]);fresh.sender.close();fresh.receiver.close()
})
test('incorrect frame offset aborts without materializing data, and independent transfers avoid glare',async()=>{
 let wrote=false
 const bad=await pair(async()=>{wrote=true})
 const frame=new Uint8Array(20);frame[0]=1
 const v=new DataView(frame.buffer);v.setUint32(5,9);v.setUint32(9,40)
 bad.b.channel.send(frame);await wait(5)
 assert(bad.receiver.failed&&!wrote)
 const seen=[]
 const [a,b]=await Promise.all([pair(async()=>{seen.push('a')}),pair(async()=>{seen.push('b')})])
 assert.deepEqual(await Promise.all([a.sender.sendChunk(0,new Uint8Array(32)),b.sender.sendChunk(0,new Uint8Array(32))]),[true,true])
 assert.deepEqual(seen.sort(),['a','b']);a.sender.close();b.sender.close()
})
