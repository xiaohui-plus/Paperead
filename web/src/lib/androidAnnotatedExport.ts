import { invoke } from '@tauri-apps/api/core'

const COMMAND='android_annotated_export'
const MAX=200*1024*1024, CHUNK=256*1024
const TOKEN=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
export type ExportMode='save'|'share'
export type ExportStatus='saved'|'chooser'|'cancelled'
export function annotatedFilename(title:string) {
  return title.replace(/\.pdf$/i,'').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g,'_').trim().slice(0,96) || 'Paperead'
}
function base64Chunk(bytes:Uint8Array):string {
  let text=''
  for(let offset=0;offset<bytes.length;offset+=8192)text+=String.fromCharCode(...bytes.subarray(offset,offset+8192))
  return btoa(text)
}
/** Transfer the produced copy in bounded chunks. No URL/path destination;
 * the platform picker or sharesheet determines where the user sends it. */
export async function exportToAndroid(bytes:Uint8Array,title:string,mode:ExportMode,
  onProgress?:(loaded:number)=>void):Promise<ExportStatus>{
  if(!bytes.length||bytes.length>MAX)throw new Error('导出副本超过 200 MB，请缩减附页图片')
  const filename=annotatedFilename(title)+'-带标记.pdf'
  const started=await invoke<{token?:string}>(COMMAND,{operation:'begin',filename,size:bytes.length})
  const token=started?.token
  if(typeof token!=='string'||!TOKEN.test(token))throw new Error('无法准备本机导出')
  try{
    for(let offset=0;offset<bytes.length;offset+=CHUNK){
      const end=Math.min(bytes.length,offset+CHUNK),data=base64Chunk(bytes.subarray(offset,end))
      const reply=await invoke<{offset?:number}>(COMMAND,{operation:'append',token,offset,data})
      if(reply?.offset!==end)throw new Error('导出缓存写入中断')
      onProgress?.(end)
    }
    const result=await invoke<{status?:ExportStatus}>(COMMAND,{operation:'finish',token,mode})
    if(!result.status||!['saved','chooser','cancelled'].includes(result.status))throw new Error('无法确认导出结果')
    return result.status
  }catch(error){
    await invoke(COMMAND,{operation:'cancel',token}).catch(()=>undefined)
    throw error
  }
}
