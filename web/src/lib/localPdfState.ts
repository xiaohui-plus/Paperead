import type { Annotation, Folder, ReadingProgress } from './library'
export const localId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('')
export const isLocalPdf = (id: string) => id.startsWith('localpdf-')
export const isLocalMarkdown = (id: string) => id.startsWith('localmd-')
export const isLocalLibraryDocument = (id: string) => isLocalPdf(id) || isLocalMarkdown(id)
export const isLocalFolder = (id: string | null | undefined) => Boolean(id?.startsWith('localfolder-'))
interface Metadata { id:string; annotationCount:number; progress?:ReadingProgress; folderId?:string|null; snapshotInitialized?:boolean }
interface Mark { documentId:string; markId:string; annotation:Annotation }
interface State extends Metadata { annotations:Annotation[] }
const DB='paperead-mobile-pdf-state', META='documents', MARKS='marks'
const empty=(id:string):Metadata=>({id,annotationCount:0})
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,2)
    req.onupgradeneeded=()=>{
      const db=req.result,tx=req.transaction!
      const docs=db.objectStoreNames.contains(META)?tx.objectStore(META):db.createObjectStore(META,{keyPath:'id'})
      const marks=db.createObjectStore(MARKS,{keyPath:['documentId','markId']})
      marks.createIndex('byDocument','documentId')
      // Upgrade the previous local state without retaining an obsolete duplicate ink array.
      const cursor=docs.openCursor()
      cursor.onsuccess=()=>{const row=cursor.result;if(!row)return;const old=row.value as State
        if(Array.isArray(old.annotations)){for(const annotation of old.annotations) marks.put({documentId:old.id,markId:annotation.id,annotation});const {annotations,...info}=old;row.update({...info,annotationCount:annotations.length,snapshotInitialized:true})}
        row.continue()}
    }
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
  })
}
function get<T>(req:IDBRequest<T>):Promise<T>{return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})}
export async function readLocalPdfMetadata():Promise<Metadata[]>{
  const db=await open();try{return await get(db.transaction(META).objectStore(META).getAll())}finally{db.close()}
}
export async function readLocalPdfMeta(id:string):Promise<Metadata>{
  const db=await open();try{return (await get(db.transaction(META).objectStore(META).get(id)))??empty(id)}finally{db.close()}
}
export async function readLocalPdfState(id:string):Promise<State>{
  const db=await open()
  try{const tx=db.transaction([META,MARKS]);const [info,rows]=await Promise.all([get(tx.objectStore(META).get(id)),get(tx.objectStore(MARKS).index('byDocument').getAll(id))]);return {...(info??empty(id)),annotations:(rows as Mark[]).map(row=>row.annotation).sort((a,b)=>a.created_at-b.created_at)}}finally{db.close()}
}
async function write<T>(fn:(tx:IDBTransaction,resolve:(value:T)=>void,reject:(error:unknown)=>void)=>void):Promise<T>{
  const db=await open()
  try{return await new Promise((resolve,reject)=>{const tx=db.transaction([META,MARKS],'readwrite');let value:T
    tx.oncomplete=()=>resolve(value);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??new Error('本机保存失败'))
    fn(tx,result=>{value=result},error=>{reject(error);tx.abort()})
  })}finally{db.close()}
}
async function changeMeta(id:string,update:(info:Metadata)=>void):Promise<void>{
  return write<void>((tx,done,fail)=>{const store=tx.objectStore(META),req=store.get(id);req.onsuccess=()=>{try{const info=req.result??empty(id);update(info);store.put(info);done()}catch(e){fail(e)}}})
}
export async function addLocalAnnotation(id:string,input:Partial<Annotation>&Pick<Annotation,'source'|'quote'|'color'>):Promise<Annotation>{
  const now=Date.now()/1000
  const row:Annotation={block_id:'',start:0,end:0,note:'',kind:'highlight',...input,id:localId(),created_at:now,updated_at:now}
  return write<Annotation>((tx,done,fail)=>{const store=tx.objectStore(META),req=store.get(id);req.onsuccess=()=>{try{const info:Metadata=req.result??empty(id);tx.objectStore(MARKS).add({documentId:id,markId:row.id,annotation:row});store.put({...info,snapshotInitialized:true,annotationCount:info.annotationCount+1});done(row)}catch(e){fail(e)}}})
}
export async function updateLocalAnnotation(id:string,markId:string,patch:Partial<Annotation>):Promise<Annotation>{
  return write<Annotation>((tx,done,fail)=>{const store=tx.objectStore(MARKS),req=store.get([id,markId]);req.onsuccess=()=>{try{const mark=req.result as Mark|undefined;if(!mark)throw new Error('标注不存在');const row={...mark.annotation,...patch,id:markId,updated_at:Date.now()/1000};store.put({...mark,annotation:row});done(row)}catch(e){fail(e)}}})
}
export async function deleteLocalAnnotation(id:string,markId:string):Promise<void>{
  return write<void>((tx,done,fail)=>{const marks=tx.objectStore(MARKS),req=marks.get([id,markId]);req.onsuccess=()=>{if(!req.result){done();return}const store=tx.objectStore(META),info=store.get(id);info.onsuccess=()=>{try{marks.delete([id,markId]);const prev:Metadata=info.result??empty(id);store.put({...prev,annotationCount:Math.max(0,prev.annotationCount-1)});done()}catch(e){fail(e)}}}})
}
export async function seedLocalAnnotations(id:string,annotations:Annotation[]):Promise<void>{
  return write<void>((tx,done,fail)=>{const meta=tx.objectStore(META),req=meta.get(id);req.onsuccess=()=>{try{const info:Metadata=req.result??empty(id);if(info.snapshotInitialized){done();return}for(const annotation of annotations)tx.objectStore(MARKS).put({documentId:id,markId:annotation.id,annotation});meta.put({...info,annotationCount:annotations.length,snapshotInitialized:true});done()}catch(e){fail(e)}}})
}
export async function saveLocalPdfProgress(id:string,progress:ReadingProgress):Promise<void>{return changeMeta(id,info=>{info.progress=progress})}
export async function moveLocalPdf(id:string,folderId:string|null,allowLibraryFolder=false):Promise<void>{
  if(folderId&&!isLocalFolder(folderId)&&!allowLibraryFolder)throw new Error('本机文献只能移动到本机文件夹')
  return changeMeta(id,info=>{info.folderId=folderId})
}
// A mobile drag merge changes only metadata, in one IndexedDB transaction.
export async function moveLocalPdfs(ids:string[],folderId:string|null,allowLibraryFolder=false):Promise<void>{
  if(folderId&&!isLocalFolder(folderId)&&!allowLibraryFolder)throw new Error('本机文献只能移动到本机文件夹')
  const unique=[...new Set(ids)]
  return write<void>((tx,done,fail)=>{
    const store=tx.objectStore(META)
    for(const id of unique){
      const req=store.get(id)
      req.onsuccess=()=>{try{store.put({...req.result??empty(id),folderId})}catch(e){fail(e)}}
    }
    done()
  })
}
export async function removeLocalPdfState(id:string):Promise<void>{
  return write<void>((tx,done)=>{tx.objectStore(META).delete(id);const cursor=tx.objectStore(MARKS).index('byDocument').openCursor(IDBKeyRange.only(id));cursor.onsuccess=()=>{const row=cursor.result;if(row){row.delete();row.continue()}else done()}})
}
const FOLDER_KEY='paperead.mobile.localFolders.v1'
export function listLocalFolders():Folder[]{
  try{return JSON.parse(localStorage.getItem(FOLDER_KEY)||'[]') as Folder[]}catch{return []}
}
function writeFolders(rows:Folder[]){ localStorage.setItem(FOLDER_KEY,JSON.stringify(rows)) }
export function createLocalFolder(name:string):Folder{
  const list=listLocalFolders()
  const folder={id:'localfolder-'+localId(),name,created_at:Date.now()/1000,paper_count:0}
  writeFolders([...list,folder]);return folder
}
export function renameLocalFolder(id:string,name:string):Folder{
  const list=listLocalFolders(),item=list.find(f=>f.id===id)
  if(!item)throw new Error('文件夹不存在')
  const folder={...item,name};writeFolders(list.map(f=>f.id===id?folder:f));return folder
}
export async function deleteLocalFolder(id:string,papers:string[]):Promise<void>{
  // Move metadata only; never rewrite large PDF blobs.
  await moveLocalPdfs(papers,null)
  writeFolders(listLocalFolders().filter(f=>f.id!==id))
}

