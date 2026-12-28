/** Optional user-owned WebDAV object vault. The optional legacy sync v2 group supplies
 * the AES key and document identity. Nutstore sees only encrypted chunks.
 * Independent account mode stores ordinary originals in the user account.
 * Application passwords are device-local; no password or plaintext PDF passes
 * through the Paperead public relay. */
import {isNativeMobileShell} from './mobile'
import {CHUNK_SIZE,MAX_FILE,base64,fromBase64,mac,seal,unseal,textBytes,sha256,type Credentials} from './syncV2Protocol'

export const NUTSTORE_STATUS='paperead:nutstore-status'
type Config={account:string;password:string;group:string;upload:boolean}
export type NutstoreStatus={configured:boolean;account:string;group:string;upload:boolean;busy:boolean;total:number;ready:number;current:string;percent:number;message:string;error?:string}
export type VaultDoc={id:string;title:string;hash:string;size:number}
type Checkpoint={next:number;ready:boolean;checkedAt:number}
type Reply={status:number;body:string;range?:string|null}
type Method='PROPFIND'|'MKCOL'|'GET'|'PUT'|'LIST'|'READ'|'CREATE_LIBRARY'|'PUBLISH'
type BrowseArgs={segments:string[];offset?:number;length?:number;ifMatch?:string}
let config:Config|null=null,initializing:Promise<void>|null=null,uploading=false,downloads=0,generation=0
let status:NutstoreStatus={configured:false,account:'',group:'',upload:false,busy:false,total:0,ready:0,current:'',percent:0,message:'未连接'}
let checkpoints:Record<string,Checkpoint>={},checkpointsGroup='',selectedHashes=new Set<string>()
let retryAt=0,lastRequest=0,requestTimes:number[]=[]
let requestTail:Promise<unknown>=Promise.resolve()
const ROOT='Paperead-v1/'
export const NUTSTORE_ACCOUNT_FOLDER='Paperead Library'
export const NUTSTORE_UPLOAD_LIMIT=32*1024*1024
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
    if((parsed.group===''||validGroup(parsed.group))&&parsed.account&&parsed.password)config=parsed.group?parsed:{...parsed,upload:false}
   }
   if(config?.group){checkpointsGroup=config.group;checkpoints=await get<Record<string,Checkpoint>>('progress:'+config.group)??{};selectedHashes=new Set(await get<string[]>('selected:'+config.group)??[]);publish({message:'已连接',ready:Object.values(checkpoints).filter(v=>v.ready).length})}else if(config)publish({message:'\u5df2\u8fde\u63a5'})
  }catch{config=null;publish({message:'请重新连接坚果云',error:'本机连接信息不可读取'})}
 })()
 return initializing
}
export async function nutstoreAvailable(group:string){await startNutstore();return validGroup(group)&&config?.group===group}
class DavError extends Error{constructor(readonly code:number,message:string){super(message)}}
function statusError(code:number){
 if(code===401||code===403)return '坚果云授权失败，请检查账号与第三方应用密码'
 if(code===429)return '坚果云请求较多，稍后自动重试'
 if(code===507||code===413)return '坚果云空间或上传额度不足'
 if(code===412)return '网盘文件已更新，请刷新目录后重试'
 if(code===423)return '云端文件正在使用，稍后重试'
 return '坚果云暂时不可用，稍后重试'
}
function safeError(e:unknown){return e instanceof DavError?e.message:'坚果云连接或文件校验失败'}
function pause(ms:number){return new Promise<void>(r=>window.setTimeout(r,ms))}
async function request(c:Config,method:Method,path:string,data?:Uint8Array,active?:()=>boolean,browse?:BrowseArgs):Promise<Reply>{
 const execute=async()=>{
  if(active&&!active())throw new Error('cancelled')
  const now=Date.now()
  if(now<retryAt)throw new DavError(429,statusError(429))
  requestTimes=requestTimes.filter(t=>t>now-1800000)
  // Keep a conservative per-device budget below the free account's published limit.
  if(requestTimes.length>=240){retryAt=requestTimes[0]+1800000;throw new DavError(429,statusError(429))}
  await pause(Math.max(0,lastRequest+300-Date.now()));if(active&&!active())throw new Error('cancelled');lastRequest=Date.now();requestTimes.push(lastRequest)
  const payload={method,path,account:c.account,password:c.password,body:data?base64(data):'',...browse}
  let result:Reply
  try{
   if(isNativeMobileShell()){
    const {invoke}=await import('@tauri-apps/api/core')
    result=await invoke<Reply>('nutstore_request',{request:payload})
   }else{
    const response=await fetch('/api/sync/v2/local/nutstore',{method:'POST',headers:{'Content-Type':'application/json','X-Paperead-Local-Action':'nutstore'},body:JSON.stringify(payload),cache:'no-store',signal:AbortSignal.timeout(method==='PUBLISH'?180000:55000)})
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
export async function connectNutstore(input:{account:string;password:string;upload:boolean},group:string=''){
 await startNutstore()
 const account=input.account.trim(),password=input.password.trim()
 if(group&&!validGroup(group))throw new Error('请先启用设备同步')
 if(!account||!password||account.length>254||password.length>256||account.includes(':')||/[\u0000-\u001f\u007f]/.test(account+password))throw new Error('请输入坚果云账号和第三方应用密码')
 const next={account,password,group,upload:!!group&&input.upload}
 retryAt=0
 try{await verify(next)}catch(e){throw new Error(safeError(e))}
 await saveConfig(next)
 const changed=config?.group!==group||config?.account!==account
 config=next;generation++
 if(changed){checkpointsGroup=group;checkpoints={};selectedHashes=new Set();if(group){await put('progress:'+group,{});await put('selected:'+group,[])}}
 publish({message:'已连接',error:undefined,total:0,ready:Object.values(checkpoints).filter(v=>v.ready).length,current:'',percent:0})
}
export async function setNutstoreUpload(upload:boolean){
 await startNutstore();if(!config?.group)return
 const next={...config,upload};await saveConfig(next);config=next;generation++;publish({message:upload?'等待同步':'仅下载',error:undefined})
}
export async function disconnectNutstore(){
 await startNutstore();const previous=config;await put('config',null);if(previous?.group)await put('selected:'+previous.group,[]);selectedHashes=new Set();config=null;generation++;retryAt=0;publish({message:'未连接',error:undefined,total:0,ready:0,current:'',percent:0,busy:false})
}
export function nutstoreHashReady(group:string,hash:string){return validGroup(group)&&checkpointsGroup===group&&!!checkpoints[hash]?.ready}
export function nutstoreHashQueued(group:string,hash:string){return validGroup(group)&&config?.group===group&&selectedHashes.has(hash)&&!checkpoints[hash]?.ready}
export async function queueNutstoreHashes(group:string,hashes:string[]){
 await startNutstore()
 if(!config||!validGroup(group)||config.group!==group)throw new Error('请先连接当前文献库的坚果云')
 for(const hash of hashes)if(validHash(hash))selectedHashes.add(hash)
 await put('selected:'+group,Array.from(selectedHashes))
 publish({message:'已加入云端上传队列',error:undefined})
}
export async function checkNutstoreAgain(){
 await startNutstore();if(!config)return
 retryAt=0
 try{
  await verify(config)
  for(const cp of Object.values(checkpoints))cp.checkedAt=0
  if(config.group)await put('progress:'+config.group,checkpoints);publish({message:'连接正常，等待同步',error:undefined})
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
 if(!c||c.group!==credentials.group||(!c.upload&&!selectedHashes.size)||uploading||downloads||Date.now()<retryAt||!isActive())return
 const gen=generation,active=()=>gen===generation&&isActive()
 const candidates=docs.filter(d=>sizeOK(d)&&(c.upload||selectedHashes.has(d.hash)))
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

export interface NutstoreEntry{segments:string[];name:string;folder:boolean;size:number;modified:string;readable:boolean;etag?:string}
const DAV_URL='https://dav.jianguoyun.com/dav/'
function safeSegment(value:string){return !!value&&value!=='..'&&value!=='.'&&!/[\/\\\u0000-\u001f\u007f]/.test(value)&&!/%[0-9a-f]{2}/i.test(value)&&textBytes(value).length<=255}
function parseDavHref(href:string,parent:string[]):string[]|null{
 try{
  const url=new URL(href,DAV_URL)
  if(url.origin!=='https://dav.jianguoyun.com'||url.username||url.password||url.search||url.hash||!url.pathname.startsWith('/dav/'))return null
  const parts=url.pathname.slice(5).replace(/\/$/,'').split('/').filter(Boolean).map(decodeURIComponent)
  if(parts.length!==parent.length+1||!parts.every(safeSegment)||parts[0]?.toLowerCase()==='paperead-v1'||parent.some((segment,i)=>segment!==parts[i]))return null
  return parts
 }catch{return null}
}
export function decodeNutstoreListing(xml:string,parent:string[]):{entries:NutstoreEntry[];limited:boolean}{
 if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('网盘列表格式不受支持')
 const doc=new DOMParser().parseFromString(xml,'application/xml')
 if(doc.querySelector('parsererror'))throw new Error('网盘列表读取失败')
 const responses=Array.from(doc.getElementsByTagNameNS('DAV:','response'))
 const entries:NutstoreEntry[]=[]
 const text=(node:Element,key:string)=>node.getElementsByTagNameNS('DAV:',key)[0]?.textContent??''
 for(const item of responses){
  const seg=parseDavHref(text(item,'href'),parent);if(!seg)continue
  const propstats=Array.from(item.getElementsByTagNameNS('DAV:','propstat'))
  const prop=propstats.find(p=>/\s200(?:\s|$)/.test(text(p,'status')));if(!prop)continue
  const folder=prop.getElementsByTagNameNS('DAV:','collection').length>0
  const name=seg[seg.length-1],size=Number(text(prop,'getcontentlength'))||0
  const readable=!folder&&/\.(pdf|md|markdown)$/i.test(name)&&Number.isSafeInteger(size)&&size>0&&size<=MAX_FILE
  const etag=text(prop,'getetag').trim()
  entries.push({segments:seg,name,folder,size,modified:text(prop,'getlastmodified'),readable,...(etag.length<=256&&/^"[^"\r\n]+"$/.test(etag)?{etag}:{})})
 }
 entries.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}))
 return {entries,limited:responses.length>=750}
}
export async function listNutstoreFiles(segments:string[]){
 await startNutstore();const c=config;if(!c)throw new Error('请先连接坚果云')
 if(!segments.every(safeSegment)||segments[0]?.toLowerCase()==='paperead-v1')throw new Error('无效的网盘目录')
 const gen=generation,active=()=>gen===generation
 const reply=await request(c,'LIST','',undefined,active,{segments})
 if(active()&&reply.status===404&&segments.length===1&&segments[0]===NUTSTORE_ACCOUNT_FOLDER)return {entries:[],limited:false}
 const result=expect(reply,[207])
 if(!active())throw new Error('坚果云已断开连接')
 return decodeNutstoreListing(new TextDecoder().decode(fromBase64(result.body)),segments)
}
export async function readNutstoreFile(entry:NutstoreEntry,onProgress:(done:number,total:number)=>void=()=>undefined,isActive:()=>boolean=()=>true):Promise<Blob>{
 await startNutstore();const c=config;if(!c)throw new Error('请先连接坚果云')
 if(!entry.readable||entry.folder||!entry.segments.every(safeSegment)||entry.segments[0]?.toLowerCase()==='paperead-v1'||!entry.name.match(/\.(pdf|md|markdown)$/i)||!Number.isSafeInteger(entry.size)||entry.size<=0||entry.size>MAX_FILE)throw new Error('该文件暂不支持预览')
 const gen=generation,active=()=>gen===generation&&isActive()
 const pieces:Blob[]=[];let offset=0
 downloads++
 try{
  while(offset<entry.size){
   if(!active())throw new Error('读取已取消')
   const length=Math.min(CHUNK_SIZE,entry.size-offset)
   const reply=expect(await request(c,'READ','',undefined,active,{segments:entry.segments,offset,length,ifMatch:entry.etag}),[200,206])
   if(!active())throw new Error('读取已取消')
   const data=fromBase64(reply.body)
   if(reply.status===200){
    if(offset!==0||data.byteLength!==entry.size)throw new Error('坚果云未返回完整文件或不支持分段读取')
   }else{
    const range=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(reply.range??'')
    if(!range||Number(range[1])!==offset||Number(range[2])!==offset+data.byteLength-1||Number(range[3])!==entry.size||data.byteLength!==length)throw new Error('网盘文件在读取期间发生变化，请刷新后重试')
   }
   if(!data.byteLength)throw new Error('网盘文件读取不完整')
   pieces.push(new Blob([new Uint8Array(data)]));offset+=data.byteLength;onProgress(offset,entry.size)
  }
  const pdf=/\.pdf$/i.test(entry.name),blob=new Blob(pieces,{type:pdf?'application/pdf':'text/markdown'})
  if(pdf&&!new TextDecoder().decode(await blob.slice(0,1024).arrayBuffer()).includes('%PDF-'))throw new Error('该文件不是有效 PDF')
  return blob
 }finally{downloads--}
}

/** Account-authorized raw original: no device pairing, no Paperead server/relay.
 * The account owns the ordinary file; a content suffix + conditional PUT protects existing files. */
export async function uploadNutstoreOriginal(filename:string,blob:Blob,isActive:()=>boolean=()=>true){
 await startNutstore();const c=config
 if(!c||c.group)throw new Error('\u8bf7\u8fde\u63a5\u575a\u679c\u4e91\u8d26\u53f7\u6a21\u5f0f')
 if(!blob.size||blob.size>NUTSTORE_UPLOAD_LIMIT||!/\.(pdf|md|markdown)$/i.test(filename))throw new Error('\u4ec5\u652f\u6301 32 MB \u5185 PDF / Markdown \u6587\u4ef6')
 const gen=generation,active=()=>gen===generation&&isActive()
 const bytes=await blob.arrayBuffer(),hash=await sha256(bytes)
 const ext=filename.match(/\.(pdf|md|markdown)$/i)![0].toLowerCase()
 const stem=Array.from(filename.slice(0,-ext.length).normalize('NFC').replace(/[\/\\<>:"|?*%\u0000-\u001f\u007f]/g,'_').trim()).slice(0,48).join('')||'document'
 const name=stem+' ['+hash.slice(0,16)+']'+ext,segments=[NUTSTORE_ACCOUNT_FOLDER,name]
 if(!active())throw new Error('cancelled')
 expect(await request(c,'CREATE_LIBRARY','',undefined,active,{segments:[NUTSTORE_ACCOUNT_FOLDER]}),[200,201,405])
 const reply=await request(c,'PUBLISH','',new Uint8Array(bytes),active,{segments})
 if(!active())throw new Error('cancelled')
 if(reply.status===412){
  const existing=(await listNutstoreFiles([NUTSTORE_ACCOUNT_FOLDER])).entries.find(row=>row.name===name&&row.size===blob.size&&row.readable)
  if(existing&&active()&&await sha256(await (await readNutstoreFile(existing,undefined,active)).arrayBuffer())===hash&&active())return {name,already:true}
  throw new Error('\u4e91\u7aef\u540c\u540d\u6587\u4ef6\u5b58\u5728\uff0c\u672a\u8986\u76d6')
 }
 expect(reply,[200,201,204]);return {name,already:false}
}

/** Device-local receipt of an explicit save. A cloud path without a strong ETag
 * does not identify a durable version; only exact account/group/version refs survive reload. */
async function savedOriginalRefKey(account:string,group:string,entry:NutstoreEntry){
 if(!entry.etag||!/^"[^"\r\n]+"$/.test(entry.etag)||entry.folder||!entry.readable||!entry.segments.every(safeSegment))return null
 return 'saved-original:'+await sha256(textBytes(JSON.stringify([account,group,entry.segments,entry.etag,entry.size])))
}
export async function readNutstoreSavedRef(account:string,group:string,entry:NutstoreEntry):Promise<string|null>{
 await startNutstore();if(config?.account!==account||config?.group!==group)return null
 const key=await savedOriginalRefKey(account,group,entry)
 if(!key||config?.account!==account||config?.group!==group)return null
 return await get<string>(key)??null
}
export async function rememberNutstoreSavedRef(account:string,group:string,entry:NutstoreEntry,id:string):Promise<void>{
 await startNutstore();if(config?.account!==account||config?.group!==group)return
 const key=await savedOriginalRefKey(account,group,entry)
 if(key&&config?.account===account&&config?.group===group)await put(key,id)
}

/** Check all listed strong-version save receipts in a single local transaction.
 * No cloud requests and no original-file reads. */
export async function readNutstoreSavedRefs(account:string,group:string,entries:NutstoreEntry[]):Promise<Array<{entry:NutstoreEntry;id:string}>>{
 await startNutstore();if(config?.account!==account||config?.group!==group)return []
 const gen=generation,keys=await Promise.all(entries.map(async entry=>({entry,key:await savedOriginalRefKey(account,group,entry)})))
 if(gen!==generation)return []
 const d=await db()
 try{
  const store=d.transaction('private').objectStore('private')
  const matches=await Promise.all(keys.map(({entry,key})=>new Promise<{entry:NutstoreEntry;id:string}|null>((resolve,reject)=>{
   if(!key){resolve(null);return}
   const r=store.get(key);r.onsuccess=()=>resolve(typeof r.result==='string'?{entry,id:r.result}:null);r.onerror=()=>reject(r.error)
  })))
  return gen===generation?matches.filter((value):value is {entry:NutstoreEntry;id:string}=>!!value):[]
 }finally{d.close()}
}
