/** Optional user-owned WebDAV object vault. The existing sync v2 group supplies
 * the AES key and document identity. Nutstore sees only encrypted chunks.
 * Application passwords are device-local; no password or plaintext PDF passes
 * through the Paperead public relay. */
import {isNativeMobileShell} from './mobile'
import {CHUNK_SIZE,MAX_FILE,base64,fromBase64,mac,seal,unseal,textBytes,type Credentials} from './syncV2Protocol'

export const NUTSTORE_STATUS='paperead:nutstore-status'
type Config={account:string;password:string;group:string;upload:boolean}
export type NutstoreStatus={configured:boolean;account:string;group:string;upload:boolean;busy:boolean;total:number;ready:number;current:string;percent:number;message:string;error?:string}
export type VaultDoc={id:string;title:string;hash:string;size:number}
type Checkpoint={next:number;ready:boolean;checkedAt:number}
type Reply={status:number;body:string}
type Method='PROPFIND'|'MKCOL'|'GET'|'PUT'
let config:Config|null=null,initializing:Promise<void>|null=null,uploading=false,downloads=0,generation=0
let status:NutstoreStatus={configured:false,account:'',group:'',upload:false,busy:false,total:0,ready:0,current:'',percent:0,message:'未连接'}
let checkpoints:Record<string,Checkpoint>={},checkpointsGroup=''
let retryAt=0,lastRequest=0,requestTimes:number[]=[]
let requestTail:Promise<unknown>=Promise.resolve()
const ROOT='Paperead-v1/'
const DAY=86400000
const validGroup=(s:string)=>/^[a-f0-9]{32}$/.test(s)
const validHash=(s:string)=>/^[a-f0-9]{64}$/.test(s)
function publish(patch:Partial<NutstoreStatus>={}){
 status={...status,...patch,configured:!!config,account:config?.account??'',group:config?.group??'',upload:!!config?.upload}
 window.dispatchEvent(new Event(NUTSTORE_STATUS))
}
export const nutstoreStatus=()=>status
function db():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-nutstore-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('private');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function get<T>(key:string):Promise<T|undefined>{const d=await db();try{return await new Promise((resolve,reject)=>{const r=d.transaction('private').objectStore('private').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}finally{d.close()}}
async function put(key:string,value:unknown){const d=await db();try{await new Promise<void>((resolve,reject)=>{const t=d.transaction('private','readwrite');t.objectStore('private').put(value,key);t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error)})}finally{d.close()}}
async function localKey(){let key=await get<CryptoKey>('local-device-key');if(!key){key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);await put('local-device-key',key)}return key}
async function saveConfig(value:Config){
 const key=await localKey(),iv=crypto.getRandomValues(new Uint8Array(12))
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:textBytes('paperead-nutstore-local-v1')},key,textBytes(JSON.stringify(value)))
 await put('config',{iv,cipher})
}
export async function startNutstore(){
 if(!initializing)initializing=(async()=>{
  try{
   const value=await get<{iv:Uint8Array;cipher:ArrayBuffer}>('config')
   if(value){const secret=await get<CryptoKey>('local-device-key');if(!secret)throw new Error('missing key')
    const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(value.iv),additionalData:textBytes('paperead-nutstore-local-v1')},secret,value.cipher)
    const parsed=JSON.parse(new TextDecoder().decode(decoded)) as Config
    if(validGroup(parsed.group)&&parsed.account&&parsed.password)config=parsed
   }
   if(config){checkpointsGroup=config.group;checkpoints=await get<Record<string,Checkpoint>>('progress:'+config.group)??{};publish({message:'已连接',ready:Object.values(checkpoints).filter(v=>v.ready).length})}
  }catch{config=null;publish({message:'请重新连接坚果云',error:'本机连接信息不可读取'})}
 })()
 return initializing
}
export async function nutstoreAvailable(group:string){await startNutstore();return config?.group===group}
class DavError extends Error{constructor(readonly code:number,message:string){super(message)}}
function statusError(code:number){
 if(code===401||code===403)return '坚果云授权失败，请检查账号与第三方应用密码'
 if(code===429)return '坚果云请求较多，稍后自动重试'
 if(code===507||code===413)return '坚果云空间或上传额度不足'
 if(code===423)return '云端文件正在使用，稍后重试'
 return '坚果云暂时不可用，稍后重试'
}
function safeError(e:unknown){return e instanceof DavError?e.message:'坚果云连接或文件校验失败'}
function pause(ms:number){return new Promise<void>(r=>window.setTimeout(r,ms))}
async function request(c:Config,method:Method,path:string,data?:Uint8Array,active?:()=>boolean):Promise<Reply>{
 const execute=async()=>{
  if(active&&!active())throw new Error('cancelled')
  const now=Date.now()
  if(now<retryAt)throw new DavError(429,statusError(429))
  requestTimes=requestTimes.filter(t=>t>now-1800000)
  // Keep a conservative per-device budget below the free account's published limit.
  if(requestTimes.length>=240){retryAt=requestTimes[0]+1800000;throw new DavError(429,statusError(429))}
  await pause(Math.max(0,lastRequest+300-Date.now()));if(active&&!active())throw new Error('cancelled');lastRequest=Date.now();requestTimes.push(lastRequest)
  const payload={method,path,account:c.account,password:c.password,body:data?base64(data):''}
  let result:Reply
  try{
   if(isNativeMobileShell()){
    const {invoke}=await import('@tauri-apps/api/core')
    result=await invoke<Reply>('nutstore_request',{request:payload})
   }else{
    const response=await fetch('/api/sync/v2/local/nutstore',{method:'POST',headers:{'Content-Type':'application/json','X-Paperead-Local-Action':'nutstore'},body:JSON.stringify(payload),cache:'no-store',signal:AbortSignal.timeout(55000)})
    if(!response.ok)throw new DavError(response.status,statusError(response.status))
    result=await response.json() as Reply
   }
  }catch(e){if(e instanceof DavError)throw e;throw new DavError(502,statusError(502))}
  if(result.status===429||result.status===503)retryAt=Date.now()+60000
  return result
 }
 const task=requestTail.catch(()=>undefined).then(execute);requestTail=task;return task
}
function expect(result:Reply,allowed:number[]){if(!allowed.includes(result.status))throw new DavError(result.status,statusError(result.status));return result}
async function verify(c:Config){expect(await request(c,'PROPFIND',''),[200,207])}
export async function connectNutstore(input:{account:string;password:string;upload:boolean},group:string){
 await startNutstore()
 const account=input.account.trim(),password=input.password.trim()
 if(!validGroup(group))throw new Error('请先启用设备同步')
 if(!account||!password||account.length>254||password.length>256||account.includes(':')||/[\u0000-\u001f\u007f]/.test(account+password))throw new Error('请输入坚果云账号和第三方应用密码')
 const next={account,password,group,upload:input.upload}
 retryAt=0
 try{await verify(next)}catch(e){throw new Error(safeError(e))}
 await saveConfig(next)
 const changed=config?.group!==group||config?.account!==account
 config=next;generation++
 if(changed){checkpointsGroup=group;checkpoints={};await put('progress:'+group,{})}
 publish({message:'已连接',error:undefined,total:0,ready:Object.values(checkpoints).filter(v=>v.ready).length,current:'',percent:0})
}
export async function setNutstoreUpload(upload:boolean){
 await startNutstore();if(!config)return
 const next={...config,upload};await saveConfig(next);config=next;generation++;publish({message:upload?'等待同步':'仅下载',error:undefined})
}
export async function disconnectNutstore(){
 await startNutstore();await put('config',null);config=null;generation++;retryAt=0;publish({message:'未连接',error:undefined,total:0,ready:0,current:'',percent:0,busy:false})
}
export async function checkNutstoreAgain(){
 await startNutstore();if(!config)return
 retryAt=0
 try{
  await verify(config)
  for(const cp of Object.values(checkpoints))cp.checkedAt=0
  await put('progress:'+config.group,checkpoints);publish({message:'连接正常，等待同步',error:undefined})
 }catch(e){publish({error:safeError(e),message:'连接待重试'});throw new Error(safeError(e))}
}
const sizeOK=(d:VaultDoc)=>validHash(d.hash)&&Number.isSafeInteger(d.size)&&d.size>0&&d.size<=MAX_FILE
const objectId=(key:string,hash:string)=>mac(key,'nutstore-original-v1:'+hash)
const prefix=(group:string,object:string)=>ROOT+group+'/'+object+'/'
const aad=(group:string,object:string,part:string)=>'paperead-nutstore-v1:'+group+':'+object+':'+part
const partName=(i:number)=>'part'+String(i).padStart(3,'0')+'.bin'
async function manifest(c:Config,credentials:Credentials,d:VaultDoc,object:string,active?:()=>boolean){
 const r=await request(c,'GET',prefix(c.group,object)+'manifest.bin',undefined,active)
 if(r.status===404)return false
 expect(r,[200])
 const value=JSON.parse(new TextDecoder().decode(await unseal(credentials.key,aad(c.group,object,'manifest'),fromBase64(r.body))))
 if(value?.version!==1||value.hash!==d.hash||value.size!==d.size||value.parts!==Math.ceil(d.size/CHUNK_SIZE))throw new Error('invalid manifest')
 return true
}
async function saveProgress(group:string){await put('progress:'+group,checkpoints)}
/** One bounded upload step, independent from the ordinary device-sync tick. */
export async function pumpNutstore(credentials:Credentials,docs:VaultDoc[],getChunk:(d:VaultDoc,index:number)=>Promise<ArrayBuffer|null>,isActive:()=>boolean=()=>true){
 await startNutstore()
 const c=config
 if(!c||c.group!==credentials.group||!c.upload||uploading||downloads||Date.now()<retryAt||!isActive())return
 const gen=generation,active=()=>gen===generation&&isActive()
 const candidates=docs.filter(sizeOK)
 if(checkpointsGroup!==c.group){checkpointsGroup=c.group;checkpoints=await get<Record<string,Checkpoint>>('progress:'+c.group)??{}}
 const count=()=>candidates.filter(d=>checkpoints[d.hash]?.ready).length
 const d=candidates.find(d=>!checkpoints[d.hash]?.ready)||candidates.find(d=>(checkpoints[d.hash]?.checkedAt??0)<Date.now()-DAY)
 publish({total:candidates.length,ready:count()})
 if(!d)return
 uploading=true
 try{
  const object=await objectId(credentials.key,d.hash),folder=prefix(c.group,object),total=Math.ceil(d.size/CHUNK_SIZE)
  let cp=checkpoints[d.hash]
  publish({busy:true,current:d.title,percent:cp?Math.floor(cp.next/total*100):0,message:'正在同步云端原件',error:undefined})
  if(!cp||cp.ready){
   if(await manifest(c,credentials,d,object,active)){
    if(!active())return
    checkpoints[d.hash]={next:total,ready:true,checkedAt:Date.now()};await saveProgress(c.group);publish({message:'云端原件已就绪',percent:100});return
   }
   cp={next:0,ready:false,checkedAt:0}
   // No PROPFIND depth 1 or directory enumeration: direct known paths avoid paging limits.
   for(const path of [ROOT,ROOT+c.group+'/',folder]){if(!active())return;expect(await request(c,'MKCOL',path,undefined,active),[201,200,405])}
   if(!active())return
   checkpoints[d.hash]=cp;await saveProgress(c.group)
  }
  if(!active()||downloads)return
  if(cp.next<total){
   const i=cp.next,plain=await getChunk(d,i)
   if(!plain||plain.byteLength!==Math.min(CHUNK_SIZE,d.size-i*CHUNK_SIZE))throw new Error('local file changed')
   const cipher=await seal(credentials.key,aad(c.group,object,partName(i)),plain)
   if(!active())return
   expect(await request(c,'PUT',folder+partName(i),cipher,active),[200,201,204])
   if(!active())return
   cp.next++;await saveProgress(c.group)
  }
  if(cp.next===total&&active()){
   const marker=await seal(credentials.key,aad(c.group,object,'manifest'),textBytes(JSON.stringify({version:1,hash:d.hash,size:d.size,parts:total})))
   expect(await request(c,'PUT',folder+'manifest.bin',marker,active),[200,201,204])
   if(!active())return
   cp.ready=true;cp.checkedAt=Date.now();await saveProgress(c.group)
  }
  publish({percent:Math.floor(cp.next/total*100),ready:count(),message:cp.ready?'云端原件已就绪':'等待继续同步'})
 }catch(e){if(active()){retryAt=Math.max(retryAt,Date.now()+30000);publish({error:safeError(e),message:'云端同步待重试'})}}
 finally{uploading=false;publish({busy:downloads>0,...(active()?{ready:count()}: {})})}
}
/** Read only a completed, authenticated object. Partial uploads are invisible.
 * A successful chunk is handed to the ordinary resumable download store. */
