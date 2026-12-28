/**
 * Local-first sync v2. Device state/outbox and received chunks are persisted before
 * acknowledging. Peer/relay only see authenticated AES-GCM envelopes.
 */
import { isMobileShell } from './mobile'
import { createFolder, renameFolder, deleteFolder, movePaperToFolder, saveProgress, type Annotation, type Folder, type PaperRow, type ReadingProgress } from './library'
import { listOffline, importLocalPdf, importLocalMarkdown, readSyncOriginal } from './offlineStore'
import { listLocalFolders, createLocalFolder, renameLocalFolder, deleteLocalFolder, moveLocalPdf, readAllLocalSyncState, applySyncedAnnotation, saveLocalPdfProgress, isLocalLibraryDocument, isLocalFolder } from './localPdfState'
import { CLOUD_SYNC, CHUNK_SIZE, MAX_FILE, RelayClient, SyncHttpError, newId, newSecret, sha256, mac, encodeEvent, decodeEvent, canApply, compareOps, seal, unseal, allowedLan, type Credentials, type SyncOp, type SyncKind, type WireEvent } from './syncV2Protocol'

import {DirectSession, directIce, validDescription, RTC_GRACE_MS, RTC_SIGNAL_TTL_MS, type DirectDescription, type DirectAnswer} from './syncV2P2P'
import {publishNativeSyncBackground,drainNativeSyncBackground,confirmNativeSyncBackground} from './syncV2Background'
import { validWorkspaceOffer, uploadWorkspacePackage, fetchWorkspacePackage, acknowledgeWorkspacePackage, WORKSPACE_OFFER_LIMIT, type WorkspaceOffer } from './workspaceTransferRelay'
import { workspaceTransferApi } from './workspaceTransferApi'
import { runWorkspaceWatch, WORKSPACE_WATCH_INTERVAL, type WorkspaceWatch } from './workspaceAutoWatch'
import {startNutstore,nutstoreAvailable,connectNutstore,disconnectNutstore,pumpNutstore,downloadNutstore,nutstoreStatus,nutstoreHashReady,nutstoreHashQueued,queueNutstoreHashes,type VaultDoc} from './nutstore'

