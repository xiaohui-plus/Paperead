/** File-only WebRTC transport. Signaling and chunks use the existing paired-device AES envelope.
 * No document bytes or connection data are sent to a third-party service as plaintext.
 */
import {CHUNK_SIZE, type RelayClient} from './syncV2Protocol'

export const RTC_GRACE_MS=16000
export const RTC_SIGNAL_TTL_MS=90000
export const RTC_MAX_SDP=96*1024
const FRAME_SIZE=16*1024
const HEADER_SIZE=13
const MAX_CIPHER=CHUNK_SIZE+28
const BUFFER_LIMIT=512*1024
const STUN:RTCIceServer={urls:'stun:paperead.cn:3478'}

export type DirectDescription={version:1;sdp:string}
export type DirectAnswer=DirectDescription&{transfer:string;target:string;source:string;expires:number}
export function validDescription(x:unknown):x is DirectDescription{
 const v=x as DirectDescription|undefined
 return !!v&&v.version===1&&typeof v.sdp==='string'&&v.sdp.length>0&&v.sdp.length<=RTC_MAX_SDP&&v.sdp.startsWith('v=0')
}
export async function directIce(client:RelayClient):Promise<RTCConfiguration>{
 try{
  const r=await client.request<{iceServers:RTCIceServer[];expiresAt?:number}>('GET','/ice',undefined,{timeout:1800})
  if(Array.isArray(r?.iceServers)&&r.iceServers.length<=8&&(!r.expiresAt||r.expiresAt>Date.now())){
   const servers=r.iceServers.filter(item=>{
    const urls=Array.isArray(item?.urls)?item.urls:[item?.urls]
    return urls.length>0&&urls.length<=8&&urls.every(url=>typeof url==='string'&&/^(stun|stuns|turn|turns):[^\s]{1,300}$/i.test(url))
      &&(!urls.some(url=>/^turns?:/i.test(url))||(typeof item.username==='string'&&typeof item.credential==='string'&&item.username.length<=512&&item.credential.length<=512))
   })
   return {iceServers:servers,iceTransportPolicy:'all'}
  }
 }catch{/* authenticated ICE configuration is optional */}
 return {iceServers:[STUN],iceTransportPolicy:'all'}
}
function delay(ms:number){return new Promise<void>(resolve=>setTimeout(resolve,ms))}
async function gather(pc:RTCPeerConnection){
 // Non-trickle: one encrypted SDP event per side. Never wait indefinitely for UDP.
 const until=Date.now()+2600
 while(pc.iceGatheringState!=='complete'&&pc.signalingState!=='closed'&&Date.now()<until)await delay(80)
 const sdp=pc.localDescription?.sdp
 if(!validDescription({version:1,sdp}))throw new Error('ICE description unavailable')
 return {version:1,sdp:sdp!} as DirectDescription
}
export class DirectSession{
 private channel:RTCDataChannel|null=null
 private closed=false
 private answerSet=false
 private pending=new Map<number,(ok:boolean)=>void>()
 private inbound:{index:number;bytes:Uint8Array;next:number}|null=null
 private receiveBusy=false
 private nextIndex:number
 readonly createdAt=Date.now()
 constructor(private pc:RTCPeerConnection, private receiving:boolean, start:number, private onChunk?:(index:number,encrypted:Uint8Array)=>Promise<void>){
  this.nextIndex=start
  pc.addEventListener('connectionstatechange',()=>{
   if(['failed','closed','disconnected'].includes(pc.connectionState))this.close()
  })
  if(receiving)this.bind(pc.createDataChannel('paperead-sync-v2-file',{ordered:true}))
  else pc.addEventListener('datachannel',e=>{if(this.channel||e.channel.label!=='paperead-sync-v2-file'){e.channel.close();return}this.bind(e.channel)})
 }
 get ready(){return !this.closed&&this.channel?.readyState==='open'}
 get failed(){return this.closed}
 async offer(){await this.pc.setLocalDescription(await this.pc.createOffer());return gather(this.pc)}
 async answer(offer:DirectDescription){
  if(!validDescription(offer)||this.receiving)throw new Error('Invalid offer')
  await this.pc.setRemoteDescription({type:'offer',sdp:offer.sdp})
  await this.pc.setLocalDescription(await this.pc.createAnswer());return gather(this.pc)
 }
 async acceptAnswer(answer:DirectDescription){
  if(this.closed||!this.receiving||this.answerSet||!validDescription(answer))return
  this.answerSet=true
  try{await this.pc.setRemoteDescription({type:'answer',sdp:answer.sdp})}catch{this.close()}
 }
 private bind(channel:RTCDataChannel){
  this.channel=channel;channel.binaryType='arraybuffer';channel.bufferedAmountLowThreshold=BUFFER_LIMIT/2
  channel.addEventListener('close',()=>this.close());channel.addEventListener('error',()=>this.close())
  channel.addEventListener('message',e=>{void this.message(e.data).catch(()=>this.close())})
 }
 private async message(data:unknown){
  if(this.closed||!(data instanceof ArrayBuffer))throw new Error('Invalid RTC frame')
  const bytes=new Uint8Array(data),v=new DataView(data)
  if(!this.receiving){
   if(bytes.length!==5||bytes[0]!==2)throw new Error('Invalid RTC ACK')
   const index=v.getUint32(1),resolve=this.pending.get(index)
   if(!resolve)throw new Error('Unexpected RTC ACK')
   this.pending.delete(index);resolve(true);return
  }
  if(this.receiveBusy||bytes.length<=HEADER_SIZE||bytes.length>FRAME_SIZE||bytes[0]!==1)throw new Error('Invalid RTC fragment')
  const index=v.getUint32(1),offset=v.getUint32(5),length=v.getUint32(9)
  if(index!==this.nextIndex||length<29||length>MAX_CIPHER||offset+bytes.length-HEADER_SIZE>length)throw new Error('Unexpected RTC chunk')
  if(!this.inbound){if(offset!==0)throw new Error('Missing RTC fragment');this.inbound={index,bytes:new Uint8Array(length),next:0}}
  const chunk=this.inbound
  if(chunk.index!==index||chunk.next!==offset||chunk.bytes.length!==length)throw new Error('Out-of-order RTC fragment')
  chunk.bytes.set(bytes.subarray(HEADER_SIZE),offset);chunk.next+=bytes.length-HEADER_SIZE
  if(chunk.next!==length)return
  this.inbound=null;this.receiveBusy=true
  try{
   if(!this.onChunk)throw new Error('Missing RTC receiver')
   await this.onChunk(index,chunk.bytes) // only ACK after verified durable write
   if(!this.ready)return
   this.nextIndex++
   const ack=new Uint8Array(5);ack[0]=2;new DataView(ack.buffer).setUint32(1,index)
   this.channel!.send(ack)
  }finally{this.receiveBusy=false}
 }
 async sendChunk(index:number,encrypted:Uint8Array):Promise<boolean>{
  if(this.receiving||!this.ready||this.pending.size||encrypted.length<29||encrypted.length>MAX_CIPHER||index!==this.nextIndex)return false
  const channel=this.channel!,until=Date.now()+18000
  let timeout:ReturnType<typeof setTimeout>|undefined
  const ack=new Promise<boolean>(resolve=>{
   this.pending.set(index,resolve)
   timeout=setTimeout(()=>{this.pending.delete(index);resolve(false)},Math.max(0,until-Date.now()))
  })
  try{
   for(let offset=0;offset<encrypted.length;){
    while(this.ready&&channel.bufferedAmount>BUFFER_LIMIT&&Date.now()<until)await delay(20)
    if(!this.ready||Date.now()>=until)throw new Error('RTC backpressure timeout')
    const count=Math.min(FRAME_SIZE-HEADER_SIZE,encrypted.length-offset)
    const frame=new Uint8Array(HEADER_SIZE+count),v=new DataView(frame.buffer)
    frame[0]=1;v.setUint32(1,index);v.setUint32(5,offset);v.setUint32(9,encrypted.length)
    frame.set(encrypted.subarray(offset,offset+count),HEADER_SIZE);channel.send(frame);offset+=count
   }
   if(await ack){this.nextIndex++;return true}
  }catch{/* recover via HTTPS using the same authenticated chunk */}
  finally{clearTimeout(timeout);this.pending.delete(index)}
  this.close();return false
 }
 close(){
  if(this.closed)return
  this.closed=true
  for(const resolve of this.pending.values())resolve(false)
  this.pending.clear();this.inbound=null
  try{this.channel?.close()}catch{}
  try{this.pc.close()}catch{}
 }
}