export async function downloadNutstore(credentials:Credentials,d:VaultDoc,start:number,onChunk:(index:number,plain:ArrayBuffer)=>Promise<void>,isActive:()=>boolean=()=>true):Promise<boolean>{
 await startNutstore()
 const c=config
 if(!c||c.group!==credentials.group||!sizeOK(d))return false
 const gen=generation,active=()=>gen===generation&&isActive()
 downloads++;publish({busy:true,current:d.title,message:'正在从坚果云下载',error:undefined})
 try{
  const object=await objectId(credentials.key,d.hash),folder=prefix(c.group,object)
  if(!await manifest(c,credentials,d,object,active)){if(active())publish({message:'云端尚未保存此文献'});return false}
  const total=Math.ceil(d.size/CHUNK_SIZE)
  for(let i=start;i<total;i++){
   if(!active())return false
   const r=expect(await request(c,'GET',folder+partName(i),undefined,active),[200])
   const plain=await unseal(credentials.key,aad(c.group,object,partName(i)),fromBase64(r.body))
   if(plain.byteLength!==Math.min(CHUNK_SIZE,d.size-i*CHUNK_SIZE))throw new Error('invalid chunk')
   if(!active())return false
   await onChunk(i,plain);publish({percent:Math.floor((i+1)/total*100)})
  }
  publish({message:'云端原件已下载',percent:100});return true
 }catch(e){if(active())publish({error:safeError(e),message:'云端下载待重试'});return false}
 finally{downloads--;publish({busy:uploading||downloads>0})}
}