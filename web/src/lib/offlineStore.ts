/**
 * 手机端离线库。
 *
 * 把「电脑已解析好的结果」整篇搬到本机：blocks JSON（含译文与高亮）、PDF 本体、
 * 缩略图和正文里的图片。离开电脑后阅读器直接读这里，不再请求服务器。
 *
 * 手机上只改译文（`saveOfflineBlocks`），不回传电脑，避免和电脑端的数据分叉。
 */
import type { Annotation } from './library';
import { readMarkdownPackage, isMarkdownImagePath, safeMarkdownPath, type MarkdownResource } from './markdownPackage';
import { renderMarkdownCover, renderPdfCover, renderPdfBlobCover } from './documentCover';
import { isMobileShell } from './mobile';
import type { Block, Paper } from '../types';
import { LOCAL_PDF_INDEX_VERSION, type ExtractedPdfText, type LocalPdfMetadata } from './localPdfText';
import { isLocalPdf, isLocalMarkdown, isLocalLibraryDocument, localId, readLocalPdfMeta, readLocalPdfMetadata, readLocalPdfState, updateLocalAnnotation, removeLocalPdfState, seedLocalAnnotations } from './localPdfState';

const DB_NAME = 'paperead-offline';
const DB_VERSION = 4;
const SUMMARY_STORE = 'paperSummaries';
const STORE = 'papers';
const CHAT_STORE = 'chats';
const AI_STORE = 'readingAi';
/** 页图渲染宽度：和 PdfPages 的默认宽度一致，离线预览不用再请求 */
const PAGE_WIDTH = 1000;

export interface OfflineAsset {
  path: string;
  blob: Blob;
}

export interface OfflineRecord {
  id: string;
  title: string;
  authors: string;
  /** 服务端 `/blocks` 的原始响应；从 StoryReader 导入的是本地构造的同形状对象 */
  payload: Record<string, unknown> & { blocks?: unknown[] };
  pdf: Blob | null;
  thumb: Blob | null;
  coverRevision?: number;
  assets: OfflineAsset[];
  bytes: number;
  updatedAt: number;
  /** 来源：电脑解析的论文，或从 StoryReader 导入的书 */
  source?: 'paper' | 'storyreader' | 'markdown';
}

export interface OfflineSummary {
  id: string;
  title: string;
  authors: string;
  bytes: number;
  updatedAt: number;
  hasPdf: boolean;
  pages: number;
  source: 'paper' | 'storyreader' | 'markdown';
  filename?: string;
  folderId?: string | null;
  readPct?: number;
  annotationCount?: number;
  thumbUrl?: string | null;
  coverRevision?: number;
}

export interface DownloadProgress {
  stage: 'blocks' | 'pdf' | 'thumb' | 'pages' | 'assets' | 'done';
  done: number;
  total: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SUMMARY_STORE)) {
        const summary = db.createObjectStore(SUMMARY_STORE,{keyPath:'id'});
        // Existing libraries are migrated once. Subsequent opens read only metadata, not blocks/PDF/page rasters.
        const cursor=request.transaction!.objectStore(STORE).openCursor();
        cursor.onsuccess=()=>{const row=cursor.result;if(!row)return;const record=row.value as OfflineRecord;summary.put({...summarize(record),thumb:record.thumb});row.continue()};
      }
      if (!db.objectStoreNames.contains(CHAT_STORE)) {
        db.createObjectStore(CHAT_STORE, { keyPath: 'paperId' });
      }
      if (!db.objectStoreNames.contains(AI_STORE)) {
        const ai = db.createObjectStore(AI_STORE, { keyPath: 'id' });
        ai.createIndex('byPaper', 'paperId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打开离线库失败'));
  });
}

function finish(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('写入离线库失败'));
    tx.onabort = () => reject(tx.error ?? new Error('写入离线库已取消'));
  });
}

async function getRecord(id: string): Promise<OfflineRecord | null> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => resolve((request.result as OfflineRecord | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error('读取离线库失败'));
    });
  } finally {
    db.close();
  }
}

async function fetchBlob(url: string): Promise<Blob | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return await response.blob();
  } catch {
    return null;
  }
}

export function pageImagePath(paperId: string, page: number): string {
  return `/api/papers/${encodeURIComponent(paperId)}/page/${page}.png?width=${PAGE_WIDTH}`;
}

function collectAssetPaths(payload: { blocks?: unknown[] }): string[] {
  const paths = new Set<string>();
  for (const block of payload.blocks ?? []) {
    const path = (block as { image_path?: unknown }).image_path;
    if (typeof path === 'string' && path.startsWith('/api/')) paths.add(path);
  }
  return [...paths];
}