export const SYNC_V2_CHANGED='paperead:sync-v2-changed'
export const SYNC_V2_STATUS='paperead:sync-v2-status'
type Route='lan'|'cloud'
type Doc={title:string;authors:string;filename:string;pages:number;size:number;hash:string;kind:'pdf'|'md';createdAt:number;owner:string}
type LocalDoc={id:string;meta:Doc;folderId:string|null;progress:ReadingProgress;annotations:Annotation[]}
type RequestValue={doc:string;transfer:string;target:string;source:string;start:number;route:Route;expires:number;rtc?:DirectDescription;rtcUntil?:number}
type Job={doc:string;transfer:string;next:number;source:string;route:Route;requestedAt:number;total:number;error?:string;directFallback?:boolean;vault?:boolean;vaultRetryAt?:number}
type Envelope={wire:WireEvent;sent:Partial<Record<Route,boolean>>}
interface State {workspaceWatch?:WorkspaceWatch;peerRoutes?:Record<string,Route>;paused?:boolean;version:2;credentials:Credentials;clock:number;records:Record<string,SyncOp>;baseline:Record<string,string>;docs:Record<string,string>;folders:Record<string,string>;hashes:Record<string,{revision:number;hash:string;size:number}>;outbox:Record<string,Envelope>;cursors:Record<Route,number>;downloads:Record<string,Job>;served:Record<string,number>;deletes:{key:string;kind:SyncKind}[];peers:Record<string,{verifier:string;revoked:boolean}>}
type Invite={format:'paperead-sync-v2';group:string;key:string;invite:string;verifier:string;lan:string[];expires:number}
export type SyncV2Issue='authorization'|'network'|'service'|'storage'
export type SyncV2Status={enabled:boolean;paused?:boolean;busy:boolean;route:Route|null;peerRoute?:Route|null;direct?:boolean;message:string;issue?:SyncV2Issue;pending:number;devices:number;onlineDevices:number;lastSync:number;downloads:{doc:string;done:number;total:number}[]}
type Status=SyncV2Status
let pairing=false, authorizationFailures=0
let state:State|null=null, hydrated:Promise<void>|null=null, running:Promise<void>|null=null, timer:number|undefined
let status:Status={enabled:false,busy:false,route:null,message:'尚未配对',pending:0,devices:0,onlineDevices:0,lastSync:0,downloads:[]}
const local=()=>!isMobileShell()
const docKey=(id:string)=>'doc:'+id
const membershipKey=(id:string)=>'membership:'+id
const folderKey=(id:string)=>'folder:'+id
const presenceKey=(id:string,device:string)=>'presence:'+id+':'+device
const markKey=(doc:string,id:string)=>'mark:'+doc+':'+id
const progressKey=(id:string)=>'progress:'+id
const isId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v)
function makeState(credentials:Credentials):State{return {version:2,peerRoutes:{},credentials,clock:0,records:{},baseline:{},docs:{},folders:{},hashes:{},outbox:{},cursors:{lan:0,cloud:0},downloads:{},served:{},deletes:[],peers:{}}}
function openDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-device-sync-v2',1);r.onupgradeneeded=()=>{r.result.createObjectStore('state');r.result.createObjectStore('chunks')};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function dbGet<T>(store:string,key:IDBValidKey):Promise<T|undefined>{const db=await openDb();try{return await new Promise((resolve,reject)=>{const r=db.transaction(store).objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}finally{db.close()}}
async function dbPut(store:string,key:IDBValidKey,value:unknown){const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}finally{db.close()}}
async function dbRemove(store:string,key:IDBValidKey){const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).delete(key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)})}finally{db.close()}}
async function desktopApi<T>(path:string,input?:unknown):Promise<T>{const res=await fetch('/api/sync/v2/local/'+path,{method:input===undefined?'GET':path==='state'?'PUT':'POST',headers:{'Content-Type':'application/json'},body:input===undefined?undefined:JSON.stringify(input),signal:AbortSignal.timeout(20000)});if(!res.ok)throw new Error('本地同步服务不可用');return res.json()}
let saveTail:Promise<unknown>=Promise.resolve()
async function publishNativeState(snapshot:State){const {group,device,verifier,cloud}=snapshot.credentials;await publishNativeSyncBackground({credentials:{group,device,verifier,cloud},paused:snapshot.paused,cursors:{cloud:snapshot.cursors.cloud},outbox:snapshot.outbox})}
async function persist(){if(!state)return;const snapshot=JSON.parse(JSON.stringify(state)) as State
 const save=saveTail.catch(()=>undefined).then(()=>local()?desktopApi('state',snapshot):dbPut('state','current',snapshot))
 saveTail=save;await save
 void publishNativeState(snapshot)
}
async function hydrate(){if(hydrated)return hydrated;hydrated=(async()=>{try{const saved=local()?await desktopApi<State>('state'):await dbGet<State>('state','current');if(saved?.version===2&&saved.credentials){state=saved;status={...status,enabled:true,paused:saved.paused,message:saved.paused?'已暂停':'等待同步'};publishCatalog(saved);if(saved.paused)await publishNativeState(saved)}}catch{status={...status,issue:'storage',message:'同步状态暂不可读取'}};publish()})();return hydrated}
function activePeers(s:State){
 const cutoff=Date.now()-85000
 return Object.values(s.records).filter(op=>op.kind==='address'&&op.key==='address:'+op.actor&&op.actor!==s.credentials.device&&!s.peers[op.actor]?.revoked&&!op.deleted&&Number((op.value as {at?:number})?.at)>cutoff)
}
function publish(patch?:Partial<Status>){
 if(patch)status={...status,...patch}
 const peers=state?activePeers(state):[]
 const peerRoute=peers.some(op=>(op.value as {route?:Route})?.route==='cloud')?'cloud':peers.some(op=>(op.value as {route?:Route})?.route==='lan')?'lan':null
 status={...status,pending:state?Object.keys(state.outbox).length:0,devices:state?Object.values(state.peers).filter(p=>!p.revoked).length+1:0,onlineDevices:peers.length,peerRoute,direct:Array.from(directSessions.values()).some(session=>session.ready),downloads:state?Object.values(state.downloads).map(j=>({doc:j.doc,done:j.next,total:j.total})):[],paused:state?.paused}
 window.dispatchEvent(new Event(SYNC_V2_STATUS))
}
function isAuthorizationError(e:unknown){return e instanceof SyncHttpError&&e.status===401&&['device_not_authorized','authentication_failed'].includes(e.message)}
function reportConnectionFailure(errors:unknown[]){
 const denied=errors.length>0&&errors.every(isAuthorizationError)
 authorizationFailures=denied?authorizationFailures+1:0
 const issue:SyncV2Issue=denied&&authorizationFailures>=2?'authorization':denied||!errors.length?'network':'service'
 publish({route:null,issue,message:issue==='authorization'?'连接已失效，请重新配对':issue==='service'?'同步暂时不可用':'等待连接，正在自动重试'})
}
export function syncV2Status(){return status}
export function syncV2Enabled(){return !!state}
export function syncV2GroupId(){return state?.credentials.group??''}
let catalogRevision=''
const changed=()=>window.dispatchEvent(new Event(SYNC_V2_CHANGED))
function publishCatalog(s:State){
 const next=JSON.stringify(Object.values(s.records).filter(op=>['doc','folder','membership','progress','mark'].includes(op.kind)||(op.kind==='address'&&op.key.startsWith('presence:'))).map(op=>op.id))+JSON.stringify(s.docs)+JSON.stringify(s.folders)
 if(next!==catalogRevision){catalogRevision=next;changed()}
}
function docForLocal(s:State,id:string){return Object.keys(s.docs).find(key=>s.docs[key]===id)??id}
function folderForLocal(s:State,id:string){return Object.keys(s.folders).find(key=>s.folders[key]===id)??id}
function entityValue<T>(s:State,key:string):T|null{const op=s.records[key];return op&&!op.deleted?op.value as T:null}
function baseline(s:State,key:string,value:unknown){s.baseline[key]=JSON.stringify(value)}
function isDeleted(s:State,id:string){return s.records[docKey(id)]?.deleted===true}
export function syncV2Hidden(localId:string){return !!state&&isDeleted(state,docForLocal(state,localId))}
export type CloudLibraryRow={id:string;title:string;authors:string;filename:string;kind:'pdf'|'md';size:number;hash:string;createdAt:number;localId:string|null;uploaded:boolean;queued:boolean}
export function syncV2CloudRows():CloudLibraryRow[]{
 if(!state)return []
 const s=state,backed=new Map<string,Set<string>>(),rows:CloudLibraryRow[]=[]
 for(const op of Object.values(s.records)){
  if(op.kind!=='address'||op.deleted||!op.key.startsWith('presence:'))continue
  const value=op.value as {document?:string;vaultHash?:string}
  if(value?.document===op.key.split(':')[1]&&typeof value?.vaultHash==='string'&&/^[a-f0-9]{64}$/.test(value.vaultHash)){
   const set=backed.get(value.document)??new Set<string>();set.add(value.vaultHash);backed.set(value.document,set)
  }
 }
 for(const [key,op] of Object.entries(s.records)){
  if(op.kind!=='doc'||op.deleted||!key.startsWith('doc:'))continue
  const id=key.slice(4),meta=op.value as Doc
  if(!validMeta(meta))continue
  rows.push({id,title:meta.title,authors:meta.authors,filename:meta.filename,kind:meta.kind,size:meta.size,hash:meta.hash,createdAt:meta.createdAt,localId:s.docs[id]??null,uploaded:nutstoreHashReady(s.credentials.group,meta.hash)||!!backed.get(id)?.has(meta.hash),queued:nutstoreHashQueued(s.credentials.group,meta.hash)})
 }
 return rows.sort((a,b)=>b.createdAt-a.createdAt)
}
export async function queueCloudLibraryUpload(ids:string[]){
 await hydrate();const s=state;if(!s)throw new Error('请先连接坚果云')
 if(s.paused)throw new Error('设备同步已暂停，请恢复后上传')
 const hashes=Array.from(new Set(ids.filter(id=>s.docs[id]).map(id=>entityValue<Doc>(s,docKey(id))).filter((meta):meta is Doc=>!!meta&&validMeta(meta)).map(meta=>meta.hash)))
 if(!hashes.length)throw new Error('请选择本机文献')
 await queueNutstoreHashes(s.credentials.group,hashes);changed();void tick()
}
export async function previewCloudLibrary(id:string,onProgress:(done:number,total:number)=>void=()=>undefined,active:()=>boolean=()=>true):Promise<Blob>{
 await hydrate()
 const s=state,meta=s&&entityValue<Doc>(s,docKey(id))
 if(!s||!meta||!validMeta(meta))throw new Error('云端文献不存在')
 if(s.docs[id]){
  const localBlob=await original(s,id)
  if(localBlob&&localBlob.size===meta.size&&await sha256(await localBlob.arrayBuffer())===meta.hash)return localBlob
 }
 const parts:Blob[]=[]
 const ok=await downloadNutstore(s.credentials,{id,title:meta.title,hash:meta.hash,size:meta.size},0,async(i,plain)=>{
  if(state!==s||!active())throw new Error('预览已取消')
  parts.push(new Blob([plain]));onProgress(Math.min(meta.size,(i+1)*CHUNK_SIZE),meta.size)
 },()=>state===s&&active())
 if(!ok)throw new Error('云端原件暂不可用，请刷新或等待上传完成')
 const blob=new Blob(parts,{type:meta.kind==='pdf'?'application/pdf':'text/markdown'})
 if(blob.size!==meta.size||await sha256(await blob.arrayBuffer())!==meta.hash)throw new Error('云端原件校验失败')
 return blob
}
const manualCloudImports=new Set<string>()
export async function saveCloudLibraryPreview(id:string,blob:Blob):Promise<string>{
 await hydrate()
 const s=state,meta=s&&entityValue<Doc>(s,docKey(id))
 if(!s||!meta||!validMeta(meta))throw new Error('云端文献不存在')
 if(s.docs[id])return s.docs[id]
 if(manualCloudImports.has(id))throw new Error('文献正在保存')
 manualCloudImports.add(id)
 try{
  if(running)await running
  if(state!==s)throw new Error('文献库已切换，请重试')
  if(s.docs[id])return s.docs[id]
  const previous=s.downloads[id]
  if(previous&&vaultDownloads.has(previous))throw new Error('文献正在后台下载，请稍后')
  if(blob.size!==meta.size||await sha256(await blob.arrayBuffer())!==meta.hash)throw new Error('云端原件校验失败')
  if(previous)closeDirect(previous.transfer)
  const job:Job={doc:id,transfer:newId(),source:meta.owner,route:'cloud',next:0,total:Math.ceil(meta.size/CHUNK_SIZE),requestedAt:Date.now()}
  for(let i=0;i<job.total;i++){
   if(state!==s)throw new Error('文献库已切换')
   await dbPut('chunks',chunkKey(s,job,i),blob.slice(i*CHUNK_SIZE,Math.min(blob.size,(i+1)*CHUNK_SIZE)));job.next++
  }
  s.downloads[id]=job;await persist();await importReceived(s,job,meta);publishCatalog(s);publish()
  return s.docs[id]
 }finally{manualCloudImports.delete(id)}
}
export function syncV2Catalog():PaperRow[]{
 if(!state)return []
 const s=state,rows:PaperRow[]=[]
 for(const [key,op] of Object.entries(s.records)){
  if(op.kind!=='doc'||op.deleted||!key.startsWith('doc:'))continue
  const id=key.slice(4),meta=op.value as Doc
  if(s.docs[id]||!validMeta(meta))continue
  const folder=entityValue<string>(s,membershipKey(id))
  const progress=entityValue<ReadingProgress>(s,progressKey(id))
  rows.push({id:'syncv2-'+id,title:meta.title,authors:meta.authors,filename:meta.filename,pages:meta.pages,size:meta.size,created_at:meta.createdAt/1000,status:'ready',error:'',translated:0,blocks:0,thumb_url:null,file_url:'',folder_id:folder?s.folders[folder]??null:null,read_pct:progress?.pct})
 }
 return rows
}
export function isSyncV2Placeholder(id:string){return id.startsWith('syncv2-')}
function validMeta(v:Doc){return !!v&&typeof v.title==='string'&&v.title.length<=500&&typeof v.authors==='string'&&typeof v.filename==='string'&&v.filename.length<=500&&Number.isSafeInteger(v.size)&&v.size>0&&v.size<=MAX_FILE&&/^[a-f0-9]{64}$/.test(v.hash)&&['pdf','md'].includes(v.kind)&&isId(v.owner)}
async function emit(s:State,key:string,kind:SyncKind,value:unknown,deleted=false,ephemeral=false){
 const old=s.records[key]
 const op:SyncOp={id:newId(),key,kind,value,clock:++s.clock,actor:s.credentials.device,base:old?.id??null,deleted,ephemeral}
 const wire=await encodeEvent(s.credentials,op)
 s.records[key]=op;s.outbox[op.id]={wire,sent:kind==='rtc'?{lan:true}:{}}
}
async function observe(s:State,key:string,kind:SyncKind,value:unknown){
 const serialized=JSON.stringify(value)
 if(s.baseline[key]===serialized)return
 // Migrated data must not override an already received remote value on first scan.
 if(s.baseline[key]===undefined&&s.records[key]&&s.records[key].actor!==s.credentials.device){baseline(s,key,value);return}
 const old=s.records[key]
 if(!old?.deleted&&(!old||JSON.stringify(old.value)!==serialized))await emit(s,key,kind,value)
 baseline(s,key,value)
}
function normalizeProgress(r:ReadingProgress):ReadingProgress{return {pct:Math.min(100,Math.max(0,Number(r.pct)||0)),page:Math.max(0,Math.trunc(Number(r.page)||0)),block_id:String(r.block_id??'').slice(0,200)}}
async function snapshot(s:State){
 const docs:LocalDoc[]=[],folders:Folder[]=listLocalFolders()
 if(local()){
  const data=await desktopApi<{papers:Array<Omit<LocalDoc,'meta'>&{title:string;authors:string;filename:string;pages:number;size:number;hash:string;createdAt:number}>;folders:Folder[]}>('snapshot')
  folders.push(...data.folders)
  for(const p of data.papers){
   if(!p.hash||p.size>MAX_FILE||!p.size)continue
   const owner=(entityValue<Doc>(s,docKey(docForLocal(s,p.id)))?.owner)??s.credentials.device
   docs.push({id:p.id,meta:{title:p.title.slice(0,500),authors:p.authors.slice(0,1000),filename:p.filename.slice(0,500),pages:p.pages,size:p.size,hash:p.hash,kind:'pdf',createdAt:p.createdAt,owner},folderId:p.folderId??null,progress:normalizeProgress(p.progress),annotations:p.annotations})
  }
 }
 const localStates=await readAllLocalSyncState()
 for(const row of await listOffline()){
  if(row.source==='storyreader'||(local()&&row.source!=='markdown'))continue
  if(docs.some(d=>d.id===row.id))continue
  let cached=s.hashes[row.id]
  if(!cached||cached.revision!==row.updatedAt){
   const blob=await readSyncOriginal(row.id)
   if(!blob?.size||blob.size>MAX_FILE)continue
   cached={revision:row.updatedAt,hash:await sha256(await blob.arrayBuffer()),size:blob.size};s.hashes[row.id]=cached
  }
  const pdf=localStates.get(row.id)??{folderId:null,progress:undefined,annotations:[]},owner=entityValue<Doc>(s,docKey(docForLocal(s,row.id)))?.owner??s.credentials.device
  docs.push({id:row.id,meta:{title:row.title.slice(0,500),authors:row.authors.slice(0,1000),filename:(row.filename||row.title+(row.source==='markdown'?'.md':'.pdf')).slice(0,500),pages:row.pages,size:cached.size,hash:cached.hash,kind:row.source==='markdown'?'md':'pdf',createdAt:row.updatedAt,owner},folderId:pdf.folderId??null,progress:normalizeProgress(pdf.progress??{pct:0,page:0,block_id:''}),annotations:pdf.annotations})
 }
 return {docs,folders}
}
async function scan(s:State){
 const snap=await snapshot(s)
 for(const f of snap.folders){const g=folderForLocal(s,f.id);s.folders[g]=f.id;await observe(s,folderKey(g),'folder',{name:f.name,createdAt:entityValue<{createdAt:number}>(s,folderKey(g))?.createdAt??f.created_at})}
 for(const d of snap.docs){
  const g=docForLocal(s,d.id);s.docs[g]=d.id
  if(isDeleted(s,g))continue
  const existing=entityValue<Doc>(s,docKey(g))
  // Content identity is stable for cached copies. Don't publish a different import timestamp.
  if(existing&&existing.hash===d.meta.hash)d.meta.createdAt=existing.createdAt
  await observe(s,docKey(g),'doc',d.meta)
  // Presence uses an opaque address-kind record; only a real local original advertises it.
  const presence=presenceKey(g,s.credentials.device)
  const oldPresence=entityValue<{vaultHash?:string}>(s,presence)
  const backed=nutstoreHashReady(s.credentials.group,d.meta.hash)||oldPresence?.vaultHash===d.meta.hash
  await observe(s,presence,'address',{document:g,device:s.credentials.device,...(backed?{vaultHash:d.meta.hash}:{})})
  await observe(s,membershipKey(g),'membership',d.folderId?folderForLocal(s,d.folderId):null)
  if(d.progress.pct||d.progress.page)await observe(s,progressKey(g),'progress',d.progress)
  for(const a of d.annotations)await observe(s,markKey(g,a.id),'mark',a)
 }
 // Removals are explicit UI operations only, not inferred from a failed/incomplete snapshot.
 while(s.deletes.length){
  const d=s.deletes[0]
  if(s.records[d.key]&&!s.records[d.key].deleted)await emit(s,d.key,d.kind,null,true)
  s.deletes.shift()
 }
}
export function noteSyncV2Deletion(kind:'doc'|'folder'|'mark',localId:string,markId?:string){
 if(!state)return
 const s=state,g=kind==='folder'?folderForLocal(s,localId):docForLocal(s,localId)
 const key=kind==='folder'?folderKey(g):kind==='mark'&&markId?markKey(g,markId):docKey(g)
 if(!s.deletes.some(d=>d.key===key))s.deletes.push({key,kind})
 void persist().then(()=>tick()).catch(()=>publish({message:'同步删除记录待重试'}))
}
async function applyRecord(s:State,op:SyncOp):Promise<boolean>{
 const parts=op.key.split(':'),id=parts[1]
 if(op.kind==='folder'){
  if(!isId(id))return false
  const known=s.folders[id],v=op.value as {name:string;createdAt:number}|null
  if(op.deleted){
   if(known){
    if(local()&&!isLocalFolder(known))await deleteFolder(known)
    else {const members=(await listOffline()).filter(x=>x.folderId===known).map(x=>x.id);await deleteLocalFolder(known,members)}
    delete s.folders[id]
   }
   delete s.baseline[op.key];return true
  }
  if(!v||typeof v.name!=='string'||!v.name.trim())return false
  const name=v.name.trim().slice(0,60)
  if(known){
   try{if(isLocalFolder(known))renameLocalFolder(known,name);else if(local())await renameFolder(known,name)}catch{/* duplicate name: preserve old visible name, retry with stable suffix */try{if(isLocalFolder(known))renameLocalFolder(known,name+' '+id.slice(-4));else if(local())await renameFolder(known,name+' '+id.slice(-4))}catch{return false}}
  }else{
   let folder:Folder
   if(local()){try{folder=await createFolder(name)}catch{folder=await createFolder(name+' '+id.slice(-4))}}
   else folder=createLocalFolder(name)
   s.folders[id]=folder.id
  }
  baseline(s,op.key,v);return true
 }
 if(op.kind==='doc'){return true} // Metadata-only card until the file is requested.
 const doc=id&&s.docs[id]
 if(!doc)return false // Keep op for application after original arrives.
 if(op.kind==='membership'){
  const folder=op.value as string|null
  if(folder&&!s.folders[folder])return false
  if(local()&&!isLocalLibraryDocument(doc))await movePaperToFolder(doc,folder?s.folders[folder]:null)
  else await moveLocalPdf(doc,folder?s.folders[folder]:null,true)
  baseline(s,op.key,folder);return true
 }
 if(op.kind==='progress'){
  const v=normalizeProgress(op.value as ReadingProgress)
  if(!v.page)return false
  if(local()&&!isLocalLibraryDocument(doc))await saveProgress(doc,v)
  else await saveLocalPdfProgress(doc,v)
  baseline(s,op.key,v);return true
 }
 if(op.kind==='mark'){
  const id=parts[2];if(!isId(id))return false
  const a=op.deleted?null:op.value as Annotation
  if(a&&(!a.id||!['en','zh'].includes(a.source)))return false
  const annotation=a?{...a,id}:null
  if(local()&&!isLocalLibraryDocument(doc))await desktopApi('mark/'+encodeURIComponent(doc),{id,annotation})
  else await applySyncedAnnotation(doc,id,annotation)
  if(annotation)baseline(s,op.key,annotation);else delete s.baseline[op.key]
  return true
 }
 return false
}
// Keep rejected/unapplied records in state; retry after folder/file materialization.
const applied=new Set<string>()
async function applyPending(s:State){
 let modified=false
 const order:Record<SyncKind,number>={folder:0,doc:1,membership:2,mark:3,progress:4,address:5,request:6,rtc:7,workspace:8}
 for(const op of Object.values(s.records).sort((a,b)=>order[a.kind]-order[b.kind])){
  if(op.actor===s.credentials.device||applied.has(op.id)||op.kind==='address'||op.kind==='request'||op.kind==='rtc'||op.kind==='workspace')continue
  try{if(await applyRecord(s,op)){applied.add(op.id);modified=true}}catch{/* retry only the failed local materialization */}
 }
 if(modified)changed()
 return modified
}
async function receive(s:State,wire:WireEvent,route:Route){
 let op:SyncOp
 try{op=await decodeEvent(s.credentials,wire)}catch{return} // Invalid authenticated envelope cannot overwrite local state.
 // Workspace offers are targeted, short-lived, cloud-only. Never mirror
 // an offer to LAN, materialize it in the literature library, or auto-import.
 if(op.kind==='workspace'){
  if(!local()||route!=='cloud'||!validWorkspaceOffer(op,s.credentials)||s.peers[op.actor]?.revoked)return
  if(s.records[op.key])return
  const incoming=Object.values(s.records).filter(x=>x.kind==='workspace'&&validWorkspaceOffer(x,s.credentials))
  if(incoming.length>=WORKSPACE_OFFER_LIMIT)return
  s.records[op.key]=op;s.clock=Math.max(s.clock,op.clock);return
 }
 if(typeof op.key!=='string'||op.key.length>300||!['doc','membership','folder','mark','progress','address','request','rtc'].includes(op.kind))return
 const parts=op.key.split(':')
 const expected=op.kind==='address'?['address','presence']: [op.kind]
 if(!expected.includes(parts[0])||!parts.slice(1).every(isId)||parts.length!==(op.kind==='mark'||op.kind==='request'||op.kind==='rtc'||parts[0]==='presence'?3:2))return
 if(op.kind==='doc'&&!op.deleted&&!validMeta(op.value as Doc))return
 if(op.kind==='membership'&&op.value!==null&&!isId(op.value))return
 if(op.kind==='progress'&&(!op.value||typeof op.value!=='object'))return
 if(op.kind==='mark'&&!op.deleted&&(!op.value||typeof op.value!=='object'||typeof (op.value as Annotation).quote!=='string'||typeof (op.value as Annotation).note!=='string'))return
 if(op.kind==='rtc'){
  const v=op.value as DirectAnswer
  const job=Object.values(s.downloads).find(j=>j.transfer===parts[1]&&j.source===op.actor&&j.route==='cloud')
  if(!job||route!=='cloud'||!wire.ephemeral||op.deleted||!validDescription(v)||v.transfer!==parts[1]||v.source!==op.actor||op.actor!==parts[2]||v.target!==s.credentials.device||
    !Number.isSafeInteger(v.expires)||v.expires<Date.now()||v.expires>Date.now()+RTC_SIGNAL_TTL_MS+30000||s.peers[op.actor]?.revoked)return
 }
 s.clock=Math.max(s.clock,op.clock)
 const old=s.records[op.key]
 if(op.kind!=='rtc'&&op.actor!==s.credentials.device&&old?.id!==op.id){
  const routes=s.peerRoutes??(s.peerRoutes={})
  const advertised=op.kind==='address'&&op.key==='address:'+op.actor?(op.value as {route?:Route})?.route:null
  routes[op.actor]=advertised==='lan'||advertised==='cloud'?advertised:route
 }
 // Relay mirrored events are idempotent by operation ID.
 if(local()&&op.kind!=='rtc'){
  const pending=s.outbox[wire.id]??{wire:{...wire,seq:undefined},sent:old?.id===op.id?{lan:true,cloud:true}:{}}
  pending.sent[route]=true
  if(!pending.sent.lan||!pending.sent.cloud)s.outbox[wire.id]=pending
 }
 if(old?.id===op.id)return
 if(old&&old.kind==='mark'&&!old.deleted&&!op.deleted&&old.actor!==op.actor&&old.id!==op.base&&op.id!==old.base&&JSON.stringify(old.value)!==JSON.stringify(op.value)){
  const loser=compareOps(old,op)>0?op:old
  const conflictId='conflict_'+loser.id
  const conflictKey=markKey(op.key.split(':')[1],conflictId)
  if(!s.records[conflictKey]){
   const annotation={...(loser.value as Annotation),id:conflictId}
   // Preserve the divergent annotation locally with a deterministic conflict ID.
   const conflict:SyncOp={id:newId(),key:conflictKey,kind:'mark',value:annotation,clock:++s.clock,actor:s.credentials.device,base:null}
   s.records[conflictKey]=conflict;s.outbox[conflict.id]={wire:await encodeEvent(s.credentials,conflict),sent:{}}
   await applyRecord(s,conflict).catch(()=>false)
  }
 }
 if(canApply(old,op)){s.records[op.key]=op;applied.delete(old?.id??'')
  if(op.kind==='address'&&op.key==='address:desktop'){
   const v=op.value as {lan?:string[]}
   if(Array.isArray(v?.lan))s.credentials.lan=v.lan.filter(x=>typeof x==='string'&&allowedLan(x)).slice(0,12)
  }
 }
}
async function clientFor(s:State,route:Route):Promise<RelayClient|null>{
 if(route==='cloud'){
  const c=new RelayClient(s.credentials.cloud,s.credentials);return await c.health()?c:null
 }
 const bases=local()?['http://127.0.0.1:8766']:s.credentials.lan.filter(x=>allowedLan(x)&&!x.includes('127.0.0.1')&&!x.includes('localhost'))
 const results=await Promise.all(bases.slice(0,12).map(async base=>{const c=new RelayClient(base,s.credentials);return await c.health()?c:null}))
 return results.find(Boolean)??null
}
async function refreshLan(s:State){
 if(!local())return
 try{
  const res=await desktopApi<{port:number;addresses:string[];name:string}>('start',{})
  const host=res.name.toLowerCase().replace(/[^a-z0-9-]/g,'-')
  const lan=[...res.addresses.map(ip=>'http://'+ip+':'+res.port),...(host?['http://'+host+'.local:'+res.port]:[])].filter(allowedLan)
  s.credentials.lan=Array.from(new Set(lan)).slice(0,12)
  if(JSON.stringify(entityValue(s,'address:desktop'))!==JSON.stringify({lan:s.credentials.lan}))await emit(s,'address:desktop','address',{lan:s.credentials.lan})
 }catch{/* LAN fallback to encrypted HTTPS relay */}
}
async function roster(s:State,clients:Partial<Record<Route,RelayClient>>){
 if(!local())return
 for(const route of ['lan','cloud'] as const){
  const c=clients[route];if(!c)continue
  try{const result=await c.request<{devices:{id:string;verifier:string;revoked:number}[]}>('GET','/devices')
   for(const d of result.devices){const old=s.peers[d.id];s.peers[d.id]={verifier:d.verifier,revoked:Boolean(d.revoked)||!!old?.revoked}}
  }catch{}
 }
 for(const c of Object.values(clients))if(c){
  for(const [id,peer] of Object.entries(s.peers))try{await c.request('POST','/devices',{id,verifier:peer.verifier,revoked:peer.revoked})}catch{}
 }
}
async function exchange(s:State,c:RelayClient,route:Route){
 for(let page=0;page<5;page++){
  const response=await c.request<{events:WireEvent[];cursor:number}>('GET','/events?after='+s.cursors[route])
  for(const wire of response.events)await receive(s,wire,route)
  s.cursors[route]=response.cursor
  await persist() // Commit inbox/cursor before ACK or compaction.
  if(response.events.length)await c.request('POST','/ack',{cursor:s.cursors[route]})
  if(response.events.length<64)break
 }
 const pending=Object.values(s.outbox).filter(x=>!x.sent[route])
 for(let i=0;i<pending.length;){
  const batch:Envelope[]=[];let bytes=0
  while(i<pending.length&&batch.length<32&&bytes+pending[i].wire.cipher.length<650000){batch.push(pending[i]);bytes+=pending[i++].wire.cipher.length+200}
  if(!batch.length)throw new Error('同步记录过大')
  const result=await c.request<{accepted:string[]}>('POST','/events',{events:batch.map(x=>x.wire)})
  for(const id of result.accepted){const e=s.outbox[id];if(e){e.sent[route]=true;if(!local()||e.sent.lan&&e.sent.cloud)delete s.outbox[id]}}
  await persist()
 }
}
async function original(s:State,doc:string):Promise<Blob|null>{
 const id=s.docs[doc];if(!id)return null
 if(local()&&!isLocalLibraryDocument(id)){const response=await fetch('/api/sync/v2/local/file/'+encodeURIComponent(id));return response.ok?response.blob():null}
 return readSyncOriginal(id)
}
const chunkKey=(s:State,j:Job,index:number)=>[s.credentials.group,j.doc,index]
const chunkPath=(target:string,transfer:string,index:number)=>'/chunks/'+target+'/'+transfer+'/'+index
const chunkAad=(group:string,doc:string,hash:string,index:number)=>[group,doc,hash,index].join(':')
const directSessions=new Map<string,DirectSession>()
const directChunks=new Set<string>()
const directChunkKey=(transfer:string,index:number)=>transfer+':'+index
function closeDirect(transfer:string){
 directSessions.get(transfer)?.close();directSessions.delete(transfer)
 for(const key of directChunks)if(key.startsWith(transfer+':'))directChunks.delete(key)
}
function pruneDirect(s:State){
 const active=new Set(Object.values(s.downloads).filter(j=>j.route==='cloud'&&!s.peers[j.source]?.revoked).map(j=>j.transfer))
 for(const op of Object.values(s.records))if(op.kind==='request'&&!op.deleted){
  const r=op.value as RequestValue
  if(r?.source===s.credentials.device&&r.target===op.actor&&r.route==='cloud'&&!s.peers[r.target]?.revoked&&r.expires>Date.now())active.add(r.transfer)
 }
 for(const transfer of directSessions.keys())if(!active.has(transfer))closeDirect(transfer)
}
async function sendSignalNow(s:State,c:RelayClient,key:string){
 // Fast-path signaling, with the durable outbox still providing idempotent retry.
 const id=s.records[key]?.id,item=id?s.outbox[id]:undefined
 if(!item||item.sent.cloud)return
 try{
  const response=await c.request<{accepted:string[]}>('POST','/events',{events:[item.wire]},{timeout:3000})
  if(response.accepted.includes(id)){
   item.sent.cloud=true
   if(!local()||item.sent.lan)delete s.outbox[id]
   await persist()
  }
 }catch{/* next exchange retries */}
}
async function prepareDirectSender(s:State,request:RequestValue,c:RelayClient,next:number):Promise<DirectSession|undefined>{
 let session=directSessions.get(request.transfer)
 if(session||!validDescription(request.rtc)||!Number.isSafeInteger(request.rtcUntil)||request.rtcUntil!<Date.now()||request.rtcUntil!>Date.now()+RTC_SIGNAL_TTL_MS+30000||typeof RTCPeerConnection==='undefined'||next!==request.start)return session
 const answerKey='rtc:'+request.transfer+':'+s.credentials.device
 if(s.records[answerKey])return // Do not renegotiate a stale offer after restart.
 try{
  session=new DirectSession(new RTCPeerConnection(await directIce(c)),false,next)
  directSessions.set(request.transfer,session)
  const answer=await session.answer(request.rtc)
  await emit(s,answerKey,'rtc',{...answer,transfer:request.transfer,source:s.credentials.device,target:request.target,expires:Date.now()+RTC_SIGNAL_TTL_MS},false,true)
  await persist();await sendSignalNow(s,c,answerKey)
 }catch{session?.close()}
 return session
}
async function serveFiles(s:State,clients:Partial<Record<Route,RelayClient>>){
 for(const op of Object.values(s.records)){
  if(s.paused)return
  if(op.kind!=='request'||op.deleted)continue
  const request=op.value as RequestValue
  if(request?.source!==s.credentials.device||request.target!==op.actor||op.key!=='request:'+request.doc+':'+request.target||!isId(request.transfer)||!isId(request.target)||s.peers[request.target]?.revoked||!isId(request.doc)||request.expires<Date.now()||!['lan','cloud'].includes(request.route)||!Number.isSafeInteger(request.start)||request.start<0)continue
  const c=clients[request.route]
  const existing=request.route==='cloud'?directSessions.get(request.transfer):undefined
  if(!c&&!existing?.ready)continue
  const meta=entityValue<Doc>(s,docKey(request.doc))
  if(!meta)continue
  const total=Math.ceil(meta.size/CHUNK_SIZE),key=request.route+':'+request.transfer
  let next=Math.max(request.start,s.served[key]??0)
  if(next>=total){closeDirect(request.transfer);continue}
  const direct=request.route==='cloud'?(existing??(c?await prepareDirectSender(s,request,c,next):undefined)):undefined
  if(direct&&!direct.ready&&!direct.failed){
   if(Date.now()-direct.createdAt<RTC_GRACE_MS)continue
   direct.close()
  }
  const localId=s.docs[request.doc]
  const desktopSource=local()&&localId&&!isLocalLibraryDocument(localId)
  const blob=desktopSource?null:await original(s,request.doc)
  if(!desktopSource&&(!blob||blob.size!==meta.size))continue
  // Limit background I/O per tick. Receiver ACK frees relay storage.
  for(let n=0;n<(request.route==='lan'?8:4)&&next<total&&!s.paused&&!s.peers[request.target]?.revoked;n++,next++){
   try{
    let plain:ArrayBuffer
    if(desktopSource){const response=await fetch('/api/sync/v2/local/chunk/'+encodeURIComponent(localId)+'?part='+next,{signal:AbortSignal.timeout(15000)});if(!response.ok)break;plain=await response.arrayBuffer()}
    else {plain=await blob!.slice(next*CHUNK_SIZE,Math.min(blob!.size,(next+1)*CHUNK_SIZE)).arrayBuffer()}
    if(plain.byteLength!==Math.min(CHUNK_SIZE,meta.size-next*CHUNK_SIZE))break
    const encoded=await seal(s.credentials.key,chunkAad(s.credentials.group,request.doc,meta.hash,next),plain)
    const sentDirect=direct?.ready?await direct.sendChunk(next,encoded):false
    if(!sentDirect){direct?.close();if(!c)break;await c.request('PUT',chunkPath(request.target,request.transfer,next),undefined,{raw:encoded,timeout:30000})}
    s.served[key]=next+1;await persist()
   }catch(e){if(e instanceof SyncHttpError&&e.status===507)break;throw e}
  }
 }
}
async function importReceived(s:State,job:Job,meta:Doc){
 const parts:Blob[]=[]
 for(let i=0;i<job.total;i++){const blob=await dbGet<Blob>('chunks',chunkKey(s,job,i));if(!blob)throw new Error('下载分块缺失');parts.push(blob)}
 const blob=new Blob(parts,{type:meta.kind==='pdf'?'application/pdf':'text/markdown'})
 if(blob.size!==meta.size||await sha256(await blob.arrayBuffer())!==meta.hash)throw new Error('原件校验未通过，保留现有文件')
 const clean=meta.filename.replace(/[\\/:\u0000-\u001f]/g,'_')
 const file=new File([blob],clean.toLowerCase().endsWith(meta.kind==='pdf'?'.pdf':'.md')?clean:clean+(meta.kind==='pdf'?'.pdf':'.md'),{type:blob.type})
 let id=s.docs[job.doc]
 if(!id){
  if(meta.kind==='md')id=(await importLocalMarkdown(file)).id
  else if(local()){
   const groupFolder=entityValue<string>(s,membershipKey(job.doc));const folderId=groupFolder?s.folders[groupFolder]??null:null
   const data=new FormData();data.append('file',file);data.append('expected_hash',meta.hash);if(folderId&&!isLocalFolder(folderId))data.append('folder_id',folderId)
   const res=await fetch('/api/sync/v2/local/import/'+encodeURIComponent(job.doc),{method:'POST',body:data})
   const result=await res.json().catch(()=>null)
   if(!res.ok||!result?.id)throw new Error(result?.detail||'电脑端原件导入失败')
   id=result.id
  }else id=(await importLocalPdf(file)).id
  s.docs[job.doc]=id;await persist()
 }
 // Materialize the remote folder, marks and reading position against the newly imported ID.
 for(const op of Object.values(s.records))if(op.key.startsWith('membership:'+job.doc)||op.key.startsWith('mark:'+job.doc+':')||op.key==='progress:'+job.doc){applied.delete(op.id);await applyRecord(s,op).catch(()=>false)}
 // The locally imported original's metadata is adopted without rewriting the remote title.
 baseline(s,docKey(job.doc),meta)
 for(let i=0;i<job.total;i++)await dbRemove('chunks',chunkKey(s,job,i))
 delete s.downloads[job.doc];await persist();changed()
 window.dispatchEvent(new CustomEvent('paperead:sync-v2-ready',{detail:{doc:job.doc,id}}))
}
async function requestFile(s:State,job:Job,route:Route){
 closeDirect(job.transfer);job.vault=false;job.route=route;job.transfer=newId();job.requestedAt=Date.now();job.directFallback=false
 const request:RequestValue={doc:job.doc,transfer:job.transfer,target:s.credentials.device,source:job.source,start:job.next,route,expires:job.requestedAt+23*3600000}
 if(route==='cloud'&&typeof RTCPeerConnection!=='undefined'&&!s.peers[job.source]?.revoked){
  let direct:DirectSession|undefined
  try{
   const transfer=job.transfer,meta=entityValue<Doc>(s,docKey(job.doc))
   if(meta){
    const client=new RelayClient(s.credentials.cloud,s.credentials)
    direct=new DirectSession(new RTCPeerConnection(await directIce(client)),true,job.next,async(index,encrypted)=>{
     // This handler is independent of the tick to avoid opposite-direction transfer deadlocks.
     if(state!==s||s.paused||s.downloads[job.doc]!==job||job.transfer!==transfer||job.route!=='cloud'||s.peers[job.source]?.revoked||index<job.next||index>=job.total||
       entityValue<Doc>(s,docKey(job.doc))?.hash!==meta.hash)throw new Error('Stale direct transfer')
     const plain=await unseal(s.credentials.key,chunkAad(s.credentials.group,job.doc,meta.hash,index),encrypted)
     if(plain.byteLength!==Math.min(CHUNK_SIZE,meta.size-index*CHUNK_SIZE))throw new Error('Direct chunk size mismatch')
     await dbPut('chunks',chunkKey(s,job,index),new Blob([plain]))
     directChunks.add(directChunkKey(transfer,index))
    })
    directSessions.set(transfer,direct)
    request.rtc=await direct.offer();request.rtcUntil=Date.now()+RTC_SIGNAL_TTL_MS
   }
  }catch{direct?.close()}
 }
 job.requestedAt=Date.now()
 const key='request:'+job.doc+':'+s.credentials.device
 await emit(s,key,'request',request,false,true);await persist()
 if(request.rtc)await sendSignalNow(s,new RelayClient(s.credentials.cloud,s.credentials),key)
}
async function receiveFiles(s:State,clients:Partial<Record<Route,RelayClient>>,route:Route){
 for(const job of Object.values(s.downloads)){
  if(s.paused)return
  if(manualCloudImports.has(job.doc)||job.vault||job.source===s.credentials.device)continue // Cloud vault owns this job, or no peer source is available.
  const meta=entityValue<Doc>(s,docKey(job.doc));if(!meta)continue
  if(job.next>=job.total){try{closeDirect(job.transfer);await importReceived(s,job,meta)}catch(e){job.error=String(e);await persist()}continue}
  // A changed route starts a new transfer at exactly the first missing verified chunk.
  const peerRoute=local()?s.peerRoutes?.[job.source]:route
  const other:Route=job.route==='lan'?'cloud':'lan'
  const direct=job.route==='cloud'?directSessions.get(job.transfer):undefined
  if(direct){
   const answer=s.records['rtc:'+job.transfer+':'+job.source]?.value as DirectAnswer|undefined
   if(answer&&validDescription(answer)&&answer.expires>Date.now()&&answer.target===s.credentials.device&&answer.source===job.source&&answer.transfer===job.transfer)await direct.acceptAnswer(answer)
   if(s.peers[job.source]?.revoked||(!direct.ready&&Date.now()-direct.createdAt>RTC_GRACE_MS+4000)||Date.now()-job.requestedAt>35000)direct.close()
  }
  // Fallback must have a chance to fetch the first missing HTTPS chunk after ICE
  // fails; otherwise an available but unreachable LAN can cause route oscillation.
  if(direct?.failed&&!job.directFallback){job.directFallback=true;job.requestedAt=Date.now();await persist()}
  const directActive=!!direct&&!direct.failed

  // A live local relay does not prove the remote peer is on LAN.
  // Switch using peer heartbeat or, if stalled, another available route.
  if(!directActive&&peerRoute&&peerRoute!==job.route&&clients[peerRoute]&&Date.now()-job.requestedAt>8000&&Date.now()-job.requestedAt<15000){await requestFile(s,job,peerRoute);continue}
  if(!clients[job.route]&&!directActive){if(!clients[route]&&!clients[other])continue;await requestFile(s,job,peerRoute&&clients[peerRoute]?peerRoute:route);continue}
  if(!directActive&&Date.now()-job.requestedAt>18000&&clients[other]){await requestFile(s,job,other);continue}
  if(Date.now()-job.requestedAt>120000){await requestFile(s,job,job.route);continue}
  const c=clients[job.route];if(!c&&!directActive)continue
  for(let n=0;n<(job.route==='lan'?8:4)&&job.next<job.total;n++){
   const index=job.next,path=chunkPath(s.credentials.device,job.transfer,index)
   try{
    let blob=await dbGet<Blob>('chunks',chunkKey(s,job,index))
    if(!blob){
     if(directActive&&!direct!.failed)break // Direct data is persisted asynchronously.
     if(!c)break
     const ciphertext=await c.request<Uint8Array>('GET',path,undefined,{binary:true,timeout:30000})
     const plain=await unseal(s.credentials.key,chunkAad(s.credentials.group,job.doc,meta.hash,index),ciphertext)
     if(plain.byteLength!==Math.min(CHUNK_SIZE,meta.size-index*CHUNK_SIZE))throw new Error('分块大小不匹配')
     blob=new Blob([plain]);await dbPut('chunks',chunkKey(s,job,index),blob)
    }
    // ACK only after the chunk is durable; duplicate ACK/missing chunk is safe.
    if(!directChunks.delete(directChunkKey(job.transfer,index))&&c)await c.request('DELETE',path).catch(()=>undefined)
    job.next++;job.requestedAt=Date.now();job.error=undefined;await persist()
   }catch(e){if(e instanceof SyncHttpError&&e.status===404)break;job.error=String(e);break}
  }
  if(job.next===job.total)try{closeDirect(job.transfer);await importReceived(s,job,meta)}catch(e){job.error=String(e);await persist()}
 }
}
const vaultDownloads=new Set<Job>()
async function vaultReceive(s:State,job:Job,meta:Doc){
 if(manualCloudImports.has(job.doc)||vaultDownloads.has(job)||vaultDownloads.size>=2||state!==s||s.paused)return
 vaultDownloads.add(job)
 try{
  const ok=await downloadNutstore(s.credentials,{id:job.doc,title:meta.title,hash:meta.hash,size:meta.size},job.next,async(index,plain)=>{
   if(state!==s||s.paused||s.downloads[job.doc]!==job||!job.vault||index!==job.next)throw new Error('stale cloud download')
   await dbPut('chunks',chunkKey(s,job,index),new Blob([plain]))
   if(state!==s||s.paused||s.downloads[job.doc]!==job)throw new Error('stale cloud download')
   job.next++;job.requestedAt=Date.now();await persist();publish()
  },()=>state===s&&!s.paused&&s.downloads[job.doc]===job&&!!job.vault)
  if(state!==s||s.paused||s.downloads[job.doc]!==job)return
  if(ok&&job.next===job.total){await importReceived(s,job,meta);publishCatalog(s);publish({message:'云端文献已下载'});return}
  // Missing/partial/unavailable cloud object: use the original direct/LAN/relay path.
  job.vault=false;job.vaultRetryAt=Date.now()+60000
  if(job.source!==s.credentials.device)await requestFile(s,job,(local()?s.peerRoutes?.[job.source]:undefined)??status.route??'cloud')
  else {job.error='等待原件来源设备';await persist()}
 }catch{
  if(state===s&&s.downloads[job.doc]===job&&!s.paused){
   job.vault=false;job.vaultRetryAt=Date.now()+60000;job.error='云端下载待重试';await persist().catch(()=>undefined)
   if(job.source!==s.credentials.device)await requestFile(s,job,status.route??'cloud').catch(()=>undefined)
  }
 }finally{vaultDownloads.delete(job)}
}
function scheduleVault(s:State){
 if(state!==s||s.paused)return
 for(const job of Object.values(s.downloads)){
  if(!job.vault&&job.vaultRetryAt&&job.vaultRetryAt<=Date.now()&&Date.now()-job.requestedAt>15000&&nutstoreStatus().group===s.credentials.group&&!directSessions.get(job.transfer)?.ready){closeDirect(job.transfer);job.vault=true}
  if(job.vault){const meta=entityValue<Doc>(s,docKey(job.doc));if(meta)void vaultReceive(s,job,meta)}
 }
 const docs:VaultDoc[]=[]
 for(const id of Object.keys(s.docs)){
  const meta=entityValue<Doc>(s,docKey(id));if(meta&&validMeta(meta))docs.push({id,title:meta.title,hash:meta.hash,size:meta.size})
 }
 void pumpNutstore(s.credentials,docs,async(d,i)=>{
  if(state!==s||s.paused)return null
  const localId=s.docs[d.id];if(!localId)return null
  if(local()&&!isLocalLibraryDocument(localId)){
   const response=await fetch('/api/sync/v2/local/chunk/'+encodeURIComponent(localId)+'?part='+i,{signal:AbortSignal.timeout(15000)})
   return response.ok?response.arrayBuffer():null
  }
  const blob=await original(s,d.id);return blob?.size===d.size?blob.slice(i*CHUNK_SIZE,Math.min(blob.size,(i+1)*CHUNK_SIZE)).arrayBuffer():null
 },()=>state===s&&!s.paused).catch(()=>undefined)
}
export async function downloadSyncV2(id:string):Promise<string|null>{
 await hydrate();if(!state)return null
 const s=state,g=id.replace(/^syncv2-/,'');if(s.docs[g])return s.docs[g]
 const meta=entityValue<Doc>(s,docKey(g));if(!meta||!validMeta(meta))throw new Error('文献来源不存在')
 if(!s.downloads[g]){
  const other=Object.values(s.records).find(op=>op.kind==='address'&&op.key.startsWith('presence:'+g+':')&&op.actor!==s.credentials.device&&!s.peers[op.actor]?.revoked)
  const source=meta.owner===s.credentials.device?other?.actor:meta.owner
  const useVault=await nutstoreAvailable(s.credentials.group)
  if(state!==s)throw new Error('文献库已切换，请重试')
  if(!source&&!useVault)throw new Error('没有可用的原件来源，请等待原设备上线')
  const route=(local()&&source?s.peerRoutes?.[source]:undefined)??status.route??'cloud',job:Job={doc:g,transfer:newId(),next:0,source:source??s.credentials.device,route,requestedAt:0,total:Math.ceil(meta.size/CHUNK_SIZE),vault:useVault}
  s.downloads[g]=job
  if(useVault){await persist();publish({message:'正在检查坚果云原件'});void vaultReceive(s,job,meta)}
  else await requestFile(s,job,route)
 }else if(!s.downloads[g].vault&&await nutstoreAvailable(s.credentials.group)&&state===s){
  const job=s.downloads[g];closeDirect(job.transfer);job.vault=true;await persist();void vaultReceive(s,job,meta)
 }
 publish({message:'等待原件传输'});void tick();return null
}
let lastLan=0,lastScan=0,lastHeartbeat=0,previousRoute:Route|null=null
export function tick():Promise<void>{
 if(pairing)return Promise.resolve()
 if(running)return running
 running=(async()=>{
  await hydrate();const s=state;if(!s||s.paused)return
  publish({busy:true})
  try{
   const {group,device}=s.credentials
   const background=await drainNativeSyncBackground(group,device)
   if(s.paused)return
   // Snapshot local mutations before merging any queued remote change, even offline.
   for(const [key,op] of Object.entries(s.records))if((op.kind==='request'||op.kind==='rtc')&&(op.value as RequestValue)?.expires<Date.now()){delete s.records[key];delete s.outbox[op.id]}
   if(background.events.length||Date.now()-lastScan>3500){lastScan=Date.now();await scan(s);await persist()}
   if(s.paused)return
   if(background.events.length||background.accepted.length){
    for(const wire of background.events)await receive(s,wire,'cloud')
    for(const id of background.accepted){const item=s.outbox[id];if(item){item.sent.cloud=true;if(!local()||item.sent.lan)delete s.outbox[id]}}
    await persist()
    await confirmNativeSyncBackground(group,device,background.events.map(wire=>wire.id),background.accepted)
   }
   // Native receipts and previously persisted records must materialize without a network.
   // Persist local identity mappings before probing any LAN/cloud endpoint.
   if(s.paused)return
   if(await applyPending(s))await persist()
   publishCatalog(s)
   if(s.paused)return
   if(local()&&Date.now()-lastLan>15000){lastLan=Date.now();await refreshLan(s)}
   const clients:Partial<Record<Route,RelayClient>>={}
   const connectionErrors:unknown[]=[]
   if(local()){
    const [lan,cloud]=await Promise.all([clientFor(s,'lan'),clientFor(s,'cloud')])
    if(lan){await lan.initialize().catch(()=>undefined);clients.lan=lan}
    if(cloud){await cloud.initialize().catch(()=>undefined);clients.cloud=cloud}
    await roster(s,clients)
   }else{
    const lan=await clientFor(s,'lan')
    if(lan){try{await lan.request('GET','/events?after='+s.cursors.lan);clients.lan=lan}catch(e){connectionErrors.push(e)}}
    if(!clients.lan){const cloud=await clientFor(s,'cloud');if(cloud)clients.cloud=cloud}
   }
   const route:Route|null=clients.lan?'lan':clients.cloud?'cloud':null
   // Only the explicit per-project/per-target opt-in file set is ever checked.
   for(const [key,op] of Object.entries(s.records))if(op.kind==='workspace'&&!validWorkspaceOffer(op,s.credentials)){
    delete s.records[key];const o=op.value as WorkspaceOffer
    if(o?.transfer)await dbRemove('chunks',['workspace-package',s.credentials.group,o.transfer]).catch(()=>undefined)
   }
   if(local())void pumpWorkspaceWatch(s)
   scheduleVault(s)
   if(!route){
    pruneDirect(s)
    if(Array.from(directSessions.values()).some(session=>session.ready)){
     await serveFiles(s,clients);await receiveFiles(s,clients,'cloud')
     publishCatalog(s);publish({route:null,issue:undefined,message:'设备直连传输中'});return
    }
    publishCatalog(s);reportConnectionFailure(connectionErrors);return
   }
   if(Date.now()-lastHeartbeat>25000||previousRoute!==route){
    lastHeartbeat=Date.now();previousRoute=route
    await emit(s,'address:'+s.credentials.device,'address',{route,at:lastHeartbeat,...(local()?{workspaceTransfer:1}:{})},false,true)
    await persist()
   }
   let successfulRoute:Route|null=null,relayUnavailable=false
   for(const r of ['lan','cloud'] as const)if(clients[r]){
    try{await exchange(s,clients[r]!,r);successfulRoute=successfulRoute??r}catch(e){relayUnavailable=true;connectionErrors.push(e);delete clients[r]}
   }
   if(!successfulRoute){
    if(Array.from(directSessions.values()).some(session=>session.ready)){pruneDirect(s);await serveFiles(s,{});await receiveFiles(s,{},route);publishCatalog(s)}
    reportConnectionFailure(connectionErrors);return
   }
   authorizationFailures=0
   await applyPending(s);await persist();pruneDirect(s)
   await serveFiles(s,clients)
   await receiveFiles(s,clients,successfulRoute)
   publish({route:successfulRoute,issue:undefined,message:Object.keys(s.downloads).length?'正在同步文献':relayUnavailable?'已连接，其他网络将自动重试':'同步完成',lastSync:Date.now()})
   publishCatalog(s)
  }catch(e){reportConnectionFailure([e])}
  finally{publish({busy:false})}
 })().finally(()=>{running=null})
 return running
}
export async function startSyncV2(){
 await hydrate();void startNutstore()
 if(timer===undefined){
  timer=window.setInterval(()=>{if(state&&(local()||!document.hidden))void tick()},4000)
  window.addEventListener('online',()=>{void tick()})
  window.addEventListener('visibilitychange',()=>{if(!document.hidden)void tick()})
 }
 if(state&&!state.paused)void tick()
}
export async function configureNutstore(input:{account:string;password:string;upload:boolean}){
 await hydrate()
 if(!state){
  if(!local())throw new Error('请先与电脑配对，再连接同一坚果云账号')
  if(status.issue==='storage')throw new Error('同步状态读取失败，请重启应用后重试')
  const fresh=makeState({group:newId(),device:newId(),key:newSecret(),verifier:newSecret(),admin:true,lan:[],cloud:CLOUD_SYNC})
  // Authentication succeeds before enabling this new sync group.
  await connectNutstore(input,fresh.credentials.group)
  if(state){await disconnectNutstore();throw new Error('文献库已切换，请重新连接')}
  state=fresh
  try{await persist()}catch(e){state=null;await disconnectNutstore();throw e}
  publish({enabled:true,message:'云文献库已启用'})
 }else await connectNutstore(input,state.credentials.group)
 // A cloud-only failed job can now retry after the user reconnects Nutstore.
 for(const job of Object.values(state.downloads))if(job.source===state.credentials.device)job.vault=true
 await persist();void startSyncV2()
}
export async function createSyncV2Invite():Promise<string>{
 if(!local())throw new Error('请在电脑端创建配对邀请')
 await hydrate()
 if(!state){
  if(status.issue==='storage')throw new Error('同步状态读取失败，请重启应用后重试')
  state=makeState({group:newId(),device:newId(),key:newSecret(),verifier:newSecret(),admin:true,lan:[],cloud:CLOUD_SYNC})
  await persist()
 }
 if(!state.credentials.admin)throw new Error('仅管理员设备可以生成配对码')
 const s=state;await refreshLan(s)
 const invite:Invite={format:'paperead-sync-v2',group:s.credentials.group,key:s.credentials.key,invite:newId(),verifier:newSecret(),lan:s.credentials.lan,expires:Date.now()+300000}
 let count=0
 for(const route of ['lan','cloud'] as const){
  try{const c=await clientFor(s,route);if(c){await c.initialize();await c.request('POST','/invite',{id:invite.invite,verifier:invite.verifier});count++}}catch{}
 }
 if(!count)throw new Error('无法建立配对服务，请检查电脑网络')
 await persist();publish({enabled:true,message:'配对码有效期 5 分钟'});void startSyncV2()
 return JSON.stringify(invite)
}
/** Reconnect only after a newly issued, authenticated invite succeeds.
 * Preserve locally stored originals, marks, and the previous group snapshot. */
