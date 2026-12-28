/** Local supplement sheets are deliberately NOT PDF page indices or annotations.
 * Original bytes/anchors remain untouched. This separate data is scoped to an
 * exact library document and survives closing/reopening the tablet app. */
import type { PdfStroke } from './library'
export type SupplementTemplate='blank'|'ruled'|'grid'
export type SupplementPosition='before'|'after'|'end'
export interface SupplementPage {
  id:string;paperId:string;anchorPage:number;position:SupplementPosition;createdAt:number
  template:SupplementTemplate;width:595;height:842;strokes:PdfStroke[];image?:Blob
}
export const SUPPLEMENT_TEMPLATES:Record<SupplementTemplate,string>={blank:'空白',ruled:'横线',grid:'方格'}
export const SUPPLEMENT_POSITIONS:Record<SupplementPosition,string>={before:'当前原页前',after:'当前原页后',end:'文档末尾'}
const DB='paperead-tablet-supplements', STORE='pages'
let opening:Promise<IDBDatabase>|null=null
const writes=new Map<string,{paperId:string;promise:Promise<void>}>()
const failedWrites=new Map<string,string>()
function queuedWrite(paperId:string,id:string,action:()=>Promise<void>,trackFailure=true):Promise<void>{
  const promise=(writes.get(id)?.promise??Promise.resolve()).catch(()=>{}).then(action)
  const entry={paperId,promise};writes.set(id,entry)
  const done=()=>{if(writes.get(id)===entry)writes.delete(id)}
  void promise.then(()=>{failedWrites.delete(id);done()},()=>{if(trackFailure)failedWrites.set(id,paperId);done()})
  return promise
}
function open():Promise<IDBDatabase>{
  if(opening)return opening
  opening=new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB,1)
    request.onupgradeneeded=()=>{const db=request.result;const store=db.createObjectStore(STORE,{keyPath:'id'});store.createIndex('paperId','paperId',{unique:false})}
    request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();opening=null};resolve(db)}
    request.onerror=()=>{opening=null;reject(request.error??new Error('附页储存不可用'))}
    request.onblocked=()=>{opening=null;reject(new Error('附页储存更新被另一窗口阻塞'))}
  })
  return opening
}
const positionOrder:Record<SupplementPosition,number>={before:0,after:1,end:2}
export function orderedSupplementPages(pages:SupplementPage[]):SupplementPage[]{
  return [...pages].sort((a,b)=>(a.position==='end'?Infinity:a.anchorPage)-(b.position==='end'?Infinity:b.anchorPage) || positionOrder[a.position]-positionOrder[b.position] || a.createdAt-b.createdAt || a.id.localeCompare(b.id))
}
const validPage=(p:SupplementPage)=>!!p&&typeof p.id==='string'&&typeof p.paperId==='string'&&Number.isInteger(p.anchorPage)&&p.anchorPage>0&&Object.hasOwn(SUPPLEMENT_POSITIONS,p.position)&&Object.hasOwn(SUPPLEMENT_TEMPLATES,p.template)&&Number.isFinite(p.createdAt)&&p.width===595&&p.height===842&&Array.isArray(p.strokes)
export async function listSupplementPages(paperId:string):Promise<SupplementPage[]>{
  if(!paperId)return []
  // Export/reopen must not race immediately after a pen release. Read only
  // committed state after all queued writes for this exact document.
  await Promise.all([...writes.values()].filter(w=>w.paperId===paperId).map(w=>w.promise))
  if([...failedWrites.values()].includes(paperId))throw new Error('存在未保存的附页修改，请在阅读器重试保存后再导出。')
  return listSavedSupplementPages(paperId)
}
/** Reader recovery reads durable pages and overlays its retained unsaved drafts. */
export async function listSavedSupplementPages(paperId:string):Promise<SupplementPage[]>{
  if(!paperId)return []
  await Promise.allSettled([...writes.values()].filter(w=>w.paperId===paperId).map(w=>w.promise))
  const db=await open()
  return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readonly'),req=tx.objectStore(STORE).index('paperId').getAll(paperId)
    req.onsuccess=()=>resolve(orderedSupplementPages((req.result as SupplementPage[]).filter(p=>validPage(p)&&p.paperId===paperId)))
    req.onerror=()=>reject(req.error??new Error('读取附页失败'))
  })
}
export function makeSupplementPage(paperId:string,anchorPage:number,position:SupplementPosition,template:SupplementTemplate):SupplementPage {
  if(!paperId||!Number.isInteger(anchorPage)||anchorPage<1||!Object.hasOwn(SUPPLEMENT_POSITIONS,position)||!Object.hasOwn(SUPPLEMENT_TEMPLATES,template))throw new Error('无效附页位置')
  return {id:crypto.randomUUID(),paperId,anchorPage,position,template,createdAt:Date.now(),width:595,height:842,strokes:[]}
}
/** A complete transaction must succeed before the caller considers ink saved. */
export async function putSupplementPage(page:SupplementPage):Promise<void>{
  if(!validPage(page))throw new Error('无效附页')
  return queuedWrite(page.paperId,page.id,async()=>{const db=await open()
  return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite'),store=tx.objectStore(STORE),req=store.get(page.id)
    req.onsuccess=()=>{if(req.result&&req.result.paperId!==page.paperId){tx.abort();return}store.put(page)}
    tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error??new Error('附页保存失败'))
  })})
}
export async function deleteSupplementPage(paperId:string,id:string):Promise<void>{
  return queuedWrite(paperId,id,async()=>{const db=await open()
  return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite'),store=tx.objectStore(STORE),req=store.get(id)
    req.onsuccess=()=>{if(req.result?.paperId===paperId)store.delete(id);else tx.abort()}
    tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error??new Error('附页删除失败'))
  })},false)
}
/** Width of the local writing guides in PDF points. Shared with export. */
export const SUPPLEMENT_GUIDE_SPACING=24
export const SUPPLEMENT_GUIDE_COLOR='#dce5ed'