/** 原版 PDF 视图逐页取图；离线时同样读这些页图，不必在手机上再跑 pdf.js。 */
function collectPagePaths(paperId: string, payload: Record<string, unknown>): string[] {
  const pages = Number(payload.page_count ?? 0);
  return Array.from({ length: Math.min(Math.max(pages, 0), 500) }, (_, index) =>
    pageImagePath(paperId, index + 1),
  );
}

/** 把一篇论文从服务器下载到本机，已存在则覆盖。 */
export async function downloadPaper(
  paperId: string,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<OfflineSummary> {
  const report = (stage: DownloadProgress['stage'], done: number, total: number) =>
    onProgress?.({ stage, done, total });

  report('blocks', 0, 1);
  const response = await fetch(`/api/papers/${paperId}/blocks`);
  if (!response.ok) throw new Error(`下载解析结果失败（HTTP ${response.status}）`);
  const payload = (await response.json()) as OfflineRecord['payload'];
  report('blocks', 1, 1);

  report('pdf', 0, 1);
  const pdf = await fetchBlob(`/api/papers/${paperId}/file`);
  report('pdf', 1, 1);

  report('thumb', 0, 1);
  const thumb = await fetchBlob(`/api/papers/${paperId}/thumb.png`);
  report('thumb', 1, 1);

  const pagePaths = pdf ? [] : collectPagePaths(paperId, payload);
  const paths = collectAssetPaths(payload);
  const assets: OfflineAsset[] = [];

  report('pages', 0, pagePaths.length);
  for (let index = 0; index < pagePaths.length; index += 1) {
    const blob = await fetchBlob(pagePaths[index]);
    if (blob) assets.push({ path: pagePaths[index], blob });
    report('pages', index + 1, pagePaths.length);
  }

  report('assets', 0, paths.length);
  for (let index = 0; index < paths.length; index += 1) {
    const blob = await fetchBlob(paths[index]);
    if (blob) assets.push({ path: paths[index], blob });
    report('assets', index + 1, paths.length);
  }

  const bytes =
    new Blob([JSON.stringify(payload)]).size +
    (pdf?.size ?? 0) +
    (thumb?.size ?? 0) +
    assets.reduce((sum, asset) => sum + asset.blob.size, 0);

  const record: OfflineRecord = {
    id: paperId,
    title: String(payload.title ?? ''),
    authors: String(payload.authors ?? ''),
    payload,
    pdf,
    thumb,
    assets,
    bytes,
    updatedAt: Date.now(),
    source: 'paper',
  };

  await putRecord(record);
  if(isMobileShell()){
    try{const res=await fetch(`/api/papers/${encodeURIComponent(paperId)}/annotations`);if(res.ok){const data=await res.json() as {annotations?:Annotation[]};await seedLocalAnnotations(paperId,data.annotations??[])}}catch{/* offline annotation snapshot is best effort */}
  }

  report('done', 1, 1);
  return summarize(record);
}

async function putRecord(record: OfflineRecord): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction([STORE,SUMMARY_STORE], 'readwrite');
    tx.objectStore(STORE).put(record);
    tx.objectStore(SUMMARY_STORE).put({...summarize(record),thumb:record.thumb});
    await finish(tx);
  } finally {
    db.close();
  }
}

function summarize(record: OfflineRecord): OfflineSummary {
  return {
    id: record.id,
    title: record.title,
    authors: record.authors,
    bytes: record.bytes,
    updatedAt: record.updatedAt,
    hasPdf: record.source!=='markdown' && (Boolean(record.pdf) || record.assets.some((asset) => /\/page\/\d+\.png/.test(asset.path))),
    pages: Number(record.payload.page_count ?? 0),
    source: record.source ?? 'paper',
    coverRevision: record.coverRevision,
    filename: typeof record.payload.filename === 'string' ? record.payload.filename : undefined,
  };
}

function recordBytes(record: OfflineRecord): number {
  return (
    new Blob([JSON.stringify(record.payload)]).size +
    (record.pdf?.size ?? 0) +
    (record.thumb?.size ?? 0) +
    record.assets.reduce((sum, asset) => sum + asset.blob.size, 0)
  );
}

/** 同步包导入：直接写入一条完整离线记录，同 id 会覆盖手机上的旧副本。 */
export async function importOfflineRecord(
  record: OfflineRecord,
): Promise<OfflineSummary> {
  await putRecord(record);
  return summarize(record);
}

/**
 * 本机翻译写回：只更新这篇的 blocks 与目标语言，不动图片和 PDF。
 * 没有离线副本时静默忽略（说明用户只是在线阅读）。
 */