export async function joinSyncV2(raw:string,reconnect=false){
 await hydrate()
 if(local())throw new Error('请在手机或平板上连接电脑')
 if(pairing)throw new Error('正在连接，请稍候')
 const old=state
 if(old&&!reconnect)throw new Error('此设备已配对，请先选择重新连接')
 if(!old&&status.issue==='storage')throw new Error('同步状态读取失败，请重启应用后重试')
 let invite:Invite
 try{
  if(raw.length>12000)throw new Error()
  invite=JSON.parse(raw) as Invite
 }catch{throw new Error('配对码无效，请复制电脑上新的配对码')}
 if(!invite||invite.format!=='paperead-sync-v2'||!Number.isFinite(invite.expires)||!/^[a-f0-9]{64}$/.test(invite.key)||!/^[a-f0-9]{64}$/.test(invite.verifier)||!isId(invite.group)||!isId(invite.invite)||!Array.isArray(invite.lan))throw new Error('配对码无效，请扫描电脑上的二维码')
 if(invite.expires<Date.now())throw new Error('配对码已过期，请在电脑上刷新')
 pairing=true
 try{
  // Wait out the running exchange; prevent the timer from mutating the old state.
  if(running)await running
  const device=newId()
  const credentials:Credentials={group:invite.group,device,key:invite.key,verifier:await mac(invite.verifier,'device:'+device),admin:false,lan:invite.lan.filter(x=>typeof x==='string'&&allowedLan(x)).slice(0,12),cloud:CLOUD_SYNC}
  const fresh=makeState(credentials)
  const results=await Promise.all((['lan','cloud'] as const).map(async route=>{
   const c=await clientFor(fresh,route);if(!c)return false
   try{await c.request('POST','/join',{device:credentials.device},{invite:{actor:invite.invite,verifier:invite.verifier}});return true}catch{
    // A response may be lost after the server accepted the invite. Verify the new identity.
    try{await c.request('GET','/events?after=0');return true}catch{return false}
   }
  }))
  if(!results.some(Boolean))throw new Error('连接失败，请在电脑上刷新二维码并确认网络可用')
  // Do not discard old metadata, even if the user explicitly connects a different group.
  await saveTail.catch(()=>undefined)
  if(old)await dbPut('state','backup:'+old.credentials.group,old)
  const saved=old?.credentials.group===invite.group?old:await dbGet<State>('state','backup:'+invite.group)
  if(saved?.credentials.key===invite.key){
   // Same library, new device credentials. Keep local identity mappings and encrypted history.
   const previous=JSON.parse(JSON.stringify(saved)) as State
   Object.assign(fresh,previous,{credentials,paused:false,outbox:{},served:{}})
   delete fresh.records['address:'+previous.credentials.device]
   for(const job of Object.values(fresh.downloads)){job.requestedAt=0;job.transfer=newId();job.directFallback=false}
   for(const [key,op] of Object.entries(fresh.records)){
    if(op.kind==='request'||op.kind==='rtc'){delete fresh.records[key];continue}
    // Old pending operations must be signed by the new device, not silently dropped.
    const pending=previous.outbox[op.id]
    if(pending&&!op.ephemeral&&op.actor===previous.credentials.device)await emit(fresh,key,op.kind,op.value,!!op.deleted)
    if(op.kind==='doc'&&!op.deleted&&fresh.docs[key.slice(4)]&&(op.value as Doc).owner===previous.credentials.device){
     const value={...(op.value as Doc),owner:device};await emit(fresh,key,'doc',value);baseline(fresh,key,value)
    }
   }
  }
  // Commit the new state first; failed pairing leaves the old library and credentials untouched.
  await dbPut('state','current',fresh)
  state=fresh;applied.clear();lastLan=lastScan=lastHeartbeat=0;previousRoute=null;authorizationFailures=0
  if(old){
   for(const transfer of directSessions.keys())closeDirect(transfer)
   await publishNativeState({...old,paused:true})
  }
  void publishNativeState(fresh)
  publishCatalog(fresh);publish({enabled:true,issue:undefined,route:null,lastSync:0,message:'配对成功'});changed()
 }finally{pairing=false}
 void startSyncV2()
}
export async function revokeSyncV2Device(id:string){
 if(!state?.credentials.admin||!state.peers[id])throw new Error('无权移除设备')
 state.peers[id].revoked=true;pruneDirect(state);await persist();void tick()
}

