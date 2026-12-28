/** Opaque v2 envelope. Keys never leave paired devices except the short-lived QR. */
export const CLOUD_SYNC = 'https://paperead.cn/api/paperead/sync-v2'
export const CHUNK_SIZE = 4 * 1024 * 1024
export const MAX_FILE = 200 * 1024 * 1024
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('')
export const newSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n=>n.toString(16).padStart(2,'0')).join('')
export const textBytes = (value:string) => new TextEncoder().encode(value)
export const hex = (value:ArrayBuffer) => Array.from(new Uint8Array(value), n=>n.toString(16).padStart(2,'0')).join('')
const unhex = (value:string) => Uint8Array.from(value.match(/../g)??[], n=>parseInt(n,16))
export async function sha256(value:BufferSource):Promise<string>{return hex(await crypto.subtle.digest('SHA-256',value))}
export function base64(bytes:Uint8Array):string {let result='';for(let i=0;i<bytes.length;i+=16384)result+=String.fromCharCode(...bytes.subarray(i,i+16384));return btoa(result)}
export function fromBase64(value:string):Uint8Array{return Uint8Array.from(atob(value),c=>c.charCodeAt(0))}
export type SyncKind='doc'|'membership'|'folder'|'mark'|'progress'|'address'|'request'|'rtc'|'workspace'
export interface SyncOp {id:string;key:string;kind:SyncKind;clock:number;actor:string;base:string|null;value:unknown;deleted?:boolean;ephemeral?:boolean}
export interface WireEvent {id:string;tag:string;clock:number;actor:string;cipher:string;ephemeral:boolean;seq?:number}
export interface Credentials {group:string;device:string;verifier:string;key:string;admin:boolean;lan:string[];cloud:string}
const keys=new Map<string,Promise<CryptoKey>>()
function keyFor(secret:string,kind:'aes'|'hmac'):Promise<CryptoKey>{
 const k=kind+':'+secret
 let key=keys.get(k)
 if(!key){key=kind==='aes'?crypto.subtle.importKey('raw',unhex(secret),'AES-GCM',false,['encrypt','decrypt']):crypto.subtle.importKey('raw',unhex(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);keys.set(k,key)}
 return key
}
export async function mac(secret:string,value:string):Promise<string>{return hex(await crypto.subtle.sign('HMAC',await keyFor(secret,'hmac'),textBytes(value)))}
export async function seal(secret:string,aad:string,plain:BufferSource):Promise<Uint8Array>{
 const iv=crypto.getRandomValues(new Uint8Array(12))
 const bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:textBytes(aad)},await keyFor(secret,'aes'),plain))
 const result=new Uint8Array(iv.length+bytes.length);result.set(iv);result.set(bytes,iv.length);return result
}
export async function unseal(secret:string,aad:string,encrypted:Uint8Array):Promise<ArrayBuffer>{
 if(encrypted.length<29)throw new Error('密文不完整')
 return crypto.subtle.decrypt({name:'AES-GCM',iv:encrypted.slice(0,12),additionalData:textBytes(aad)},await keyFor(secret,'aes'),encrypted.slice(12))
}
export async function encodeEvent(credentials:Credentials,op:SyncOp):Promise<WireEvent>{
 const tag=await mac(credentials.key,'entity:'+op.key)
 const aad=[credentials.group,op.id,tag,op.clock,op.actor,op.ephemeral?'1':'0'].join(':')
 const cipher=base64(await seal(credentials.key,aad,textBytes(JSON.stringify(op))))
 if(cipher.length>256*1024)throw new Error('单条同步记录过大，请保留原件后重试')
 return {id:op.id,tag,clock:op.clock,actor:op.actor,cipher,ephemeral:!!op.ephemeral}
}
export async function decodeEvent(credentials:Credentials,wire:WireEvent):Promise<SyncOp>{
 const aad=[credentials.group,wire.id,wire.tag,wire.clock,wire.actor,wire.ephemeral?'1':'0'].join(':')
 const op=JSON.parse(new TextDecoder().decode(await unseal(credentials.key,aad,fromBase64(wire.cipher)))) as SyncOp
 if(op.id!==wire.id||op.actor!==wire.actor||op.clock!==wire.clock||!!op.ephemeral!==wire.ephemeral||await mac(credentials.key,'entity:'+op.key)!==wire.tag)throw new Error('同步记录验证失败')
 return op
}
export class SyncHttpError extends Error{constructor(public status:number,message:string){super(message)}}
/** Never send credentials as URL parameters or LAN plaintext bearer tokens. */
export class RelayClient{
 constructor(public base:string,public credentials:Credentials){}
 async request<T>(method:string,path:string,input?:unknown,opts:{timeout?:number;raw?:Uint8Array;binary?:boolean;invite?:{actor:string;verifier:string}}={}):Promise<T>{
  const body=opts.raw??(input===undefined?new Uint8Array():textBytes(JSON.stringify(input)))
  const actor=opts.invite?.actor??this.credentials.device, secret=opts.invite?.verifier??this.credentials.verifier
  const ts=String(Math.floor(Date.now()/1000)),nonce=newId(),hash=await sha256(new Uint8Array(body))
  const signature=await mac(secret,[method,path,this.credentials.group,actor,ts,nonce,hash].join('\n'))
  const headers:Record<string,string>={'X-Sync-Group':this.credentials.group,'X-Sync-Device':actor,'X-Sync-Time':ts,'X-Sync-Nonce':nonce,'X-Sync-Proof':signature}
  if(body.length)headers['Content-Type']=opts.raw?'application/octet-stream':'application/json'
  const res=await fetch(this.base.replace(/\/$/,'')+path,{method,headers,body:body.length?body as BodyInit:undefined,credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(opts.timeout??8000),redirect:'error'})
  if(!res.ok){const data=await res.json().catch(()=>null);throw new SyncHttpError(res.status,String(data?.error??'同步服务暂不可达'))}
  return (opts.binary?new Uint8Array(await res.arrayBuffer()):await res.json()) as T
 }
 health(){return fetch(this.base+'/health',{signal:AbortSignal.timeout(1300),cache:'no-store',credentials:'omit',redirect:'error'}).then(async r=>r.ok&&(await r.json()).protocol===2).catch(()=>false)}
 initialize(){return this.request('POST','/groups',{group:this.credentials.group,device:this.credentials.device,verifier:this.credentials.verifier})}
}
export function allowedLan(value:string):boolean{
 try{const u=new URL(value);if(u.protocol!=='http:'||u.port!=='8766'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)return false
 const h=u.hostname;return /^(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|[a-z0-9-]+\.local)$/i.test(h)
 }catch{return false}
}
export function compareOps(a:SyncOp,b:SyncOp):number{return a.clock-b.clock||a.actor.localeCompare(b.actor)||a.id.localeCompare(b.id)}
export function canApply(old:SyncOp|undefined,next:SyncOp){return !old||compareOps(next,old)>0}