export async function saveOfflineBlocks(
  paperId: string,
  blocks: unknown[],
  translationLang?: string,
): Promise<void> {
  const record = await getRecord(paperId);
  if (!record) return;
  // UI blocks can contain ephemeral blob URLs. The persisted source blocks
  // retain their original asset paths; only finished translation text changes.
  const incoming = new Map((blocks as Block[]).map(b => [b.id,b]))
  const stored = (record.payload.blocks ?? []) as Block[]
  const next = stored.length ? stored.map(b => {
    const update = incoming.get(b.id)
    return update ? {...b,translated:update.translated} : b
  }) : blocks
  record.payload = {
    ...record.payload, blocks:next,
    ...(translationLang ? { translation_lang:translationLang } : {}),
  };
  record.bytes=recordBytes(record);record.updatedAt=Date.now()
  await putRecord(record)
  // Keep the active PDF/image URLs alive when refreshing the local index.
  const cached=readCache.get(paperId)
  if(cached) readCache.set(paperId,{...cached,paper:{...cached.paper,
    blocks:cached.paper.blocks.map(b=>{
      const update=incoming.get(b.id);return update?{...b,translated:update.translated}:b
    }),...(translationLang?{translation_lang:translationLang}:{})}})
}

/** Preserve an exact original block id and translation only when text and
 * page/kind match unambiguously. Keep the previous payload as a local backup. */
