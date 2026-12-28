import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react'
import {ArrowLeft,Check,ChevronRight,Cloud,CloudDownload,CloudUpload,FileText,Folder,RefreshCw,Search,CheckSquare,X} from 'lucide-react'
import {Sidebar,type NavKey} from './Sidebar'
import {isMobileShell} from '../lib/mobile'
import {importLocalMarkdown,importLocalPdf} from '../lib/offlineStore'
import {uploadPapers} from '../lib/library'
import {sha256} from '../lib/syncV2Protocol'
import {listNutstoreFiles,readNutstoreFile,nutstoreStatus,startNutstore,NUTSTORE_STATUS,type NutstoreEntry} from '../lib/nutstore'
import {queueCloudLibraryUpload,previewCloudLibrary,saveCloudLibraryPreview,syncV2CloudRows,syncV2GroupId,startSyncV2,SYNC_V2_CHANGED,SYNC_V2_STATUS,tick,type CloudLibraryRow} from '../lib/syncV2'
import './nutstore-page.css'
const PdfViewer=lazy(()=>import('../research/preview/PdfViewer').then(m=>({default:m.PdfViewer})))
const Markdown=lazy(()=>import('./Markdown').then(m=>({default:m.Markdown})))
const SettingsDialog=lazy(()=>import('./SettingsDialog').then(m=>({default:m.SettingsDialog})))
type Item={kind:'raw';row:NutstoreEntry}|{kind:'vault';row:CloudLibraryRow}
const itemKey=(item:Item)=>item.kind==='raw'?'raw:'+item.row.segments.join('/'):'vault:'+item.row.id
const titleOf=(item:Item)=>item.kind==='raw'?item.row.name:item.row.title
const fileName=(item:Item)=>item.kind==='raw'?item.row.name:item.row.filename
const isPdf=(item:Item)=>item.kind==='raw'?/\.pdf$/i.test(item.row.name):item.row.kind==='pdf'
const isReadable=(item:Item)=>item.kind==='raw'?item.row.readable:item.row.uploaded||!!item.row.localId
const sizeText=(n:number)=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>0?Math.max(1,Math.round(n/1024))+' KB':'—'
type Preview={item:Item;blob?:Blob;progress:number;error?:string;saving?:boolean;saved?:string}
function message(e:unknown){return e instanceof Error?e.message:'操作失败，请重试'}
interface Props{onNav:(key:NavKey)=>void;onOpenPaper:(id:string)=>void}