/** Apply a validated, authenticated sync mark by its stable ID. Local writes retain their IDs. */
export async function applySyncedAnnotation(id:string,markId:string,annotation:Annotation|null):Promise<void>{
  return write<void>((tx,done,fail)=>{
    const marks=tx.objectStore(MARKS),meta=tx.objectStore(META),req=marks.get([id,markId])
    req.onsuccess=()=>{try{const existing=req.result as Mark|undefined
      const m=meta.get(id);m.onsuccess=()=>{try{const info:Metadata=m.result??empty(id)
        if(annotation)marks.put({documentId:id,markId,annotation:{...annotation,id:markId}})
        else marks.delete([id,markId])
        meta.put({...info,snapshotInitialized:true,annotationCount:Math.max(0,info.annotationCount+(annotation&&!existing?1:!annotation&&existing?-1:0))});done()
      }catch(e){fail(e)}}
    }catch(e){fail(e)}}
  })
}

/** One IDB transaction instead of opening a database separately for each document. */
export async function readAllLocalSyncState():Promise<Map<string,State>>{
 const db=await open()
 try{const tx=db.transaction([META,MARKS]);const [meta,marks]=await Promise.all([get(tx.objectStore(META).getAll()) as Promise<Metadata[]>,get(tx.objectStore(MARKS).getAll()) as Promise<Mark[]>])
 const result=new Map<string,State>(meta.map(row=>[row.id,{...row,annotations:[]}]))
 for(const mark of marks){const row=result.get(mark.documentId)??{...empty(mark.documentId),annotations:[]};row.annotations.push(mark.annotation);result.set(mark.documentId,row)}
 return result
 }finally{db.close()}
}