export function reconcileLocalPdfBlocks(previous:Block[],next:Block[]):Block[]{
  const key=(b:Block)=>[b.page,b.kind,b.text].join('\u0001')
  const old=new Map<string,Block[]>()
  for(const b of previous){const k=key(b);old.set(k,[...(old.get(k)??[]),b])}
  const nextCounts=new Map<string,number>()
  for(const b of next){const k=key(b);nextCounts.set(k,(nextCounts.get(k)??0)+1)}
  return next.map(b=>{
    const k=key(b),matches=old.get(k)
    if(matches?.length!==1||nextCounts.get(k)!==1||!b.text)return b
    const before=matches[0]
    // Old translations of flattened fractions or subscripts may be incorrect
    // even when the raw PDF text is identical. Archive these instead of
    // attaching them to a newly verified mathematical structure.
    const verifiedMath=(block:Block)=>JSON.stringify((block.inline_math??[]).filter(m=>m.latex&&!m.fallback).map(m=>[m.start,m.end,m.latex]))
    if(before.translated&&verifiedMath(before)!==verifiedMath(b))return b
    return {...b,id:before.id,translated:before.translated}
  })
}
function materializePdfBlocks(blocks:Block[],urls:Map<string,string>):Block[]{
  return blocks.map(b=>{
    const path=b.image_path?urls.get(b.image_path):undefined
    return {...b,image_path:path??b.image_path,inline_math:b.inline_math?.map(m=>({...m,image_path:m.image_path?urls.get(m.image_path)??m.image_path:m.image_path}))}
  })
}
function indexAssetUrls(paperId:string,assets:OfflineAsset[]):Map<string,string>{
  // Keep active PDF/image URLs alive. Don't revoke during an unfinished reading.
  const urls=urlCache.get(paperId)??[], map=new Map<string,string>()
  for(const asset of assets){
    if(!asset.path.startsWith('local-pdf-index/'))continue
    const url=URL.createObjectURL(asset.blob);urls.push(url);map.set(asset.path,url)
  }
  urlCache.set(paperId,urls)
  return map
}
const textIndexRequests = new Map<string,Promise<ExtractedPdfText>>()
export function ensureLocalPdfText(paperId:string,pdfUrl:string):Promise<ExtractedPdfText>{
  const pending=textIndexRequests.get(paperId)
  if(pending)return pending
  const task=(async()=>{
    const record=await getRecord(paperId)
    if(!record)throw new Error('本地 PDF 不存在')
    if(record.payload.text_index_ready===true&&record.payload.text_index_version===LOCAL_PDF_INDEX_VERSION){
      const cached=readCache.get(paperId)
      return {blocks:cached?.paper.blocks??materializePdfBlocks((record.payload.blocks??[]) as Block[],indexAssetUrls(paperId,record.assets)),
        pageSizes:(record.payload.page_sizes??[]) as [number,number][],
        indexedPages:Number(record.payload.text_index_pages??0),metadata:record.payload.text_index_metadata as LocalPdfMetadata|undefined,
        artworkIncomplete:record.payload.text_index_artwork_incomplete===true,legacyIndexPreserved:record.payload.legacy_text_index!=null}
    }
    const {extractLocalPdfText}=await import('./localPdfText')
    const extracted=await extractLocalPdfText(pdfUrl)
    // Read the newest local record just before writing; never destroy a
    // document removed while parsing or overwrite newly completed old translations.
    const latest=await getRecord(paperId)
    if(!latest)return extracted
    const old=(latest.payload.blocks??[]) as Block[]
    const blocks=reconcileLocalPdfBlocks(old,extracted.blocks)
    // Retain changed blocks' original text and translations verbatim; they
    // are never attached to a new paragraph or blindly remapped.
    const changed=old.filter(b=>!blocks.some(n=>n.id===b.id))
    const oldState=changed.length?await readLocalPdfState(paperId).catch(()=>null):null
    // For an existing source reflow annotation, remap only a unique exact
    // quote on the original page. Unmatched values stay in the saved backup
    // under their original ids, so nothing is lost or moved to an invented range.
    const annotationUpdates:{id:string;patch:Partial<Annotation>}[]=[]
    let unmatched=false
    for(const row of oldState?.annotations??[]){
      if(row.page||!changed.some(b=>b.id===row.block_id))continue
      const before=changed.find(b=>b.id===row.block_id)!
      if(row.source!=='en'||!row.quote.trim()){unmatched=true;continue}
      const candidates=blocks.filter(b=>(b.page===before.page||b.bboxes?.some(r=>r[0]===before.page))&&b.kind==='para'&&b.text.indexOf(row.quote)>=0&&b.text.indexOf(row.quote)===b.text.lastIndexOf(row.quote))
      if(candidates.length!==1){unmatched=true;continue}
      const next=candidates[0],start=Array.from(next.text.slice(0,next.text.indexOf(row.quote))).length
      annotationUpdates.push({id:row.id,patch:{block_id:next.id,start,end:start+Array.from(row.quote).length,pair:null}})
    }
    // If a real text annotation cannot be safely moved, retain its complete
    // old paragraph as a visible source block near its original page. The
    // old id, translation and offsets remain intact; no synthetic PDF rect.
    for(const row of oldState?.annotations??[]){
      if(row.page||annotationUpdates.some(u=>u.id===row.id)||blocks.some(b=>b.id===row.block_id))continue
      const original=changed.find(b=>b.id===row.block_id)
      if(original){
        const at=blocks.findIndex(b=>b.page>original.page)
        blocks.splice(at<0?blocks.length:at,0,{...original,order:0})
      }
    }
    blocks.forEach((b,i)=>b.order=i)
    const metadata=extracted.metadata??{}
    const nextAssets=extracted.assets??[]
    // Keep generated images if an unmatched annotation needs its original
    // source block. Drop other superseded artwork to bound the image cache.
    const referencedAssets=new Set(blocks.flatMap(b=>[b.image_path,...(b.inline_math??[]).map(m=>m.image_path)].filter(Boolean)))
    const freshPaths=new Set(nextAssets.map(asset=>asset.path))
    latest.assets=[...latest.assets.filter(asset=>!asset.path.startsWith('local-pdf-index/')||referencedAssets.has(asset.path)&&!freshPaths.has(asset.path)),...nextAssets]
    // Users may edit or translate between successive parser upgrades. Keep
    // the newest pre-upgrade snapshot as well as earlier backups.
    const previousBackup=latest.payload.legacy_text_index
    const olderBackups=Array.isArray(latest.payload.legacy_text_index_history)?latest.payload.legacy_text_index_history:[]
    latest.payload={...latest.payload,blocks,page_sizes:extracted.pageSizes,
      text_index_ready:true,text_index_version:LOCAL_PDF_INDEX_VERSION,text_index_pages:extracted.indexedPages,
      text_index_metadata:metadata,text_index_artwork_incomplete:extracted.artworkIncomplete??false,
      ...(metadata.title?{title:metadata.title}:{}),...(metadata.authors?{authors:metadata.authors}:{}),
      ...(metadata.affiliation?{affiliation:metadata.affiliation}:{}),...(metadata.bibliography?{bibliography:metadata.bibliography}:{}),
      ...(changed.length?{legacy_text_index:{version:latest.payload.text_index_version??1,blocks:old,
        translation_lang:latest.payload.translation_lang,annotations:oldState?.annotations??[],progress:oldState?.progress},
        ...(previousBackup?{legacy_text_index_history:[...olderBackups,previousBackup]}:{})}:{})}
    if(metadata.title)latest.title=metadata.title
    if(metadata.authors)latest.authors=metadata.authors
    latest.bytes=recordBytes(latest);latest.updatedAt=Date.now()
    await putRecord(latest)
    // User marks are untouched until the new index is durable.
    for(const update of annotationUpdates)await updateLocalAnnotation(paperId,update.id,update.patch).catch(()=>{unmatched=true})
    const resolved=materializePdfBlocks(blocks,indexAssetUrls(paperId,latest.assets))
    const cached=readCache.get(paperId)
    if(cached)readCache.set(paperId,{...cached,textIndexReady:true,textIndexedPages:extracted.indexedPages,
      textIndexArtworkIncomplete:extracted.artworkIncomplete??false,legacyTextIndexPreserved:latest.payload.legacy_text_index!=null,
      paper:{...cached.paper,...metadata,blocks:resolved,page_sizes:extracted.pageSizes}})
    return {...extracted,blocks:resolved,legacyIndexPreserved:latest.payload.legacy_text_index!=null||unmatched}
  })()
  textIndexRequests.set(paperId,task)
  void task.finally(()=>{if(textIndexRequests.get(paperId)===task)textIndexRequests.delete(paperId)}).catch(()=>undefined)
  return task
}