export function syncV2Peers(){return state?Object.keys(state.peers).filter(id=>!state!.peers[id].revoked):[]}
export function syncV2PeerOnline(id:string){const op=state?.records['address:'+id];return Boolean(op&&!op.deleted&&Number((op.value as {at?:number})?.at)>Date.now()-85000)}
export async function setSyncV2Paused(paused:boolean){if(!state)return;state.paused=paused;if(paused)for(const transfer of directSessions.keys())closeDirect(transfer);await persist();if(paused)await publishNativeState(state);publish({message:paused?'已暂停同步':'正在恢复同步'});if(!paused)void tick()}
export async function moveSyncV2Placeholder(id:string,folderId:string|null):Promise<boolean>{
 if(!state)return false
 const g=id.replace(/^syncv2-/,'')
 if(!state.records[docKey(g)])return false
 await emit(state,membershipKey(g),'membership',folderId?folderForLocal(state,folderId):null)
 await persist();publishCatalog(state);void tick();return true
}
export async function trashSyncV2Doc(id:string):Promise<boolean>{
 if(!state)return false
 const g=isSyncV2Placeholder(id)?id.slice(7):docForLocal(state,id)
 if(!state.records[docKey(g)])return false
 // Trash is reversible and globally synchronized; never erase physical file on other devices.
 const original=entityValue<Doc>(state,docKey(g))
 if(!original)return false
 await emit(state,docKey(g),'doc',original,true);await persist();publishCatalog(state);void tick();return true
}
export function syncV2Trash(){return state?Object.values(state.records).filter(op=>op.kind==='doc'&&op.deleted&&op.value).map(op=>({id:op.key.slice(4),title:(op.value as Doc).title})):[]}
export async function restoreSyncV2Doc(id:string){if(!state)return;const old=state.records[docKey(id)];if(old?.deleted&&old.value){await emit(state,docKey(id),'doc',old.value);await persist();publishCatalog(state);void tick()}}
export async function syncV2ForgetCached(id:string){if(!state)return;const g=docForLocal(state,id);delete state.docs[g];delete state.hashes[id];await persist();publishCatalog(state)}

