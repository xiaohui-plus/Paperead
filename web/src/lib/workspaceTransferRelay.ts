/** Existing sync-v2 opaque relay, purpose-separated workspace package chunks.
 * No new endpoint, raw file, persistent server content, or default auto-upload.
 */
import { CHUNK_SIZE, encodeEvent, newId, seal, sha256, unseal, type Credentials, type RelayClient, type SyncOp } from './syncV2Protocol'
import { MAX_WORKSPACE_PACKAGE } from './workspaceTransferCrypto'

export const WORKSPACE_OFFER_TTL = 23 * 60 * 60 * 1000
export const WORKSPACE_OFFER_LIMIT = 32
export interface WorkspaceOffer {
  transfer: string; source: string; target: string; size: number; hash: string; parts: number; expires: number
}
const id = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z0-9_-]{16,80}$/.test(x) && !['constructor','prototype','__proto__'].includes(x)
const path = (o: WorkspaceOffer, part: number) => '/chunks/'+o.target+'/'+o.transfer+'/'+part
const aad = (credentials: Credentials, o: WorkspaceOffer, part: number) =>
  ['workspace-relay-v1', credentials.group, o.transfer, o.source, o.target, o.hash, part].join(':')

export function validWorkspaceOffer(op: SyncOp, credentials: Credentials, now = Date.now()): op is SyncOp & {value: WorkspaceOffer} {
  const o = op.value as WorkspaceOffer
  return op.kind === 'workspace' && op.ephemeral === true && !op.deleted && !!o && id(op.id) && Number.isSafeInteger(op.clock) && op.clock>=0 &&
    id(o.transfer) && id(o.source) && id(o.target) && o.target === credentials.device &&
    o.source === op.actor && o.source !== o.target && op.key === 'workspace:'+o.transfer+':'+o.target &&
    Number.isSafeInteger(o.size) && o.size > 0 && o.size <= MAX_WORKSPACE_PACKAGE &&
    typeof o.hash==='string' && /^[a-f0-9]{64}$/.test(o.hash) && Number.isSafeInteger(o.parts) && o.parts === Math.ceil(o.size/CHUNK_SIZE) &&
    Number.isSafeInteger(o.expires) && o.expires > now && o.expires <= now + WORKSPACE_OFFER_TTL + 120000
}

export async function uploadWorkspacePackage(client: RelayClient, packet: Uint8Array, target: string, clock: number,
  active: () => boolean): Promise<WorkspaceOffer> {
  if (!id(target) || target === client.credentials.device || !packet.length || packet.length > MAX_WORKSPACE_PACKAGE ||
    !Number.isSafeInteger(clock) || clock < 0 || !active()) throw new Error('工作区传输目标或文件无效')
  const o: WorkspaceOffer = {transfer:newId(), source:client.credentials.device, target,
    size:packet.length, hash:await sha256(new Uint8Array(packet)), parts:Math.ceil(packet.length/CHUNK_SIZE),
    expires:Date.now()+WORKSPACE_OFFER_TTL}
  for(let i=0;i<o.parts;i++){
    if(!active())throw new Error('工作区传输已取消')
    const encrypted=await seal(client.credentials.key,aad(client.credentials,o,i),new Uint8Array(packet.slice(i*CHUNK_SIZE,(i+1)*CHUNK_SIZE)))
    await client.request('PUT',path(o,i),undefined,{raw:encrypted,timeout:30000})
  }
  if(!active())throw new Error('工作区传输已取消')
  const op:SyncOp={id:newId(),key:'workspace:'+o.transfer+':'+o.target,kind:'workspace',clock,actor:o.source,
    base:null,ephemeral:true,value:o}
  const wire=await encodeEvent(client.credentials,op)
  const result=await client.request<{accepted:string[]}>('POST','/events',{events:[wire]},{timeout:30000})
  if(!result.accepted.includes(op.id))throw new Error('服务器未确认传输通知')
  return o
}

/** Verify the entire encrypted package before allowing any relay receipt. */
export async function fetchWorkspacePackage(client: RelayClient, o: WorkspaceOffer, active: ()=>boolean): Promise<Uint8Array<ArrayBuffer>> {
  const fake:SyncOp={id:o.transfer,key:'workspace:'+o.transfer+':'+o.target,kind:'workspace',clock:0,actor:o.source,base:null,ephemeral:true,value:o}
  if(!validWorkspaceOffer(fake,client.credentials)||!active())throw new Error('工作区传输已过期或不可用')
  const packet=new Uint8Array(o.size)
  for(let i=0;i<o.parts;i++){
    if(!active()||o.expires<=Date.now())throw new Error('工作区传输已取消')
    const encrypted=await client.request<Uint8Array>('GET',path(o,i),undefined,{binary:true,timeout:30000})
    const plain=await unseal(client.credentials.key,aad(client.credentials,o,i),encrypted)
    if(plain.byteLength!==Math.min(CHUNK_SIZE,o.size-i*CHUNK_SIZE))throw new Error('工作区传输分块长度无效')
    packet.set(new Uint8Array(plain),i*CHUNK_SIZE)
  }
  if(await sha256(packet)!==o.hash)throw new Error('工作区传输校验失败')
  return packet
}

/** Caller must durably persist the verified encrypted package BEFORE this. */
export async function acknowledgeWorkspacePackage(client: RelayClient,o: WorkspaceOffer,active:()=>boolean){
  if(o.target!==client.credentials.device)throw new Error('工作区传输接收设备不匹配')
  for(let i=0;i<o.parts;i++){
    if(!active())return
    try{await client.request('DELETE',path(o,i),undefined,{timeout:15000})}catch{/* Expired or acknowledged already; relay TTL bounds abandoned chunks. */}
  }
}