/** Local AI results never go into mirrored app settings or the paper server. */
export async function readLocalReadingAi<T>(paperId:string,key:string):Promise<T|null>{
  const db=await openDb()
  try{return await new Promise((resolve,reject)=>{
    const req=db.transaction(AI_STORE).objectStore(AI_STORE).get(paperId+'::'+key)
    req.onsuccess=()=>resolve(req.result?.value??null)
    req.onerror=()=>reject(req.error)
  })}finally{db.close()}
}
export async function listLocalReadingAi<T>(paperId:string,prefix:string):Promise<{key:string;value:T}[]>{
  const db=await openDb()
  try{return await new Promise((resolve,reject)=>{
    const req=db.transaction(AI_STORE).objectStore(AI_STORE).index('byPaper').getAll(paperId)
    req.onsuccess=()=>resolve((req.result??[]).filter((row:any)=>row.id.startsWith(paperId+'::'+prefix))
      .map((row:any)=>({key:row.id.slice(paperId.length+2),value:row.value as T})))
    req.onerror=()=>reject(req.error)
  })}finally{db.close()}
}
export async function writeLocalReadingAi(paperId:string,key:string,value:unknown):Promise<void>{
  const db=await openDb()
  try{
    const tx=db.transaction(AI_STORE,'readwrite')
    tx.objectStore(AI_STORE).put({id:paperId+'::'+key,paperId,value})
    await finish(tx)
  }finally{db.close()}
}


/** 从 StoryReader 导入的书：直接写入离线库，阅读时和下载的论文走同一条路径。 */
export async function saveLocalDocument(
  id: string,
  payload: Record<string, unknown> & { blocks?: unknown[] },
): Promise<OfflineSummary> {
  const record: OfflineRecord = {
    id,
    title: String(payload.title ?? ''),
    authors: String(payload.authors ?? ''),
    payload,
    pdf: null,
    thumb: null,
    assets: [],
    bytes: new Blob([JSON.stringify(payload)]).size,
    updatedAt: Date.now(),
    source: 'storyreader',
  };
  await putRecord(record);
  return summarize(record);
}

/** Plain UTF-8 Markdown document, including the exact uploaded source bytes.
 * Unlike StoryReader import, this keeps Markdown syntax intact and has no PDF. */
