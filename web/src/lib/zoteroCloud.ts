import { isNativeMobileShell } from './mobile'
import { disconnectZoteroOAuth, getZoteroOAuthStatus, listPapers, saveZoteroWebConfig, testZoteroWeb, type ZoteroItem, type ZoteroPage } from './library'
import { hasOffline, importLocalPdf, listOffline, readSyncOriginal } from './offlineStore'
import { base64,fromBase64,textBytes,newId } from './syncV2Protocol'
import { zoteroMd5 } from './zoteroMd5'

export const ZOTERO_CLOUD_CHANGED='paperead:zotero-cloud-changed'
export const ZOTERO_KEY_PAGE='https://www.zotero.org/settings/keys/new'
export type ZoteroCloudStatus={configured:boolean;verified:boolean;username:string;userId:string;libraryType:'user'|'group';groupId:string;canWrite:boolean;oauthAvailable:boolean;native:boolean;error?:string}
export type CloudZoteroItem=ZoteroItem & {attachment_unknown?:boolean;local_id?:string}
export type CloudZoteroDetails={fields:Record<string,string>;attachments:Array<{key:string;filename:string;content_type:string;available_pdf:boolean;link_mode:string}>;preview_key:string}
export type CloudZoteroCollection={key:string;name:string;parent:string;items:number}
export type CloudZoteroPage=Omit<ZoteroPage,'items'> & {items:CloudZoteroItem[]}
export type LocalZoteroPaper={id:string;title:string;authors:string;filename:string;size:number;uploaded?:boolean;partial?:boolean}
type NativeConfig={key:string;userId:string;username:string;canWrite:boolean}
type NativeReply={data?:unknown;total?:number|null;file?:string;uploaded?:boolean;attachment?:string;error?:string}
type Links=Record<string,{localId?:string;attachment?:string;uploaded?:boolean}>
let nativeConfig:NativeConfig|null=null, nativeLinks:Links={}, initialized:Promise<void>|null=null, epoch=0
const blank=():ZoteroCloudStatus=>({configured:false,verified:false,username:'',userId:'',libraryType:'user',groupId:'',canWrite:false,oauthAvailable:false,native:isNativeMobileShell()})
let current=blank()
export const zoteroCloudStatus=()=>current
function publish(value:ZoteroCloudStatus){current=value;window.dispatchEvent(new Event(ZOTERO_CLOUD_CHANGED))}
function db():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open('paperead-zotero-cloud-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('local');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function get<T>(key:string):Promise<T|undefined>{const d=await db();try{return await new Promise((resolve,reject)=>{const r=d.transaction('local').objectStore('local').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}finally{d.close()}}
async function put(key:string,value:unknown){const d=await db();try{await new Promise<void>((resolve,reject)=>{const t=d.transaction('local','readwrite');t.objectStore('local').put(value,key);t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error)})}finally{d.close()}}
async function localKey(){let key=await get<CryptoKey>('key');if(!key){key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);await put('key',key)}return key}
async function storeNative(c:NativeConfig){const key=await localKey(),iv=crypto.getRandomValues(new Uint8Array(12)),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:textBytes('paperead-zotero-cloud-local-v1')},key,textBytes(JSON.stringify(c)));await put('config',{iv,cipher})}
function permission(info:any){return info?.access?.user?.write===true}
function errorText(e:unknown){return typeof e==='string'?e:e instanceof Error?e.message:'Zotero 暂时不可用'}
let requestTail:Promise<unknown>=Promise.resolve()
async function nativeRequest<T=NativeReply>(c:NativeConfig,action:string,args:Record<string,unknown>={}):Promise<T>{
 const run=async()=>{const {invoke}=await import('@tauri-apps/api/core');return invoke<T>('zotero_cloud_request',{request:{action,api_key:c.key,user_id:c.userId,...args}})}
 const next=requestTail.catch(()=>undefined).then(run);requestTail=next;return next
}
function nativeDisplay(c:NativeConfig,verified=true,error?:string):ZoteroCloudStatus{return {configured:true,verified,username:c.username,userId:c.userId,libraryType:'user',groupId:'',canWrite:c.canWrite&&verified,oauthAvailable:false,native:true,error}}
async function verifyNative(c:NativeConfig){
 const info=await nativeRequest<any>(c,'verify')
 const id=String(info?.userID??'')
 if(!/^\d{1,20}$/.test(id))throw new Error('API Key 无法识别 Zotero 用户')
 if(info?.access?.user?.library!==true&&info?.access?.user?.write!==true)throw new Error('API Key 没有个人文献库读取权限')
 const next={...c,userId:id,username:String(info?.username||id),canWrite:permission(info)}
 return next
}
export async function refreshZoteroCloud(){
 const version=++epoch
 if(isNativeMobileShell()){
  try{
   const saved=await get<{iv:Uint8Array;cipher:ArrayBuffer}>('config')
   if(!saved){if(version===epoch){nativeConfig=null;publish(blank())}return current}
   const secret=await get<CryptoKey>('key');if(!secret)throw new Error('本机授权无法读取，请重新连接')
   const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(saved.iv),additionalData:textBytes('paperead-zotero-cloud-local-v1')},secret,saved.cipher)
   const c=JSON.parse(new TextDecoder().decode(decoded)) as NativeConfig
   if(version!==epoch)return current
   nativeConfig=c;nativeLinks=await get<Links>('links:'+c.userId)??{};publish(nativeDisplay(c,false))
   const next=await verifyNative(c)
   if(version===epoch){nativeConfig=next;if(next.userId!==c.userId)nativeLinks=await get<Links>('links:'+next.userId)??{};await storeNative(next);publish(nativeDisplay(next))}
  }catch(e){if(version===epoch)publish(nativeConfig?nativeDisplay(nativeConfig,false,errorText(e)):{...blank(),error:errorText(e)})}
 }else{
  try{
   const status=await getZoteroOAuthStatus(),w=status.web
   const initial:ZoteroCloudStatus={configured:w.configured,verified:false,username:w.username||w.user_id,userId:w.user_id,libraryType:w.library_type,groupId:w.group_id,canWrite:false,oauthAvailable:status.oauth.configured,native:false}
   if(version!==epoch)return current
   publish(initial)
   if(w.configured){
    try{const info=await testZoteroWeb();if(version===epoch)publish({...initial,verified:true,username:info.username||initial.username,canWrite:w.library_type==='user'&&permission(info)})}
    catch(e){if(version===epoch)publish({...initial,error:errorText(e)})}
   }
  }catch(e){if(version===epoch)publish({...blank(),error:errorText(e)})}
 }
 return current
}
export function startZoteroCloud(){if(!initialized)initialized=refreshZoteroCloud().then(()=>undefined);return initialized}
export async function connectZoteroCloud(apiKey:string){
 const key=apiKey.trim();if(!key||key.length>128||/\s/.test(key))throw new Error('请输入有效 Zotero API Key')
 const version=++epoch
 if(isNativeMobileShell()){
  const config=await verifyNative({key,userId:'',username:'',canWrite:false})
  if(version!==epoch)throw new Error('连接已取消')
  await storeNative(config);nativeConfig=config;nativeLinks=await get<Links>('links:'+config.userId)??{};publish(nativeDisplay(config))
 }else{
  const w=await saveZoteroWebConfig({api_key:key,user_id:'',library_type:'user',group_id:''})
  if(version!==epoch)throw new Error('连接已取消')
  publish({configured:true,verified:true,username:w.username||w.user_id,userId:w.user_id,libraryType:'user',groupId:'',canWrite:!!w.can_write,oauthAvailable:current.oauthAvailable,native:false})
 }
 return current
}
export async function disconnectZoteroCloud(){
 epoch++
 if(isNativeMobileShell()){await put('config',null);nativeConfig=null;nativeLinks={}}
 else await disconnectZoteroOAuth()
 publish({...blank(),oauthAvailable:current.oauthAvailable})
}
function nativeActive(){if(!nativeConfig||!current.verified)throw new Error('请连接并验证 Zotero 账户');return nativeConfig}
function localMap(c:NativeConfig){return 'links:'+c.userId}
async function updateLink(c:NativeConfig,key:string,value:{localId?:string;attachment?:string;uploaded?:boolean}){
 if(nativeConfig!==c)throw new Error('Zotero 账户已更改')
 nativeLinks={...nativeLinks,[key]:value};await put(localMap(c),nativeLinks)
}
function rowKey(item:any){return String(item?.key||item?.data?.key||'')}
function pdfAttachment(item:any){const d=item?.data||{};return d.itemType==='attachment'&&d.linkMode!=='linked_file'&&d.linkMode!=='linked_url'&&typeof d.md5==='string'&&!!d.md5&&(d.contentType==='application/pdf'||/\.pdf$/i.test(d.filename||''))?{key:rowKey(item),filename:String(d.filename||'paper.pdf')}:null}
function normalize(item:any):CloudZoteroItem{
 const d=item.data||{},year=String(d.date||'').match(/(?:19|20)\d{2}/),key=rowKey(item)
 const attachment=pdfAttachment(item)
 const authors=(Array.isArray(d.creators)?d.creators:[]).map((x:any)=>String(x.name||[x.firstName,x.lastName].filter(Boolean).join(' '))).filter(Boolean).join(', ')
 const linked=nativeLinks['remote:'+key]
 return {key,title:String(d.title||d.filename||'未命名文献'),authors,year:year?Number(year[0]):null,item_type:String(d.itemType||''),publication:String(d.publicationTitle||d.proceedingsTitle||d.bookTitle||''),doi:String(d.DOI||''),url:String(d.url||''),date_added:String(d.dateAdded||''),pdf:attachment,attachment_unknown:d.itemType!=='attachment',imported:!!linked?.localId,local_id:linked?.localId}
}
async function desktopJson<T>(path:string,init?:RequestInit):Promise<T>{
 const r=await fetch(path,init);const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(typeof data.detail==='string'?data.detail:'Zotero 请求失败');return data
}
export async function zoteroCloudCollections():Promise<CloudZoteroCollection[]>{
 if(!isNativeMobileShell())return (await desktopJson<{collections:CloudZoteroCollection[]}>('/api/zotero/web/collections')).collections
 const c=nativeActive();const out:CloudZoteroCollection[]=[]
 for(let start=0;start<5000;start+=50){
  const reply=await nativeRequest(c,'collections',{start});if(nativeConfig!==c)throw new Error('Zotero 账户已更改')
  const rows=Array.isArray(reply.data)?reply.data:[]
  for(const item of rows){const d=item.data||{};out.push({key:rowKey(item),name:String(d.name||''),parent:d.parentCollection?String(d.parentCollection):'',items:Number(item.meta?.numItems||0)})}
  if(rows.length<50||reply.total!=null&&out.length>=reply.total)break
 }
 return out
}
export async function zoteroCloudItems(params:{collection:string;q:string;start:number;refresh?:boolean}):Promise<CloudZoteroPage>{
 if(!isNativeMobileShell()){
  const q=new URLSearchParams({collection:params.collection,q:params.q,start:String(params.start),limit:'50',refresh:params.refresh?'1':'0'})
  return desktopJson<CloudZoteroPage>('/api/zotero/web/browse?'+q)
 }
 const c=nativeActive(),reply=await nativeRequest(c,'items',{collection:params.collection,q:params.q,start:params.start})
 if(nativeConfig!==c)throw new Error('Zotero 账户已更改')
 const rows=Array.isArray(reply.data)?reply.data:[]
 const items=rows.filter(item=>item.data&&!['note','annotation'].includes(item.data.itemType))
  .filter(item=>item.data.itemType!=='attachment'||item.data.contentType==='application/pdf'||/\.pdf$/i.test(item.data.filename||'')).map(normalize)
 for(const item of items)if(item.local_id&&!await hasOffline(item.local_id)){item.local_id=undefined;item.imported=false}
 const total=reply.total??params.start+rows.length
 return {items,total,start:params.start,limit:50,has_more:reply.total!=null?params.start+rows.length<reply.total:rows.length===50}
}
export async function zoteroCloudDetails(item:CloudZoteroItem):Promise<CloudZoteroDetails>{
 if(!isNativeMobileShell())return desktopJson<CloudZoteroDetails>('/api/zotero/web/cloud-details?key='+encodeURIComponent(item.key))
 const c=nativeActive(),reply=await nativeRequest(c,'item',{item_key:item.key})
 if(nativeConfig!==c)throw new Error('Zotero 账号已更改')
 const top=reply.data as any,d=top?.data||{}
 if(rowKey(top)!==item.key||d.parentItem)throw new Error('Zotero 文献不存在')
 const children:any[]=d.itemType==='attachment'?[top]:[]
 if(d.itemType!=='attachment')for(let start=0;start<5000;start+=50){
  const page=await nativeRequest(c,'children',{item_key:item.key,start})
  if(nativeConfig!==c)throw new Error('Zotero 账号已更改')
  const rows=Array.isArray(page.data)?page.data:[]
  children.push(...rows.filter(x=>x.data?.parentItem===item.key))
  if(rows.length<50||page.total!=null&&start+rows.length>=page.total)break
 }
 const attachments=children.filter(x=>x.data?.itemType==='attachment').map(x=>({key:rowKey(x),filename:String(x.data.filename||x.data.title||''),content_type:String(x.data.contentType||''),available_pdf:!!pdfAttachment(x),link_mode:String(x.data.linkMode||'')}))
 const fields:Record<string,string>={}
 for(const name of ['date','volume','issue','pages','publisher','place','language','ISBN','ISSN','abstractNote','edition','dateAdded','dateModified'])fields[name]=String(d[name]||'')
 return {fields,attachments,preview_key:attachments.find(x=>x.available_pdf)?.key||''}
}
function boundedUtf8(value:string,limit:number){
 const encoder=new TextEncoder();let result='',used=0
 for(const ch of value){const size=encoder.encode(ch).length;if(used+size>limit)break;used+=size;result+=ch}
 return result
}
function pdfName(name:string){
 const clean=name.replace(/[\\/\u0000-\u001f]/g,'_').replace(/\.pdf$/i,'')||'paper'
 return (boundedUtf8(clean,175)||'paper')+'.pdf'
}
export async function zoteroCloudPreview(item:CloudZoteroItem):Promise<{blob:Blob;filename:string}>{
 if(!isNativeMobileShell()){
  const r=await fetch('/api/zotero/web/cloud-pdf?key='+encodeURIComponent(item.key),{cache:'no-store',signal:AbortSignal.timeout(120000)})
  if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.detail||'Zotero 云端 PDF 不可访问')}
  return {blob:await r.blob(),filename:pdfName(item.pdf?.filename||item.title)}
 }
 const c=nativeActive();let attachment=item.pdf
 if(!attachment){
  if(item.item_type==='attachment')throw new Error('此 PDF 未存于 Zotero 文件存储（可能仅在本机或 WebDAV）')
  for(let start=0;start<500;start+=50){const reply=await nativeRequest(c,'children',{item_key:item.key,start});const rows=Array.isArray(reply.data)?reply.data:[]
   attachment=rows.map(pdfAttachment).find(Boolean)||null;if(attachment||rows.length<50)break}
 }
 if(!attachment)throw new Error('此文献没有可下载的 Zotero PDF（可能仅在本机或 WebDAV）')
 const reply=await nativeRequest(c,'file',{item_key:attachment.key})
 if(nativeConfig!==c||typeof reply.file!=='string')throw new Error('Zotero 附件下载失败')
 return {blob:new Blob([new Uint8Array(fromBase64(reply.file))],{type:'application/pdf'}),filename:pdfName(attachment.filename)}
}
export async function zoteroCloudDownload(item:CloudZoteroItem,preview?:{blob:Blob;filename:string}):Promise<string>{
 if(item.local_id)return item.local_id
 if(!isNativeMobileShell()){
  const report=await desktopJson<{papers:{id:string}[];errors:string[]}>('/api/zotero/web/download-selected',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({keys:[item.key]})})
  if(!report.papers.length)throw new Error(report.errors?.[0]||'未下载到可用 PDF')
  return report.papers[0].id
 }
 const c=nativeActive(),existing=nativeLinks['remote:'+item.key]?.localId
 if(existing&&await hasOffline(existing))return existing
 const file=preview||await zoteroCloudPreview(item)
 if(nativeConfig!==c)throw new Error('Zotero 账户已更改')
 const imported=await importLocalPdf(new File([file.blob],file.filename,{type:'application/pdf'}),{title:item.title,authors:item.authors})
 await updateLink(c,'remote:'+item.key,{localId:imported.id})
 return imported.id
}
export async function zoteroLocalPapers():Promise<LocalZoteroPaper[]>{
 if(!isNativeMobileShell())return (await listPapers()).filter(p=>p.file_url&&/\.pdf$/i.test(p.filename)).map(p=>({id:p.id,title:p.title,authors:p.authors,filename:p.filename,size:p.size,uploaded:!!(p as any).zotero_pdf_key}))
 const rows=await listOffline(),downloaded=new Set(Object.values(nativeLinks).map(v=>v.localId).filter(Boolean))
 return rows.filter(p=>p.hasPdf&&p.source!=='markdown').map(p=>({id:p.id,title:p.title,authors:p.authors,filename:pdfName(p.filename||p.title),size:p.bytes,uploaded:!!nativeLinks['local:'+p.id]?.uploaded||downloaded.has(p.id),partial:!!nativeLinks['local:'+p.id]?.attachment&&!nativeLinks['local:'+p.id]?.uploaded}))
}
export async function zoteroCloudUpload(paper:LocalZoteroPaper,collection:string):Promise<void>{
 if(paper.uploaded)throw new Error('此文件已关联 Zotero')
 if(!current.canWrite)throw new Error('当前账户没有个人库写入权限')
 if(!isNativeMobileShell()){
  const report=await desktopJson<{pdf_uploaded:number;errors:string[]}>('/api/zotero/web/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paper_ids:[paper.id],collection})})
  if(!report.pdf_uploaded)throw new Error(report.errors?.[0]||'未上传新 PDF（可能已有 Zotero 关联）')
  return
 }
 const c=nativeActive(),blob=await readSyncOriginal(paper.id)
 if(!blob||blob.size>25*1024*1024)throw new Error('请选择 25 MiB 以内的本机 PDF')
 const bytes=new Uint8Array(await blob.arrayBuffer()),filename=pdfName(paper.filename),existing=nativeLinks['local:'+paper.id]
 const reply=await nativeRequest(c,'upload',{file:base64(bytes),filename,title:boundedUtf8(paper.title,480),collection,item_key:existing?.attachment||'',md5:zoteroMd5(bytes),write_token:newId()})
 if(nativeConfig!==c)throw new Error('Zotero 账户已更改')
 if(reply.attachment){await updateLink(c,'local:'+paper.id,{attachment:reply.attachment,uploaded:!!reply.uploaded});if(reply.uploaded)await updateLink(c,'remote:'+reply.attachment,{localId:paper.id})}
 if(!reply.uploaded)throw new Error(reply.error||'Zotero 上传未完成，可重试此文献')
}