export function NutstorePage({onNav,onOpenPaper}:Props){
 const mobile=isMobileShell()
 const [status,setStatus]=useState(nutstoreStatus),[group,setGroup]=useState(syncV2GroupId),[rows,setRows]=useState(syncV2CloudRows)
 const [tab,setTab]=useState<'files'|'vault'>('files'),[folder,setFolder]=useState<string[]>([]),[files,setFiles]=useState<NutstoreEntry[]>([])
 const [loading,setLoading]=useState(false),[limited,setLimited]=useState(false),[error,setError]=useState(''),[query,setQuery]=useState(''),[epoch,setEpoch]=useState(0)
 const [connectedReady,setConnectedReady]=useState(false),[settings,setSettings]=useState(false),[uploadOpen,setUploadOpen]=useState(false),[uploadQuery,setUploadQuery]=useState('')
 const [uploadSelected,setUploadSelected]=useState<Set<string>>(new Set()),[selecting,setSelecting]=useState(false),[selected,setSelected]=useState<Set<string>>(new Set())
 const [preview,setPreview]=useState<Preview|null>(null),[previewUrl,setPreviewUrl]=useState(''),[markdown,setMarkdown]=useState('')
 const [batch,setBatch]=useState(''),[notice,setNotice]=useState(''),[saved,setSaved]=useState<Record<string,string>>({})
 const previewToken=useRef(0),alive=useRef(true),operation=useRef(false)
 const connected=status.configured&&status.group===group
 useEffect(()=>{
  alive.current=true
  const update=()=>{setStatus(nutstoreStatus());setGroup(syncV2GroupId());setRows(syncV2CloudRows())}
  window.addEventListener(NUTSTORE_STATUS,update);window.addEventListener(SYNC_V2_CHANGED,update);window.addEventListener(SYNC_V2_STATUS,update)
  void Promise.all([startNutstore(),startSyncV2()]).then(()=>{if(alive.current){update();setConnectedReady(true)}})
  return()=>{alive.current=false;previewToken.current++;window.removeEventListener(NUTSTORE_STATUS,update);window.removeEventListener(SYNC_V2_CHANGED,update);window.removeEventListener(SYNC_V2_STATUS,update)}
 },[])
 const folderKey=JSON.stringify(folder)
 useEffect(()=>{
  if(!connected||tab!=='files')return
  let active=true;setLoading(true);setError('');setLimited(false)
  void listNutstoreFiles(folder).then(result=>{if(active){setFiles(result.entries);setLimited(result.limited)}}).catch(e=>{if(active){setFiles([]);setError(message(e))}}).finally(()=>{if(active)setLoading(false)})
  return()=>{active=false}
 },[connected,tab,folderKey,epoch])
 useEffect(()=>{
  if(!preview?.blob)return
  const blob=preview.blob,url=URL.createObjectURL(blob);let active=true;setPreviewUrl(url);setMarkdown('')
  if(!isPdf(preview.item))void blob.slice(0,1024*1024).text().then(v=>{if(active)setMarkdown(v)})
  return()=>{active=false;URL.revokeObjectURL(url);setPreviewUrl('')}
 },[preview?.blob])
 useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(''),3500);return()=>window.clearTimeout(timer)},[notice])
 useEffect(()=>{if(connectedReady&&!connected){previewToken.current++;setPreview(null);setFiles([]);setUploadOpen(false);setSelected(new Set())}},[connectedReady,connected])
 const items:Item[]=useMemo(()=>tab==='files'?files.map(row=>({kind:'raw',row})):rows.filter(row=>row.uploaded||row.queued).map(row=>({kind:'vault',row})),[tab,files,rows])
 const visible=items.filter(i=>titleOf(i).toLowerCase().includes(query.trim().toLowerCase()))
 const activeSelections=items.filter(i=>selected.has(itemKey(i))&&isReadable(i))
 const uploadRows=rows.filter(row=>row.localId&&!row.uploaded&&!row.queued&&(!uploadQuery.trim()||row.title.toLowerCase().includes(uploadQuery.trim().toLowerCase())))
 const chooseTab=(next:'files'|'vault')=>{setTab(next);setSelected(new Set());setSelecting(false);setQuery('');setError('')}
 const goto=(path:string[])=>{setFolder(path);setFiles([]);setQuery('');setSelected(new Set());setSelecting(false)}
 const toggle=(set:Set<string>,key:string)=>{const next=new Set(set);if(next.has(key))next.delete(key);else next.add(key);return next}
 const localId=(item:Item)=>item.kind==='vault'?rows.find(row=>row.id===item.row.id)?.localId??saved[itemKey(item)]:saved[itemKey(item)]
 const loadBlob=(item:Item,progress:(done:number,total:number)=>void,active:()=>boolean)=>item.kind==='raw'?readNutstoreFile(item.row,progress,active):previewCloudLibrary(item.row.id,progress,active)
 const openPreview=async(item:Item)=>{
  if(!isReadable(item))return
  const token=++previewToken.current
  setPreview({item,progress:0,saved:localId(item)??undefined})
  try{
   const blob=await loadBlob(item,(done,total)=>{if(previewToken.current===token)setPreview(p=>p?{...p,progress:Math.floor(done/Math.max(1,total)*100)}:p)},()=>alive.current&&previewToken.current===token)
   if(alive.current&&previewToken.current===token)setPreview(p=>p?{...p,blob,progress:100}:p)
  }catch(e){if(alive.current&&previewToken.current===token)setPreview(p=>p?{...p,error:message(e)}:p)}
 }
 const closePreview=()=>{previewToken.current++;setPreview(null)}
 const saveBlob=async(item:Item,blob:Blob)=>{
  if(item.kind==='vault')return saveCloudLibraryPreview(item.row.id,blob)
  // Reuse an existing exact local file if its synced identity is known.
  const hash=await sha256(await blob.arrayBuffer())
  const existing=syncV2CloudRows().find(r=>r.localId&&r.hash===hash)
  if(existing?.localId)return existing.localId
  const name=fileName(item),file=new File([blob],name,{type:isPdf(item)?'application/pdf':'text/markdown'})
  if(!isPdf(item))return (await importLocalMarkdown(file)).id
  if(mobile)return (await importLocalPdf(file)).id
  const result=await uploadPapers([file])
  if(!result.added.length)throw new Error(result.failed[0]?.error||'文献保存失败')
  return result.added[0].id
 }
 const savePreview=async()=>{
  if(!preview?.blob||operation.current)return
  const target=preview,token=previewToken.current;operation.current=true;setPreview(p=>p?{...p,saving:true}:p)
  try{const id=await saveBlob(target.item,target.blob!);setSaved(old=>({...old,[itemKey(target.item)]:id}));if(previewToken.current===token)setPreview(p=>p?{...p,saved:id,saving:false}:p);setNotice('已保存到文献库');void tick()}
  catch(e){if(previewToken.current===token)setPreview(p=>p?{...p,saving:false,error:message(e)}:p)}
  finally{operation.current=false}
 }
 const saveItems=async(targets:Item[])=>{
  if(operation.current||!targets.length)return
  operation.current=true;let done=0;const failed=new Set<string>()
  for(const item of targets){
   try{
    if(!alive.current)break
    setBatch('正在下载 '+(done+failed.size+1)+'/'+targets.length+' · '+titleOf(item))
    const existing=localId(item)
    const id=existing??await saveBlob(item,await loadBlob(item,(n,t)=>setBatch('正在下载 '+(done+failed.size+1)+'/'+targets.length+' · '+Math.floor(n/Math.max(1,t)*100)+'%'),()=>alive.current))
    if(alive.current)setSaved(old=>({...old,[itemKey(item)]:id}));done++
   }catch{failed.add(itemKey(item))}
  }
  if(alive.current){setNotice(failed.size?'已保存 '+done+' 篇，'+failed.size+' 篇未完成':'已保存 '+done+' 篇到文献库');setSelected(failed);if(!failed.size)setSelecting(false);setBatch('');void tick()}
  operation.current=false
 }
 const upload=async()=>{
  if(!uploadSelected.size||operation.current)return
  operation.current=true
  try{await queueCloudLibraryUpload(Array.from(uploadSelected));setUploadOpen(false);setUploadSelected(new Set());chooseTab('vault');setNotice('已加入上传队列')}
  catch(e){setNotice(message(e))}
  finally{operation.current=false}
 }
 const openUpload=()=>{setUploadQuery('');setUploadSelected(new Set());setUploadOpen(true);void tick()}
 return <div className="library workspace-glass workspace-nutstore">
  <Sidebar active="nutstore" settingsOpen={settings} onNav={key=>{setSettings(false);if(key!=='nutstore')onNav(key)}} onSettings={()=>setSettings(true)}/>
  <main className="library-main nutstore-main">
   <header className="library-head nutstore-page-head"><div><h1>坚果云</h1><p>{connected?'已连接 · 按需下载':'个人云文献库'}</p></div>{connected&&<button className="btn primary nutstore-upload-btn" onClick={openUpload}><CloudUpload size={17}/><span>{mobile?'上传':'上传文献'}</span></button>}</header>
   {!connectedReady?<div className="nutstore-empty">正在读取连接…</div>:!connected?<div className="nutstore-empty"><Cloud size={32}/><h3>坚果云未连接</h3><button className="btn primary" onClick={()=>setSettings(true)}>前往设置</button></div>:<>
    <div className="nutstore-toolbar"><div className="nutstore-tabs" aria-label="云端目录"><button data-active={tab==='files'} onClick={()=>chooseTab('files')}>我的网盘</button><button data-active={tab==='vault'} onClick={()=>chooseTab('vault')}>已上传文献</button></div><button className="nutstore-icon-button" aria-label="刷新" title="刷新" onClick={()=>{setEpoch(x=>x+1);void tick()}}><RefreshCw size={17}/></button></div>
    {tab==='files'&&<div className="nutstore-crumb"><button onClick={()=>goto([])}>坚果云</button>{folder.map((part,i)=><span key={folder.slice(0,i+1).join('/')}><ChevronRight size={13}/><button onClick={()=>goto(folder.slice(0,i+1))}>{part}</button></span>)}</div>}
    <div className="nutstore-search-row"><label className="nutstore-search"><Search size={17}/><input placeholder="搜索当前目录" value={query} onChange={e=>setQuery(e.target.value)}/></label><button className="nutstore-select-button" data-active={selecting} onClick={()=>{setSelecting(v=>!v);setSelected(new Set())}}><CheckSquare size={17}/>{selecting?'取消':'选择'}</button></div>
    {(status.busy&&status.current||batch)&&<div className="nutstore-transfer" role="status"><span>{batch||status.message+' · '+status.current}</span>{!batch&&<><progress max={100} value={status.percent}/><b>{status.percent}%</b></>}</div>}
    {selecting&&<div className="nutstore-selection-toolbar"><label><input type="checkbox" checked={visible.filter(isReadable).length>0&&visible.filter(isReadable).every(i=>selected.has(itemKey(i)))} onChange={e=>setSelected(e.target.checked?new Set(visible.filter(isReadable).map(itemKey)):new Set())}/> 全选</label><button className="btn primary" disabled={!activeSelections.length||!!batch} onClick={()=>void saveItems(activeSelections)}><CloudDownload size={15}/> 下载选中 ({activeSelections.length})</button></div>}
    {error&&tab==='files'&&<div className="nutstore-empty"><p>{error}</p><button className="btn ghost" onClick={()=>setEpoch(v=>v+1)}>重试</button></div>}
    {limited&&<p className="nutstore-limit">本目录达到坚果云单次返回上限，请进入子文件夹查找其余文献。</p>}
    {loading&&tab==='files'?<div className="nutstore-empty">正在读取云端目录…</div>:!error||tab==='vault'?<>
     <div className="nutstore-list-heading"><span>名称</span><span>大小 / 状态</span></div>
     <div className="nutstore-file-list">
      {visible.map(item=>{
       const row=item.row,key=itemKey(item),folderItem=item.kind==='raw'&&item.row.folder,downloaded=!!localId(item),queued=item.kind==='vault'&&item.row.queued&&!item.row.uploaded
       return <div className="nutstore-file-row" key={key} data-selected={selected.has(key)} data-folder={folderItem}>
        {selecting&&!folderItem&&<input type="checkbox" aria-label={'选择 '+titleOf(item)} disabled={!isReadable(item)} checked={selected.has(key)} onChange={()=>setSelected(v=>toggle(v,key))}/>}
        <button className="nutstore-file-open" disabled={!folderItem&&!isReadable(item)} onClick={()=>folderItem?goto((item as {kind:'raw';row:NutstoreEntry}).row.segments):selecting?setSelected(v=>toggle(v,key)):void openPreview(item)} title={titleOf(item)}><span className={'nutstore-file-icon'+(folderItem?' folder':'')}>{folderItem?<Folder size={22}/>:<FileText size={21}/>}</span><span className="nutstore-file-text"><b>{titleOf(item)}</b><small>{folderItem?'文件夹':item.kind==='vault'&&item.row.authors?item.row.authors:isPdf(item)?'PDF 文献':/\.(md|markdown)$/i.test(fileName(item))?'Markdown':'其他文件'}</small></span></button>
        <span className="nutstore-file-size">{folderItem?'':queued?'等待上传':downloaded?'已保存':sizeText(row.size)}</span>
        {folderItem?<button className="nutstore-row-action" aria-label={'打开 '+titleOf(item)} onClick={()=>goto((item as {kind:'raw';row:NutstoreEntry}).row.segments)}><ChevronRight size={17}/></button>:<button className="nutstore-row-action" aria-label={downloaded?'打开文献 '+titleOf(item):'下载 '+titleOf(item)} title={downloaded?'打开文献':'保存到文献库'} disabled={!isReadable(item)||!!batch} onClick={()=>downloaded?onOpenPaper(localId(item)!):void saveItems([item])}>{downloaded?<Check size={17}/>:<CloudDownload size={17}/>}</button>}
       </div>
      })}
     </div>
     {!visible.length&&<div className="nutstore-empty"><Cloud size={30}/><h3>{query?'没有匹配的文件':tab==='vault'?'还没有上传的文献':'这个文件夹为空'}</h3>{tab==='vault'&&!query&&<button className="btn ghost" onClick={openUpload}>从文献库选择上传</button>}</div>}
    </>:null}
   </>}
  </main>
  {notice&&<div className="nutstore-toast" role="status">{notice}</div>}
  {uploadOpen&&<div className="nutstore-picker-mask" onMouseDown={()=>setUploadOpen(false)}><section className="nutstore-picker" role="dialog" aria-modal="true" aria-label="选择上传文献" onMouseDown={e=>e.stopPropagation()}><header><h3>从文献库上传</h3><button aria-label="关闭" onClick={()=>setUploadOpen(false)}><X size={20}/></button></header><label className="nutstore-search"><Search size={16}/><input placeholder="搜索本地文献" value={uploadQuery} onChange={e=>setUploadQuery(e.target.value)}/></label><div className="nutstore-picker-list">{uploadRows.map(row=><label key={row.id}><input type="checkbox" checked={uploadSelected.has(row.id)} onChange={()=>setUploadSelected(v=>toggle(v,row.id))}/><FileText size={18}/><span><b>{row.title}</b><small>{sizeText(row.size)}</small></span></label>)}{!uploadRows.length&&<div className="nutstore-empty">没有可上传的文献</div>}</div><footer><label><input type="checkbox" checked={uploadRows.length>0&&uploadRows.every(r=>uploadSelected.has(r.id))} onChange={e=>setUploadSelected(e.target.checked?new Set(uploadRows.map(r=>r.id)):new Set())}/> 全选</label><button className="btn primary" disabled={!uploadSelected.size} onClick={()=>void upload()}><CloudUpload size={16}/> 上传 {uploadSelected.size} 篇</button></footer></section></div>}
  {preview&&<div className="nutstore-preview-mask" role="dialog" aria-modal="true" aria-label="云文献预览"><section className="nutstore-preview"><header><button className="nutstore-icon-button" aria-label="返回" onClick={closePreview}><ArrowLeft size={20}/></button><div><b>{titleOf(preview.item)}</b><small>{sizeText(preview.item.row.size)} · {preview.saved?'已保存到文献库':'云端预览'}</small></div><button className="btn primary" disabled={preview.saving||(!preview.blob&&!preview.saved)} onClick={()=>preview.saved?onOpenPaper(preview.saved):void savePreview()}>{preview.saved?<Check size={16}/>:<CloudDownload size={16}/>}<span>{preview.saving?'保存中…':preview.saved?'打开文献':'保存到文献库'}</span></button></header>
   <div className="nutstore-preview-body">{preview.error&&!preview.blob?<div className="nutstore-empty"><p>{preview.error}</p><button className="btn ghost" onClick={()=>void openPreview(preview.item)}>重试</button></div>:preview.blob?isPdf(preview.item)?previewUrl&&<Suspense fallback={<div className="nutstore-empty">正在渲染 PDF…</div>}><PdfViewer key={previewUrl} url={previewUrl} title={titleOf(preview.item)}/></Suspense>:<div className="nutstore-markdown"><Suspense fallback={<p>正在渲染…</p>}><Markdown text={markdown} localDocument/></Suspense>{preview.blob.size>1024*1024&&<p>预览已截取前 1 MB，保存后可阅读全文。</p>}</div>:<div className="nutstore-empty"><CloudDownload size={32}/><h3>正在读取云端文献</h3><progress max={100} value={preview.progress}/><span>{preview.progress}%</span></div>}</div>
   {preview.error&&preview.blob&&<div className="nutstore-preview-error" role="alert">{preview.error}</div>}
  </section></div>}
  {settings&&<Suspense fallback={<div/>}><SettingsDialog open={settings} onClose={()=>setSettings(false)} initialConnection/></Suspense>}
 </div>
}