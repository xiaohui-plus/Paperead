/** Offline Markdown resource packages. ZIP entries are never written to the filesystem. */
import type { JSZipObject } from 'jszip'

export type MarkdownResource = {path:string;blob:Blob;image:boolean}
export type MarkdownPackage = {file:File;resources:MarkdownResource[];documentPath:string}
const MB=1024*1024
const MAX_ARCHIVE=40*MB,MAX_EXPANDED=50*MB,MAX_FILE=20*MB,MAX_ENTRIES=256
const imageTypes:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'}
const attachmentTypes:Record<string,string>={pdf:'application/pdf',txt:'text/plain',csv:'text/csv',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}
const extension=(path:string)=>path.split('.').pop()?.toLowerCase()??''

/** Strict relative paths, never URL schemes, absolute paths or parent traversal. */
export function safeMarkdownPath(path:string):string|null {
  if(!path||path.length>1024||/[\\:\u0000-\u001f\u007f<>"|?*]/.test(path)||path.startsWith('/'))return null
  const parts=path.split('/')
  if(parts.length>32||parts.some(p=>!p||p==='.'||p==='..'||p.length>255))return null
  return parts.map(p=>p.normalize('NFC')).join('/')
}
export function markdownResourcePath(href:string):string|null {
  // A real query or fragment is not part of an imported filename. Percent encoding
  // may represent spaces/Chinese filenames, but cannot introduce path separators.
  const raw=href.split(/[?#]/,1)[0].replace(/^(?:\.\/)+/,'')
  try {
    const parts=raw.split('/').map(part=>decodeURIComponent(part))
    if(parts.some(p=>p.includes('/')||p.includes('\\')))return null
    return safeMarkdownPath(parts.join('/'))
  }catch{return null}
}
export function isMarkdownImagePath(path:string){return Object.hasOwn(imageTypes,extension(path))}
function imageSignature(ext:string,data:Uint8Array){
  if(ext==='png')return data.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>data[i]===v)
  if(ext==='jpg'||ext==='jpeg')return data[0]===255&&data[1]===216&&data[2]===255
  const header=String.fromCharCode(...data.slice(0,12))
  if(ext==='gif')return /^GIF8[79]a/.test(header)
  return ext==='webp'&&header.startsWith('RIFF')&&header.slice(8,12)==='WEBP'
}
/** Limit actual decompressed bytes, not just attacker-controlled ZIP metadata. */
function boundedRead(entry:JSZipObject,limit:number):Promise<Blob>{
  return new Promise((resolve,reject)=>{
    const parts:ArrayBuffer[]=[];let total=0,done=false
    type ChunkStream={on(event:'data',callback:(chunk:Uint8Array)=>void):ChunkStream;on(event:'error',callback:(error:Error)=>void):ChunkStream;on(event:'end',callback:()=>void):ChunkStream;pause():void;resume():void}
    const stream=(entry as JSZipObject & {internalStream:(kind:'uint8array')=>ChunkStream}).internalStream('uint8array')
    stream.on('data',chunk=>{
      if(done)return
      total+=chunk.byteLength
      if(total>limit){done=true;stream.pause();reject(new Error('Markdown 资料包解压后超过大小限制'));return}
      // Copy each bounded chunk rather than retaining a reused backing buffer.
      parts.push(new Uint8Array(chunk).buffer)
    }).on('error',error=>{if(!done){done=true;reject(error)}}).on('end',()=>{if(!done){done=true;resolve(new Blob(parts))}})
    stream.resume()
  })
}
export async function readMarkdownPackage(archive:File):Promise<MarkdownPackage>{
  if(!/\.zip$/i.test(archive.name)||!archive.size||archive.size>MAX_ARCHIVE)throw new Error('请选择不超过 40 MB 的 Markdown ZIP 资料包')
  const JSZip=(await import('jszip')).default
  let zip:Awaited<ReturnType<typeof JSZip.loadAsync>>
  try{zip=await JSZip.loadAsync(await archive.arrayBuffer(),{checkCRC32:false})}catch{throw new Error('无法读取 ZIP 资料包，请检查文件或重新打包')}
  const entries=Object.values(zip.files)
  if(entries.length>MAX_ENTRIES)throw new Error('Markdown 资料包最多 256 个条目')
  const files=new Map<string,JSZipObject>()
  for(const entry of entries){
    const original=entry.unsafeOriginalName??entry.name
    const path=safeMarkdownPath(original.replace(/\/$/,''))
    if(!path||safeMarkdownPath(entry.name.replace(/\/$/,''))!==path)throw new Error('Markdown 资料包含不安全的路径')
    if(entry.dir)continue
    if(files.has(path))throw new Error('Markdown 资料包含重名路径')
    files.set(path,entry)
  }
  const documents=[...files.keys()].filter(p=>/\.(?:md|markdown)$/i.test(p)&&!p.startsWith('__MACOSX/')&&!p.split('/').some(part=>part.startsWith('.')))
  if(documents.length!==1)throw new Error('Markdown ZIP 资料包必须包含且仅包含一篇 Markdown 文档')
  const documentPath=documents[0],prefix=documentPath.includes('/')?documentPath.slice(0,documentPath.lastIndexOf('/')+1):''
  const source=await boundedRead(files.get(documentPath)!,10*MB)
  let total=source.size
  const resources:MarkdownResource[]=[]
  for(const [path,entry] of files){
    if(path===documentPath||!path.startsWith(prefix))continue
    const relative=path.slice(prefix.length),ext=extension(relative)
    if(relative.split('/').some(part=>part.startsWith('.')||part==='__MACOSX'))continue
    const image=Object.hasOwn(imageTypes,ext),type=image?imageTypes[ext]:Object.hasOwn(attachmentTypes,ext)?attachmentTypes[ext]:null
    if(!type)continue // No HTML, SVG, executable or active embedded documents.
    const blob=await boundedRead(entry,Math.min(MAX_FILE,MAX_EXPANDED-total))
    total+=blob.size
    if(image&&!imageSignature(ext,new Uint8Array(await blob.slice(0,12).arrayBuffer())))throw new Error('资料包中图片格式不正确：'+relative)
    resources.push({path:relative,blob:new Blob([blob],{type}),image})
  }
  return {file:new File([source],documentPath.split('/').pop()!,{type:'text/markdown'}),resources,documentPath}
}
export async function exportMarkdownPackage(filename:string,source:Blob,resources:MarkdownResource[]):Promise<Blob>{
  const JSZip=(await import('jszip')).default,zip=new JSZip()
  if(!safeMarkdownPath(filename)||filename.includes('/'))throw new Error('Invalid Markdown filename')
  const paths=new Set([filename])
  zip.file(filename,source)
  for(const resource of resources){
    if(safeMarkdownPath(resource.path)!==resource.path||paths.has(resource.path))throw new Error('Invalid Markdown resource path')
    paths.add(resource.path);zip.file(resource.path,resource.blob)
  }
  return zip.generateAsync({type:'blob',compression:'DEFLATE'})
}