export async function importLocalMarkdown(file:File):Promise<OfflineSummary>{return writeLocalMarkdown(file,[])}
async function writeLocalMarkdown(file:File,resources:MarkdownResource[]):Promise<OfflineSummary>{
  if(!/\.(?:md|markdown)$/i.test(file.name))throw new Error('请选择 Markdown 文件（.md / .markdown）')
  if(file.size>10*1024*1024)throw new Error('单个 Markdown 文件不得超过 10 MB')
  if(!file.size)throw new Error('Markdown 文件为空')
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())}catch{throw new Error('请将 Markdown 文件保存为 UTF-8 编码后导入')}
  if(!text.trim())throw new Error('Markdown 文件为空')
  const heading=text.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/,'').split(/\r?\n/).find(line=>/^#\s+\S/.test(line))
  const title=(heading?.replace(/^#\s+/,'').replace(/\s+#+\s*$/,'')||file.name.replace(/\.(?:md|markdown)$/i,'')).trim().slice(0,200)
  const id='localmd-'+localId()
  const thumb=await renderMarkdownCover(text,title).catch(()=>null)
  const record:OfflineRecord={id,title,authors:'',payload:{filename:file.name,title,paper_id:id,page_count:0,blocks:[]},
    pdf:null,thumb,coverRevision:thumb?1:undefined,assets:[{path:'markdown-original',blob:file},...resources.map(resource=>({path:'markdown-resource/'+resource.path,blob:resource.blob}))],bytes:file.size+resources.reduce((sum,resource)=>sum+resource.blob.size,0),updatedAt:Date.now(),source:'markdown'}
  await putRecord(record)
  return summarize(record)
}
export async function importLocalMarkdownZip(archive:File):Promise<OfflineSummary>{
  const {file,resources}=await readMarkdownPackage(archive)
  return writeLocalMarkdown(file,resources)
}
export interface LocalMarkdownDocument {id:string;title:string;filename:string;text:string;original:Blob;resources:MarkdownResource[];progress:number}
export async function readLocalMarkdown(id:string):Promise<LocalMarkdownDocument|null>{
  if(!isLocalMarkdown(id))return null
  const record=await getRecord(id)
  if(!record||record.source!=='markdown')return null
  const original=record.assets.find(asset=>asset.path==='markdown-original')?.blob
  if(!original)return null
  const meta=await readLocalPdfMeta(id)
  return {id,title:record.title,filename:String(record.payload.filename??record.title+'.md'),
    text:await original.text(),original,resources:record.assets.filter(asset=>asset.path.startsWith('markdown-resource/')&&safeMarkdownPath(asset.path.slice('markdown-resource/'.length))===asset.path.slice('markdown-resource/'.length)).map(asset=>({path:asset.path.slice('markdown-resource/'.length),blob:asset.blob,image:isMarkdownImagePath(asset.path)})),progress:meta.progress?.pct??0}
}
const localThumbs = new Map<string,string>()
const localCoverTasks = new Map<string,Promise<string|null>>()
const localCoverReady = new Set<string>()
let coverQueue:Promise<unknown> = Promise.resolve()

/** Upgrade old covers on demand. Persist only thumbnail fields; never revive
 * a deleted record or overwrite annotations from an old snapshot. */
export function ensureLocalDocumentCover(id:string):Promise<string|null>{
  if(localCoverReady.has(id))return Promise.resolve(localThumbs.get(id)??null)
  const previous=localCoverTasks.get(id)
  if(previous)return previous
  const task=coverQueue.then(async()=>{
    const record=await getRecord(id)
    if(!record)return null
    let cover=record.thumb
    if(record.coverRevision!==1||!cover){
      if(record.source==='markdown'){
        const original=record.assets.find(asset=>asset.path==='markdown-original')?.blob
        cover=original?await renderMarkdownCover(await original.slice(0,48000).text(),record.title):null
      }else if(isLocalLibraryDocument(id)&&record.pdf){
        cover=await renderPdfBlobCover(record.pdf)
      }
      if(!cover)return null
      const db=await openDb()
      let saved=false
      try{
        const tx=db.transaction([STORE,SUMMARY_STORE],'readwrite')
        const papers=tx.objectStore(STORE), summaries=tx.objectStore(SUMMARY_STORE)
        const get=papers.get(id)
        get.onsuccess=()=>{
          const current=get.result as OfflineRecord|undefined
          if(!current)return
          current.thumb=cover;current.coverRevision=1
          papers.put(current); summaries.put({...summarize(current),thumb:cover})
          saved=true
        }
        await finish(tx)
      }finally{db.close()}
      if(!saved)return null
    }
    if(!cover)return null
    const old=localThumbs.get(id)
    const url=record.coverRevision===1&&old?old:URL.createObjectURL(cover)
    localThumbs.set(id,url);localCoverReady.add(id)
    if(old&&old!==url)window.setTimeout(()=>URL.revokeObjectURL(old),60000)
    return url
  }).catch(()=>null).finally(()=>localCoverTasks.delete(id))
  localCoverTasks.set(id,task)
  coverQueue=task
  return task
}

export async function importLocalPdf(file:File,zoteroMetadata?:{title:string;authors:string},sharedDigest?:string):Promise<OfflineSummary> {
  if (!/\.pdf$/i.test(file.name)) throw new Error('请选择 PDF 文件')
  if (file.size > 200 * 1024 * 1024) throw new Error('本机导入暂支持 200 MB 以内的 PDF')
  const { pdfjs } = await import('react-pdf')
  const { default: worker } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker
  const sourceUrl=URL.createObjectURL(file)
  const task = pdfjs.getDocument({url:sourceUrl,isEvalSupported:false,disableAutoFetch:true,disableStream:true})
  // Encrypted files require a password UI; reject instead of leaving a hanging task.
  task.onPassword = () => { void task.destroy() }
  try {
    const doc=await task.promise
    const first=await doc.getPage(1)
    const viewport=first.getViewport({scale:1})
    const thumb=await renderPdfCover(first).catch(()=>null)
    const metadata=await doc.getMetadata().catch(()=>null)
    const info=metadata?.info as {Title?:string;Author?:string}|undefined
    const id=sharedDigest&&/^[a-f0-9]{64}$/.test(sharedDigest)?'localpdf-shared-'+sharedDigest:'localpdf-'+localId()
    const payload={paper_id:id,title:zoteroMetadata?.title?.trim()||info?.Title?.trim()||file.name.replace(/\.pdf$/i,''),authors:zoteroMetadata?.authors||info?.Author||'',filename:file.name,page_count:doc.numPages,
      page_sizes:[[viewport.width,viewport.height]],blocks:[],columns:1,glossary:{}}
    const record:OfflineRecord={id,title:payload.title,authors:payload.authors,payload,pdf:file,thumb,coverRevision:thumb?1:undefined,assets:[],bytes:file.size+(thumb?.size??0),updatedAt:Date.now(),source:'paper'}
    await putRecord(record)
    return summarize(record)
  }catch(e){throw new Error('无法导入此 PDF（文件损坏或需要密码）',{cause:e})}
  finally {await task.destroy().catch(()=>undefined);URL.revokeObjectURL(sourceUrl)}
}
export async function listOffline(): Promise<OfflineSummary[]> {
  const db=await openDb()
  try {
    const summaries=await new Promise<(OfflineSummary & {thumb?:Blob|null})[]>((resolve,reject)=>{
      const req=db.transaction(SUMMARY_STORE).objectStore(SUMMARY_STORE).getAll()
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
    })
    const state = new Map((await readLocalPdfMetadata()).map(row=>[row.id,row]))
    return summaries.map(({thumb,...summary})=>{
      const meta=state.get(summary.id)
      if(thumb && !localThumbs.has(summary.id))localThumbs.set(summary.id,URL.createObjectURL(thumb))
      return {...summary,folderId:meta?.folderId,readPct:meta?.progress?.pct,annotationCount:meta?.annotationCount,thumbUrl:localThumbs.get(summary.id)}
    }).sort((a,b)=>b.updatedAt-a.updatedAt)
  }finally{db.close()}
}

export async function hasOffline(paperId:string):Promise<boolean>{
  try{const db=await openDb();try{return await new Promise((resolve,reject)=>{const req=db.transaction(SUMMARY_STORE).objectStore(SUMMARY_STORE).getKey(paperId);req.onsuccess=()=>resolve(req.result!==undefined);req.onerror=()=>reject(req.error)})}finally{db.close()}}catch{return false}
}

const urlCache = new Map<string, string[]>();
/** 同一篇已建好的离线结果（含 blob URL），重复读取时复用 */
const readCache = new Map<string, OfflineRead>();

function revoke(paperId: string): void {
  for (const url of urlCache.get(paperId) ?? []) URL.revokeObjectURL(url);
  urlCache.delete(paperId);
  readCache.delete(paperId);
}

export interface OfflineRead {
  paper: Paper;
  pdfUrl: string | null;
  thumbUrl: string | null;
  pageUrls: Record<number, string>;
  source: 'paper' | 'storyreader';
  textIndexReady?: boolean;
  textIndexedPages?: number;
  textIndexArtworkIncomplete?:boolean;
  legacyTextIndexPreserved?:boolean;
}

/** 读本地论文；图片路径换成 blob URL，返回的 pdfUrl 需要调用方负责回收。 */
/** Read immutable original PDF bytes directly for local export, rather than using a
 * render cache URL that can be revoked when switching documents. */
export async function readOfflineOriginalPdf(paperId:string):Promise<{pdf:Blob;title:string}|null>{
  const row=await getRecord(paperId)
  return row?.pdf?{pdf:row.pdf,title:row.title||'Paperead'}:null
}
export async function readOffline(paperId: string): Promise<OfflineRead | null> {
  // 同一篇的重复读取（StrictMode 双调用、加载失败重试）必须复用已建好的 blob URL。
  // 以前每次进来都先 revoke 再重建，会把上一次已经交给页面、仍挂在 <img>/pdf.js 上的
  // URL 当场作废：原文 PDF 加载失败、页图变破图，左栏就只剩一个空白页框和一个「第 N 页」。
  const cached = readCache.get(paperId);
  if (cached) {
    if(isMobileShell()){
      readCache.delete(paperId);readCache.set(paperId,cached)
      const state=await readLocalPdfMeta(paperId)
      return {...cached,paper:{...cached.paper,progress:state.progress??cached.paper.progress}}
    }
    return cached
  }

  const record = await getRecord(paperId);
  if (!record) return null;

  revoke(paperId);
  if(isMobileShell()){while(readCache.size>=3){const oldest=readCache.keys().next().value as string|undefined;if(!oldest)break;revoke(oldest)}}
  const urls: string[] = [];
  const assetUrls = new Map<string, string>();
  const pageUrls: Record<number, string> = {};
  for (const asset of record.assets) {
    const url = URL.createObjectURL(asset.blob);
    assetUrls.set(asset.path, url);
    urls.push(url);
    const page = /\/page\/(\d+)\.png/.exec(asset.path);
    if (page) pageUrls[Number(page[1])] = url;
  }
  let pdfUrl: string | null = null;
  if (record.pdf) {
    pdfUrl = URL.createObjectURL(record.pdf);
    urls.push(pdfUrl);
  }
  let thumbUrl: string | null = null;
  if (record.thumb) {
    thumbUrl = URL.createObjectURL(record.thumb);
    urls.push(thumbUrl);
  }
  urlCache.set(paperId, urls);

  const data = record.payload as Record<string, unknown>;
  const paper: Paper = {
    paper_id: paperId,
    title: String(data.title ?? ''),
    title_zh: String(data.title_zh ?? ''),
    authors: String(data.authors ?? ''),
    affiliation: String(data.affiliation ?? ''),
    page_count: Number(data.page_count ?? 0),
    page_sizes: (data.page_sizes as Paper['page_sizes']) ?? [],
    columns: Number(data.columns ?? 1),
    glossary: (data.glossary as Paper['glossary']) ?? {},
    bibliography: data.bibliography as Paper['bibliography'],
    translation_lang: String(data.translation_lang ?? ''),
    progress: (data.progress as Paper['progress']) ?? { pct: 0, block_id: '', page: 0 },
    blocks: materializePdfBlocks((data.blocks as Paper['blocks'])??[],assetUrls),
  };

  if(isMobileShell()){const state=await readLocalPdfMeta(paperId);paper.progress=state.progress??paper.progress}
  const result: OfflineRead = {
    paper,
    pdfUrl,
    thumbUrl,
    pageUrls,
    source: record.source === 'storyreader' ? 'storyreader' : 'paper',
    textIndexReady: data.text_index_ready === true && (!isLocalPdf(paperId)||data.text_index_version===LOCAL_PDF_INDEX_VERSION),
    textIndexedPages: Number(data.text_index_pages ?? 0),
    textIndexArtworkIncomplete: data.text_index_artwork_incomplete===true,
    legacyTextIndexPreserved: data.legacy_text_index!=null,
  };
  readCache.set(paperId, result);
  return result;
}

export async function deleteOffline(paperId: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction([STORE,SUMMARY_STORE], 'readwrite');
    tx.objectStore(STORE).delete(paperId);
    tx.objectStore(SUMMARY_STORE).delete(paperId);
    await finish(tx);
  } finally {
    db.close();
  }
  revoke(paperId);
  if(isLocalPdf(paperId)){const {deleteLocalTranslatedPdfs,forgetDeletedPaperJobs}=await import('./mobilePdfTranslation');forgetDeletedPaperJobs(paperId);await deleteLocalTranslatedPdfs(paperId)}
  if(isMobileShell() || isLocalLibraryDocument(paperId)){await removeLocalPdfState(paperId);const thumb=localThumbs.get(paperId);if(thumb)URL.revokeObjectURL(thumb);localThumbs.delete(paperId);localCoverReady.delete(paperId)}
}

export async function offlineUsage(): Promise<{ count: number; bytes: number }> {
  const items = await listOffline();
  return {
    count: items.length,
    bytes: items.reduce((sum, item) => sum + item.bytes, 0),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ── 本机问答记录：服务端不可达时，对话只存在手机上 ──────────────

export interface LocalChatTurn {
  id: string;
  question: string;
  answer: string;
  sources: unknown[];
  usedWeb: boolean;
  contextCoverage?: string;
  webStatus?: import('./library').AskWebStatus;
  latency?: number;
  at: number;
}

interface ChatRecord {
  paperId: string;
  turns: LocalChatTurn[];
}

const CHAT_LIMIT = 100;

export async function loadLocalChat(paperId: string): Promise<LocalChatTurn[]> {
  const db = await openDb();
  try {
    const record = await new Promise<ChatRecord | undefined>((resolve, reject) => {
      const request = db.transaction(CHAT_STORE, 'readonly').objectStore(CHAT_STORE).get(paperId);
      request.onsuccess = () => resolve(request.result as ChatRecord | undefined);
      request.onerror = () => reject(request.error ?? new Error('读取本机对话失败'));
    });
    return record?.turns ?? [];
  } finally {
    db.close();
  }
}

export async function appendLocalChat(paperId: string, turn: LocalChatTurn): Promise<void> {
  const turns = await loadLocalChat(paperId);
  turns.push(turn);
  const db = await openDb();
  try {
    const tx = db.transaction(CHAT_STORE, 'readwrite');
    tx.objectStore(CHAT_STORE).put({ paperId, turns: turns.slice(-CHAT_LIMIT) });
    await finish(tx);
  } finally {
    db.close();
  }
}

export async function clearLocalChat(paperId: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(CHAT_STORE, 'readwrite');
    tx.objectStore(CHAT_STORE).delete(paperId);
    await finish(tx);
  } finally {
    db.close();
  }
}

/** Raw original only: derived page rasters, translations and model settings are never included. */
export async function readSyncOriginal(id:string):Promise<Blob|null>{
  const record=await getRecord(id)
  return record?.source==='markdown'?(record.assets.find(a=>a.path==='markdown-original')?.blob??null):(record?.pdf??null)
}