export function syncV2Managed(id:string){if(!state)return false;const g=isSyncV2Placeholder(id)?id.slice(7):docForLocal(state,id);return !!state.records[docKey(g)]}

/** Explicit portable workspace package operations. Never expose the paired group key. */
export async function workspaceTransferReady(){
 await hydrate();return !!state&&!state.paused
}
export async function encryptPairedWorkspaceTransfer(plain:Uint8Array){
 await hydrate();const s=state
 if(!s||s.paused)throw new Error('请先完成设备配对并恢复同步')
 const {sealWorkspacePackage}=await import('./workspaceTransferCrypto')
 const packet=await sealWorkspacePackage(s.credentials.group,s.credentials.key,plain)
 if(state!==s||s.paused)throw new Error('设备配对状态已更改')
 return packet
}
export async function decryptPairedWorkspaceTransfer(packet:Uint8Array){
 await hydrate();const s=state
 if(!s||s.paused)throw new Error('请先完成设备配对并恢复同步')
 const {unsealWorkspacePackage}=await import('./workspaceTransferCrypto')
 const plain=await unsealWorkspacePackage(s.credentials.group,s.credentials.key,packet)
 if(state!==s||s.paused)throw new Error('设备配对状态已更改')
 return plain
}


let workspaceSendBusy=false, workspaceWatchBusy=false, lastWorkspaceWatchCheck=0
const workspaceFetches=new Set<string>()
export function workspaceRelayView(){
 const s=state
 if(!s||!local())return {peers:[] as string[],offers:[] as WorkspaceOffer[],watch:null as WorkspaceWatch|null}
 const peers=Object.keys(s.peers).filter(id=>workspacePeer(s,id))
 const offers=Object.values(s.records).filter((op):op is SyncOp&{value:WorkspaceOffer}=>validWorkspaceOffer(op,s.credentials)&&!s.peers[op.actor]?.revoked)
  .map(op=>op.value).sort((a,b)=>b.expires-a.expires)
 return {peers,offers,watch:s.workspaceWatch??null}
}
function workspacePeer(s:State,target:string,requireCapability=true){
 const advertised=s.records['address:'+target]
 return state===s&&!s.paused&&s.credentials.cloud===CLOUD_SYNC&&
  !!s.peers[target]&&!s.peers[target].revoked&&target!==s.credentials.device&&
  (!requireCapability||(advertised?.actor===target&&!advertised.deleted&&
   (advertised.value as {workspaceTransfer?:number}|undefined)?.workspaceTransfer===1))
}
export async function sendPairedWorkspaceRelay(plain:Uint8Array,target:string,active:()=>boolean=()=>true){
 await hydrate();const s=state
 if(!s||!local()||!workspacePeer(s,target)||workspaceSendBusy||!active())throw new Error('选择有效的已配对设备并确认云端同步已开启')
 workspaceSendBusy=true
 try{
  const packet=await encryptPairedWorkspaceTransfer(plain)
  const c=await clientFor(s,'cloud')
  if(!c||!workspacePeer(s,target)||!active())throw new Error('加密中转服务暂不可用')
  const clock=++s.clock;await persist()
  return await uploadWorkspacePackage(c,packet,target,clock,()=>workspacePeer(s,target)&&active())
 }finally{workspaceSendBusy=false}
}
export async function fetchPairedWorkspaceRelay(o:WorkspaceOffer){
 await hydrate();const s=state
 if(!s||!local()||s.paused||s.credentials.cloud!==CLOUD_SYNC)throw new Error('请先恢复设备同步')
 const op=s.records['workspace:'+o.transfer+':'+s.credentials.device]
 if(!op||!validWorkspaceOffer(op,s.credentials)||!workspacePeer(s,o.source,false))throw new Error('工作区传输不可用')
 o=op.value
 const fetchId=s.credentials.group+':'+o.transfer
 if(workspaceFetches.has(fetchId))throw new Error('此工作区文件正在接收，请稍后')
 workspaceFetches.add(fetchId)
 try{
 const key=['workspace-package',s.credentials.group,o.transfer]
 const active=()=>workspacePeer(s,o.source,false)&&state===s&&o.expires>Date.now()
 let packet:Uint8Array
 const cached=await dbGet<Blob>('chunks',key)
 const c=await clientFor(s,'cloud')
 if(cached){
  packet=new Uint8Array(await cached.arrayBuffer())
  if(packet.byteLength!==o.size||await sha256(new Uint8Array(packet))!==o.hash)throw new Error('本机工作区传输缓存校验失败')
 }else{
  if(!c)throw new Error('加密中转服务暂不可用')
  packet=await fetchWorkspacePackage(c,o,active)
  if(!active())throw new Error('配对状态已改变')
  await dbPut('chunks',key,new Blob([new Uint8Array(packet)]))
 }
 // ACK only after the verified encrypted package is durable in local IndexedDB.
 const plain=await decryptPairedWorkspaceTransfer(packet)
 if(c&&active())await acknowledgeWorkspacePackage(c,o,active)
 return plain
 }finally{workspaceFetches.delete(fetchId)}
}
export async function forgetPairedWorkspaceRelay(transfer:string){
 await hydrate();const s=state;if(!s)return
 const key='workspace:'+transfer+':'+s.credentials.device
 if(!s.records[key]||s.records[key].kind!=='workspace')return
 await dbRemove('chunks',['workspace-package',s.credentials.group,transfer])
 delete s.records[key];await persist();publish()
}
export async function enableWorkspaceAutoTransfer(input:{projectId:string;workspaceId:string;target:string;paths:string[];digest:string}){
 await hydrate();const s=state
 if(!s||!local()||!workspacePeer(s,input.target)||!input.paths.length||input.paths.length>100||
   !/^[a-f0-9]{64}$/.test(input.digest))throw new Error('工作区自动发送设置无效')
 const binding=await workspaceTransferApi.status(input.projectId)
 if(binding.root_changed||binding.workspace_id!==input.workspaceId)throw new Error('请重新明确选择工作目录')
 s.workspaceWatch={...input,paths:[...new Set(input.paths)],lastSent:Date.now()}
 await persist();publish()
}
export async function stopWorkspaceAutoTransfer(){
 await hydrate();const s=state;if(!s)return
 delete s.workspaceWatch;await persist();publish()
}
async function pumpWorkspaceWatch(s:State){
 const watch=s.workspaceWatch
 if(!watch||watch.paused||workspaceWatchBusy||workspaceSendBusy||Date.now()-lastWorkspaceWatchCheck<WORKSPACE_WATCH_INTERVAL)return
 lastWorkspaceWatchCheck=Date.now();workspaceWatchBusy=true
 const active=()=>workspacePeer(s,watch.target)&&s.workspaceWatch===watch&&!watch.paused
 try{
  if(!active()){watch.paused=true;watch.issue='配对设备或云端同步不可用';await persist();publish();return}
  const result=await runWorkspaceWatch(watch,{active,status:workspaceTransferApi.status,
   selected:workspaceTransferApi.export,send:sendPairedWorkspaceRelay})
  if(result.status==='paused'){watch.paused=true;watch.issue=result.issue;await persist();publish()}
  if(result.status==='sent'&&active()){watch.digest=result.digest;watch.lastSent=Date.now();watch.issue=undefined;await persist();publish()}
 }catch(e){
  // Missing/moved/invalid files pause the explicit watch. A transient relay
  // failure can retry at the next bounded scan; never widen the selected set.
  if(active()){
   watch.issue=e instanceof Error?e.message:'自动发送暂不可用'
   if(/文件路径|工作区或文件状态|工作目录/.test(watch.issue))watch.paused=true
   await persist().catch(()=>undefined);publish()
  }
 }finally{workspaceWatchBusy=false}
}
