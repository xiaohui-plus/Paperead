import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react'
import {CloudDocumentInspector} from './CloudDocumentInspector'
import type {PdfPreviewMetadata} from '../research/preview/PdfViewer'
import nutstoreLogo from '../assets/nutstore.png'
import pdfTypeIcon from '../assets/file-icons/pdf.svg'
import markdownTypeIcon from '../assets/file-icons/markdown.svg'
import genericTypeIcon from '../assets/file-icons/file.svg'
import wordTypeIcon from '../assets/file-icons/word.svg'
import tableTypeIcon from '../assets/file-icons/table.svg'
import pptTypeIcon from '../assets/file-icons/powerpoint.svg'
import imageTypeIcon from '../assets/file-icons/image.svg'
import zipTypeIcon from '../assets/file-icons/zip.svg'
import {ArrowLeft,Check,ChevronRight,CloudDownload,CloudUpload,FileText,Folder,RefreshCw,Search,CheckSquare,X,LayoutGrid,List} from 'lucide-react'
import {Sidebar,type NavKey} from './Sidebar'
import {isMobileShell} from '../lib/mobile'
import {importLocalMarkdown,importLocalPdf,listOffline,readSyncOriginal} from '../lib/offlineStore'
import {uploadPapers,listPapers} from '../lib/library'
import {sha256} from '../lib/syncV2Protocol'
import {listNutstoreFiles,readNutstoreFile,nutstoreStatus,startNutstore,NUTSTORE_STATUS,NUTSTORE_ACCOUNT_FOLDER,NUTSTORE_UPLOAD_LIMIT,uploadNutstoreOriginal,readNutstoreSavedRef,readNutstoreSavedRefs,rememberNutstoreSavedRef,type NutstoreEntry} from '../lib/nutstore'
import {queueCloudLibraryUpload,previewCloudLibrary,saveCloudLibraryPreview,syncV2CloudRows,syncV2GroupId,startSyncV2,SYNC_V2_CHANGED,SYNC_V2_STATUS,tick,type CloudLibraryRow} from '../lib/syncV2'
import './nutstore-page.css'
const PdfViewer=lazy(()=>import('../research/preview/PdfViewer').then(m=>({default:m.PdfViewer})))
const Markdown=lazy(()=>import('./Markdown').then(m=>({default:m.Markdown})))
const SettingsDialog=lazy(()=>import('./SettingsDialog').then(m=>({default:m.SettingsDialog})))
type Item={kind:'raw';row:NutstoreEntry}|{kind:'vault';row:CloudLibraryRow}
const itemKey=(item:Item)=>item.kind==='raw'?'raw:'+JSON.stringify([item.row.segments,item.row.etag||item.row.modified,item.row.size]):'vault:'+item.row.id
const originalName=(row:NutstoreEntry)=>row.segments[0]===NUTSTORE_ACCOUNT_FOLDER?row.name.replace(/ \[([a-f0-9]{16})\](?=\.(?:pdf|md|markdown)$)/i,''):row.name
const titleOf=(item:Item)=>item.kind==='raw'?originalName(item.row):item.row.title
const fileName=(item:Item)=>item.kind==='raw'?originalName(item.row):item.row.filename
const isPdf=(item:Item)=>item.kind==='raw'?/\.pdf$/i.test(item.row.name):item.row.kind==='pdf'
const mobileTypeIcon=(item:Item)=>{
 const name=fileName(item).toLowerCase()
 if(isPdf(item))return pdfTypeIcon
 if(/\.(md|markdown)$/.test(name))return markdownTypeIcon
 if(/\.(docx?|rtf)$/.test(name))return wordTypeIcon
 if(/\.(xlsx?|csv|tsv)$/.test(name))return tableTypeIcon
 if(/\.(pptx?)$/.test(name))return pptTypeIcon
 if(/\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(name))return imageTypeIcon
 if(/\.(zip|7z|rar|tar|gz)$/.test(name))return zipTypeIcon
 return genericTypeIcon
}
const isReadable=(item:Item)=>item.kind==='raw'?item.row.readable:item.row.uploaded||!!item.row.localId
const sizeText=(n:number)=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>0?Math.max(1,Math.round(n/1024))+' KB':'—'
type AccountUploadRow={id:string;title:string;filename:string;size:number;local:boolean}
type Preview={item:Item;token:number;blob?:Blob;progress:number;error?:string;saving?:boolean;saved?:string}
const compactDate=(value:string|number)=>{if(!value)return '';const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'}).format(date):''}
const dateText=(value:string|number)=>{if(!value)return undefined;const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'}).format(date):typeof value==='string'?value:undefined}
const typeText=(item:Item)=>isPdf(item)?'PDF':/\.(?:md|markdown)$/i.test(fileName(item))?'Markdown':fileName(item).split('.').length>1?fileName(item).split('.').pop()!.toUpperCase():'\u6587\u4ef6'
function message(e:unknown){return e instanceof Error?e.message:'操作失败，请重试'}
interface Props{onNav:(key:NavKey)=>void;onOpenPaper:(id:string)=>void}

export function NutstorePage({onNav,onOpenPaper}:Props){
 const mobile=isMobileShell()
 const [narrow,setNarrow]=useState(()=>window.matchMedia('(max-width:819px)').matches)
 useEffect(()=>{const mq=window.matchMedia('(max-width:819px)');const update=()=>setNarrow(mq.matches);mq.addEventListener('change',update);return()=>mq.removeEventListener('change',update)},[])
 const sidePreview=!mobile&&!narrow
 const [inspectorTab,setInspectorTab]=useState<'preview'|'info'>('preview')
 const [mobileView,setMobileView]=useState<'list'|'grid'>(()=>{try{return localStorage.getItem('paperead.nutstore.mobileView')==='grid'?'grid':'list'}catch{return 'list'}})
 const toggleMobileView=()=>setMobileView(previous=>{const next=previous==='list'?'grid':'list';try{localStorage.setItem('paperead.nutstore.mobileView',next)}catch{}return next})
 const [status,setStatus]=useState(nutstoreStatus),[group,setGroup]=useState(syncV2GroupId),[rows,setRows]=useState(syncV2CloudRows)
 const [tab,setTab]=useState<'files'|'vault'>('files'),[folder,setFolder]=useState<string[]>([]),[files,setFiles]=useState<NutstoreEntry[]>([])
 const [loading,setLoading]=useState(false),[limited,setLimited]=useState(false),[error,setError]=useState(''),[query,setQuery]=useState(''),[epoch,setEpoch]=useState(0)
 const [connectedReady,setConnectedReady]=useState(false),[settings,setSettings]=useState(false),[uploadOpen,setUploadOpen]=useState(false),[uploadQuery,setUploadQuery]=useState('')
 const [accountRows,setAccountRows]=useState<AccountUploadRow[]>([])
 const [uploadSelected,setUploadSelected]=useState<Set<string>>(new Set()),[selecting,setSelecting]=useState(false),[selected,setSelected]=useState<Set<string>>(new Set())
 const [inspectorKey,setInspectorKey]=useState(''),[checkingKey,setCheckingKey]=useState(''),[inspectorError,setInspectorError]=useState<{key:string;message:string}|null>(null),[pdfMetadata,setPdfMetadata]=useState<Record<string,PdfPreviewMetadata>>({})
 const [preview,setPreview]=useState<Preview|null>(null),[urlState,setUrlState]=useState<{blob:Blob;url:string}|null>(null),[markdownState,setMarkdownState]=useState<{blob:Blob;text:string}|null>(null)
 const [batch,setBatch]=useState(''),[notice,setNotice]=useState(''),[saved,setSaved]=useState<Record<string,string>>({})
 const previewToken=useRef(0),alive=useRef(true),operation=useRef(false)
 const previewCache=useRef<{key:string;blob:Blob}|null>(null)
 const accountMode=!status.group
 const connected=status.configured&&(accountMode||status.group===group)
 useEffect(()=>{
  alive.current=true
  const update=()=>{setStatus(nutstoreStatus());setGroup(syncV2GroupId());setRows(syncV2CloudRows())}
  window.addEventListener(NUTSTORE_STATUS,update);window.addEventListener(SYNC_V2_CHANGED,update);window.addEventListener(SYNC_V2_STATUS,update)
  void Promise.all([startNutstore(),startSyncV2()]).then(()=>{if(alive.current){update();setConnectedReady(true)}})
  return()=>{alive.current=false;previewToken.current++;window.removeEventListener(NUTSTORE_STATUS,update);window.removeEventListener(SYNC_V2_CHANGED,update);window.removeEventListener(SYNC_V2_STATUS,update)}
 },[])
 const folderKey=JSON.stringify(folder)
 useEffect(()=>{
  if(!connected||(!accountMode&&tab!=='files'))return
  const target=accountMode&&tab==='vault'?[NUTSTORE_ACCOUNT_FOLDER]:folder
  let active=true;setLoading(true);setError('');setLimited(false)
  void listNutstoreFiles(target).then(result=>{if(active){setFiles(result.entries);setLimited(result.limited)}}).catch(e=>{if(active){setFiles([]);setError(message(e))}}).finally(()=>{if(active)setLoading(false)})
  return()=>{active=false}
 },[connected,accountMode,status.account,tab,folderKey,epoch])
 useEffect(()=>{
  if(!preview?.blob)return
  const blob=preview.blob,url=URL.createObjectURL(blob);let active=true;setUrlState({blob,url});setMarkdownState(null)
  if(!isPdf(preview.item))void blob.slice(0,1024*1024).text().then(v=>{if(active)setMarkdownState({blob,text:v})})
  return()=>{active=false;URL.revokeObjectURL(url);setUrlState(null)}
 },[preview?.blob])
 useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(''),3500);return()=>window.clearTimeout(timer)},[notice])
 useEffect(()=>{previewToken.current++;previewCache.current=null;setPreview(null);setSaved({});setInspectorKey('');setCheckingKey('');setInspectorError(null);setPdfMetadata({});setFiles([]);setFolder([]);setTab('files');setUploadOpen(false);setAccountRows([]);setUploadSelected(new Set());setSelected(new Set())},[status.account,status.group])
 useEffect(()=>{if(connectedReady&&!connected){previewToken.current++;setPreview(null);setInspectorKey('');setCheckingKey('');setFiles([]);setUploadOpen(false);setSelected(new Set())}},[connectedReady,connected])
 const items:Item[]=useMemo(()=>tab==='files'||accountMode?files.filter(row=>tab==='files'||!row.folder).map(row=>({kind:'raw',row})):rows.filter(row=>row.uploaded||row.queued).map(row=>({kind:'vault',row})),[tab,accountMode,files,rows])
 const visible=items.filter(i=>titleOf(i).toLowerCase().includes(query.trim().toLowerCase()))
 const activeSelections=items.filter(i=>selected.has(itemKey(i))&&isReadable(i))
 const uploadRows=(accountMode?accountRows.filter(row=>row.size>0&&row.size<=NUTSTORE_UPLOAD_LIMIT):rows.filter(row=>row.localId&&!row.uploaded&&!row.queued)).filter(row=>!uploadQuery.trim()||row.title.toLowerCase().includes(uploadQuery.trim().toLowerCase()))
 const chooseTab=(next:'files'|'vault')=>{closeInspector();setFiles([]);setTab(next);setSelected(new Set());setSelecting(false);setQuery('');setError('')}
 const goto=(path:string[])=>{closeInspector();setFolder(path);setFiles([]);setQuery('');setSelected(new Set());setSelecting(false)}
 const toggle=(set:Set<string>,key:string)=>{const next=new Set(set);if(next.has(key))next.delete(key);else next.add(key);return next}
 const savedKey=(item:Item)=>JSON.stringify([status.account,status.group,itemKey(item)])
 const localId=(item:Item)=>item.kind==='vault'?rows.find(row=>row.id===item.row.id)?.localId??saved[savedKey(item)]:saved[savedKey(item)]
 // Both file lists expose verified local save state without reading a cloud original.
 useEffect(()=>{
  if(!connected||!files.length)return
  let active=true;const account=status.account,currentGroup=status.group
  void (async()=>{
   const refs=await readNutstoreSavedRefs(account,currentGroup,files);if(!active||!refs.length)return
   const available=new Set((await listOffline().catch(()=>[])).map(row=>row.id));if(!mobile)for(const row of await listPapers().catch(()=>[]))available.add(row.id);if(!active)return
   const found:Record<string,string>={}
   for(const ref of refs)if(available.has(ref.id))found[JSON.stringify([account,currentGroup,itemKey({kind:'raw',row:ref.entry})])]=ref.id
   if(active&&Object.keys(found).length)setSaved(old=>({...old,...found}))
  })().catch(()=>undefined)
  return()=>{active=false}
 },[mobile,connected,status.account,status.group,files])
 const inspectorItem=visible.find(item=>itemKey(item)===inspectorKey)
 const inspectedKey=inspectorItem?savedKey(inspectorItem):''
 const inspectedSaved=inspectorItem?localId(inspectorItem):undefined
 useEffect(()=>{if(previewCache.current?.key!==inspectedKey)previewCache.current=null},[inspectedKey])
 useEffect(()=>{
  if(!inspectorItem||inspectorItem.kind!=='raw'||inspectedSaved||!inspectorItem.row.etag||!connected)return
  let active=true;setCheckingKey(inspectedKey)
  const row=inspectorItem.row,account=status.account,currentGroup=status.group
  void (async()=>{
   const id=await readNutstoreSavedRef(account,currentGroup,row);if(!id||!active)return
   const exists=(await listOffline().catch(()=>[])).some(p=>p.id===id)||(!mobile&&(await listPapers().catch(()=>[])).some(p=>p.id===id))
   if(active&&exists)setSaved(old=>({...old,[inspectedKey]:id}))
  })().catch(()=>undefined).finally(()=>{if(active)setCheckingKey(k=>k===inspectedKey?'':k)})
  return()=>{active=false;setCheckingKey(k=>k===inspectedKey?'':k)}
 },[inspectedKey,inspectedSaved,connected])
 const remember=(item:Item,id:string)=>{
  setSaved(old=>({...old,[savedKey(item)]:id}))
  if(item.kind==='raw')void rememberNutstoreSavedRef(status.account,status.group,item.row,id).catch(()=>undefined)
 }
 const loadBlob=(item:Item,progress:(done:number,total:number)=>void,active:()=>boolean)=>item.kind==='raw'?readNutstoreFile(item.row,progress,active):previewCloudLibrary(item.row.id,progress,active)
 const openPreview=async(item:Item)=>{
  if(!isReadable(item))return
  const token=++previewToken.current,key=savedKey(item)
  const cached=previewCache.current?.key===key?previewCache.current.blob:undefined
  setPreview({item,token,progress:cached?100:0,blob:cached,saved:localId(item)??undefined})
  if(cached)return
  try{
   const blob=await loadBlob(item,(done,total)=>{if(previewToken.current===token)setPreview(p=>p?{...p,progress:Math.floor(done/Math.max(1,total)*100)}:p)},()=>alive.current&&previewToken.current===token)
   if(alive.current&&previewToken.current===token){previewCache.current={key,blob};setPreview(p=>p?{...p,blob,progress:100}:p)}
  }catch(e){if(alive.current&&previewToken.current===token)setPreview(p=>p?{...p,error:message(e)}:p)}
 }
 const closePreview=()=>{previewToken.current++;setPreview(null)}
 const closeInspector=()=>{closePreview();setInspectorKey('');previewCache.current=null}
 const selectItem=(item:Item)=>{
  const key=itemKey(item)
  if(inspectorKey===key)return
  closePreview();setInspectorKey(key);setInspectorTab(isReadable(item)?'preview':'info')
  if(sidePreview&&isReadable(item))void openPreview(item)
 }
 useEffect(()=>{if(!sidePreview)return;const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')closeInspector()};window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape)},[sidePreview])
 useEffect(()=>{if(inspectorKey&&!inspectorItem)closeInspector()},[inspectorKey,inspectorItem])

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
  try{const id=await saveBlob(target.item,target.blob!);remember(target.item,id);if(previewToken.current===token)setPreview(p=>p?{...p,saved:id,saving:false}:p);setNotice('已保存到文献库');void tick()}
  catch(e){if(previewToken.current===token)setPreview(p=>p?{...p,saving:false,error:message(e)}:p)}
  finally{operation.current=false}
 }
 const saveItems=async(targets:Item[])=>{
  if(operation.current||!targets.length)return
  operation.current=true;setInspectorError(null);let done=0;const failed=new Set<string>()
  const active=()=>alive.current&&nutstoreStatus().configured&&nutstoreStatus().account===status.account&&nutstoreStatus().group===status.group
  for(const item of targets){
   try{
    if(!active())break
    setBatch('正在下载 '+(done+failed.size+1)+'/'+targets.length+' · '+titleOf(item))
    const existing=localId(item)
    const cached=previewCache.current?.key===savedKey(item)?previewCache.current.blob:undefined
    const id=existing??await saveBlob(item,cached??await loadBlob(item,(n,t)=>setBatch('正在下载 '+(done+failed.size+1)+'/'+targets.length+' · '+Math.floor(n/Math.max(1,t)*100)+'%'),active))
    if(active())remember(item,id);done++
   }catch{failed.add(itemKey(item))}
  }
  if(active()){setNotice(failed.size?'已保存 '+done+' 篇，'+failed.size+' 篇未完成':'已保存 '+done+' 篇到文献库');setSelected(failed);if(!failed.size)setSelecting(false);setBatch('');void tick()}
  if(alive.current)setBatch('')
  operation.current=false
 }
 const upload=async()=>{
  if(!uploadSelected.size||operation.current)return
  operation.current=true
  try{
   if(accountMode){
    const chosen=accountRows.filter(row=>uploadSelected.has(row.id)),account=status.account
    const active=()=>alive.current&&nutstoreStatus().configured&&!nutstoreStatus().group&&nutstoreStatus().account===account
    let done=0,failed=0,lastError=''
    setUploadOpen(false);setUploadSelected(new Set())
    for(const row of chosen){
     if(!active())break
     setBatch('\u6b63\u5728\u4e0a\u4f20 '+(done+failed+1)+'/'+chosen.length+' · '+row.title)
     try{
      let blob:Blob|null
      if(row.local)blob=await readSyncOriginal(row.id)
      else{const response=await fetch('/api/papers/'+encodeURIComponent(row.id)+'/file',{signal:AbortSignal.timeout(55000)});blob=response.ok?await response.blob():null}
      if(!blob?.size||blob.size>NUTSTORE_UPLOAD_LIMIT)throw new Error('\u539f\u4ef6\u4e0d\u53ef\u7528\uff0c\u6216\u8d85\u8fc7 32 MB')
      const extension=row.filename.match(/\.(?:pdf|md|markdown)$/i)?.[0]??'.pdf'
      const name=row.title.trim()?row.title.replace(/\.(?:pdf|md|markdown)$/i,'')+extension:row.filename
      await uploadNutstoreOriginal(name,blob,active);done++
     }catch(e){failed++;lastError=message(e)}
    }
    if(active()){chooseTab('vault');setEpoch(v=>v+1);setNotice(failed?'\u5df2\u4e0a\u4f20 '+done+' \u7bc7\uff0c'+failed+' \u7bc7\u5931\u8d25\uff1a'+lastError:'\u5df2\u4e0a\u4f20 '+done+' \u7bc7')}
    return
   }
   await queueCloudLibraryUpload(Array.from(uploadSelected));setUploadOpen(false);setUploadSelected(new Set());chooseTab('vault');setNotice('已加入上传队列')}
  catch(e){setNotice(message(e))}
  finally{setBatch('');operation.current=false}
 }
 const openUpload=()=>{
  setUploadQuery('');setUploadSelected(new Set());setUploadOpen(true)
  if(!accountMode){void tick();return}
  setAccountRows([])
  void (async()=>{
   const rows=new Map<string,AccountUploadRow>()
   if(!mobile)for(const row of await listPapers().catch(()=>[]))rows.set(row.id,{id:row.id,title:row.title,filename:row.filename,size:row.size,local:false})
   for(const row of await listOffline())if(row.source==='markdown'||row.source==='paper'&&row.hasPdf){
    const filename=row.filename||row.title+(row.source==='markdown'?'.md':'.pdf')
    const original=await readSyncOriginal(row.id)
    if(original?.size)rows.set(row.id,{id:row.id,title:row.title,filename:/\.(pdf|md|markdown)$/i.test(filename)?filename:filename+(row.source==='markdown'?'.md':'.pdf'),size:original.size,local:true})
   }
   if(alive.current)setAccountRows([...rows.values()])
  })().catch(e=>setNotice(message(e)))
 }
 const inspectorFields=inspectorItem?[
       {label:'文件名',value:inspectorItem.kind==='raw'?inspectorItem.row.name:inspectorItem.row.filename},
       {label:'类型',value:typeText(inspectorItem)},
       {label:'大小',value:inspectorItem.row.size>0?`${sizeText(inspectorItem.row.size)} (${inspectorItem.row.size.toLocaleString('zh-CN')} 字节)`:undefined},
       {label:inspectorItem.kind==='raw'?'修改时间':'创建时间',value:dateText(inspectorItem.kind==='raw'?inspectorItem.row.modified:inspectorItem.row.createdAt)},
       {label:'目录',value:inspectorItem.kind==='raw'?`坚果云 / ${inspectorItem.row.segments.slice(0,-1).join(' / ')}`:'旧版配对加密库'},
       {label:'保存状态',value:checkingKey===inspectedKey?'正在检查本机':inspectedSaved?'已保存到本机':'未保存'},
       {label:'PDF 标题',value:pdfMetadata[inspectedKey]?.title},
       {label:'PDF 作者',value:pdfMetadata[inspectedKey]?.authors},
       {label:'页数',value:pdfMetadata[inspectedKey]?.pages},
     ]:[]
 const renderPreview=(preview:Preview)=><>   <div className="nutstore-preview-body">{preview.error&&!preview.blob?<div className="nutstore-empty"><p>{preview.error}</p><button className="btn ghost" onClick={()=>void openPreview(preview.item)}>重试</button></div>:preview.blob?isPdf(preview.item)?urlState?.blob===preview.blob&&<Suspense fallback={<div className="nutstore-empty">正在渲染 PDF…</div>}><PdfViewer key={urlState.url} url={urlState.url} title={titleOf(preview.item)} onMetadata={metadata=>{if(alive.current&&previewToken.current===preview.token)setPdfMetadata(old=>({...old,[savedKey(preview.item)]:metadata}))}}/></Suspense>:<div className="nutstore-markdown"><Suspense fallback={<p>正在渲染…</p>}><Markdown text={markdownState?.blob===preview.blob?markdownState.text:""} localDocument/></Suspense>{preview.blob.size>1024*1024&&<p>预览已截取前 1 MB，保存后可阅读全文。</p>}</div>:<div className="nutstore-empty"><CloudDownload size={32}/><h3>正在读取云端文献</h3><progress max={100} value={preview.progress}/><span>{preview.progress}%</span></div>}</div>
   {preview.error&&preview.blob&&<div className="nutstore-preview-error" role="alert">{preview.error}</div>}</>
 const selectPreviewTab=()=>{
  setInspectorTab('preview')
  if(inspectorItem&&isReadable(inspectorItem)&&(!preview||itemKey(preview.item)!==itemKey(inspectorItem)))void openPreview(inspectorItem)
 }
 return <div className="library workspace-glass workspace-nutstore" data-mobile-list={mobile?mobileView:undefined}>
  <Sidebar active="nutstore" settingsOpen={settings} onNav={key=>{setSettings(false);if(key!=='nutstore')onNav(key)}} onSettings={()=>setSettings(true)}/>
  <main className="library-main nutstore-main">
   <div className="cloud-library-with-inspector"><div className="cloud-library-main">
   <header className="library-head nutstore-page-head"><div><h1>坚果云</h1><p>{connected?'已连接 · 按需下载':'个人云文献库'}</p></div>{connected&&<button className="btn primary nutstore-upload-btn" disabled={!!batch} onClick={openUpload}><CloudUpload size={17}/><span>{mobile?'上传':'上传文献'}</span></button>}</header>
   {!connectedReady?<div className="nutstore-empty">正在读取连接…</div>:!connected?<div className="nutstore-empty"><img src={nutstoreLogo} alt="" width={32} height={32}/><h3>坚果云未连接</h3><button className="btn primary" onClick={()=>setSettings(true)}>前往设置</button></div>:<>
    <div className="nutstore-toolbar"><div className="nutstore-tabs" aria-label="云端目录"><button data-active={tab==='files'} onClick={()=>chooseTab('files')}>我的网盘</button><button data-active={tab==='vault'} onClick={()=>chooseTab('vault')}>已上传文献</button></div>{mobile&&<button className="nutstore-icon-button nutstore-mobile-view-toggle" aria-label={mobileView==='list'?'切换网格':'切换列表'} title={mobileView==='list'?'切换网格':'切换列表'} onClick={toggleMobileView}>{mobileView==='list'?<LayoutGrid size={18}/>:<List size={19}/>}</button>}<button className="nutstore-icon-button" aria-label="刷新" title="刷新" onClick={()=>{setEpoch(x=>x+1);void tick()}}><RefreshCw size={17}/></button></div>
    {tab==='files'&&<div className="nutstore-crumb"><button onClick={()=>goto([])}>坚果云</button>{folder.map((part,i)=><span key={folder.slice(0,i+1).join('/')}><ChevronRight size={13}/><button onClick={()=>goto(folder.slice(0,i+1))}>{part}</button></span>)}</div>}
    <div className="nutstore-search-row"><label className="nutstore-search"><Search size={17}/><input placeholder="搜索当前目录" value={query} onChange={e=>setQuery(e.target.value)}/></label><button className="nutstore-select-button" data-active={selecting} onClick={()=>{closeInspector();setSelecting(v=>!v);setSelected(new Set())}}><CheckSquare size={17}/>{selecting?'取消':'选择'}</button></div>
    {(status.busy&&status.current||batch)&&<div className="nutstore-transfer" role="status"><span>{batch||status.message+' · '+status.current}</span>{!batch&&<><progress max={100} value={status.percent}/><b>{status.percent}%</b></>}</div>}
    {selecting&&<div className="nutstore-selection-toolbar"><label><input type="checkbox" checked={visible.filter(isReadable).length>0&&visible.filter(isReadable).every(i=>selected.has(itemKey(i)))} onChange={e=>setSelected(e.target.checked?new Set(visible.filter(isReadable).map(itemKey)):new Set())}/> 全选</label><button className="btn primary" disabled={!activeSelections.length||!!batch} onClick={()=>void saveItems(activeSelections)}><CloudDownload size={15}/> 下载选中 ({activeSelections.length})</button></div>}
    {error&&tab==='files'&&<div className="nutstore-empty"><p>{error}</p><button className="btn ghost" onClick={()=>setEpoch(v=>v+1)}>重试</button></div>}
    {limited&&<p className="nutstore-limit">本目录达到坚果云单次返回上限，请进入子文件夹查找其余文献。</p>}
    {loading&&tab==='files'?<div className="nutstore-empty">正在读取云端目录…</div>:!error||tab==='vault'?<>
     {mobile&&<div className="nutstore-list-heading"><span>名称</span><span>大小 / 状态</span></div>}
     <div className={'nutstore-file-list'+(!mobile?' cloud-dense-table':'')} data-view={mobile?mobileView:"desktop"} data-selecting={selecting}>
      {!mobile&&<div className="cloud-dense-header nutstore-dense-header"><span className="cloud-dense-name">{selecting&&<i className="nutstore-dense-check-spacer"/>}名称</span><span className="cloud-dense-status">状态</span><span className="cloud-dense-date">修改日期</span><span className="cloud-dense-kind">类型</span><span className="cloud-dense-size">大小</span><span className="cloud-dense-action" aria-hidden="true"/></div>}
      {visible.map(item=>{
       const row=item.row,key=itemKey(item),folderItem=item.kind==='raw'&&item.row.folder,downloaded=!!localId(item),queued=item.kind==='vault'&&item.row.queued&&!item.row.uploaded
       if(!mobile){
        const date=item.kind==='raw'?item.row.modified:item.row.createdAt
        const activate=()=>folderItem?goto((item as {kind:'raw';row:NutstoreEntry}).row.segments):selecting?isReadable(item)&&setSelected(v=>toggle(v,key)):selectItem(item)
        const fileStatus=folderItem?'':queued?'等待上传':downloaded?'已保存':'云端'
        return <div className="nutstore-file-row cloud-dense-row nutstore-dense-row" key={key} data-selected={selected.has(key)||inspectorKey===key} data-folder={folderItem} onClick={event=>{if(!(event.target as HTMLElement).closest('button,input'))activate()}}>
         <div className="cloud-dense-name nutstore-dense-name">
          {selecting&&(folderItem?<i className="nutstore-dense-check-spacer"/>:<input type="checkbox" aria-label={'选择 '+titleOf(item)} disabled={!isReadable(item)} checked={selected.has(key)} onChange={()=>setSelected(v=>toggle(v,key))}/>)}
          <button className="nutstore-file-open" disabled={selecting&&!folderItem&&!isReadable(item)} onClick={activate} title={titleOf(item)}><span className={'nutstore-file-icon'+(folderItem?' folder':'')}>{folderItem?<Folder size={19}/>:<img className="nutstore-filetype" src={mobileTypeIcon(item)} alt=""/>}</span><b className="nutstore-dense-title">{titleOf(item)}</b></button>
         </div>
         <span className="cloud-dense-status" data-local={downloaded}>{fileStatus}</span>
         <span className="cloud-dense-date" title={dateText(date)}>{compactDate(date)}</span>
         <span className="cloud-dense-kind" title={folderItem?'文件夹':typeText(item)}>{folderItem?'文件夹':typeText(item)}</span>
         <span className="cloud-dense-size">{folderItem?'':row.size>0?(row.size<1024?row.size+' B':sizeText(row.size)):'—'}</span>
         <span className="cloud-dense-action">{folderItem?<button className="nutstore-row-action" aria-label={'打开 '+titleOf(item)} onClick={activate}><ChevronRight size={15}/></button>:!selecting&&<button className="nutstore-row-action" aria-label={downloaded?'打开文献 '+titleOf(item):'下载 '+titleOf(item)} title={downloaded?'打开文献':'保存到文献库'} disabled={!isReadable(item)||!!batch} onClick={()=>downloaded?onOpenPaper(localId(item)!):void saveItems([item])}>{downloaded?<Check size={15}/>:<CloudDownload size={15}/>}</button>}</span>
        </div>
       }
       return <div className="nutstore-file-row" key={key} data-selected={selected.has(key)||inspectorKey===key} data-folder={folderItem} onClick={folderItem?event=>{if(!(event.target as HTMLElement).closest("button,input"))goto((item as {kind:"raw";row:NutstoreEntry}).row.segments)}:undefined}>
        {selecting&&!folderItem&&<input type="checkbox" aria-label={'选择 '+titleOf(item)} disabled={!isReadable(item)} checked={selected.has(key)} onChange={()=>setSelected(v=>toggle(v,key))}/>}
        <button className="nutstore-file-open" disabled={selecting&&!folderItem&&!isReadable(item)} onClick={()=>folderItem?goto((item as {kind:'raw';row:NutstoreEntry}).row.segments):selecting?setSelected(v=>toggle(v,key)):selectItem(item)} title={titleOf(item)}><span className={'nutstore-file-icon'+(folderItem?' folder':'')}>{folderItem?<Folder size={22}/>:<img className="nutstore-filetype nutstore-mobile-filetype" src={mobileTypeIcon(item)} alt=""/>}</span><span className="nutstore-file-text"><b>{titleOf(item)}</b><small className="nutstore-desktop-subtitle">{folderItem?'文件夹':item.kind==='vault'&&item.row.authors?item.row.authors:isPdf(item)?'PDF 文献':/\.(md|markdown)$/i.test(fileName(item))?'Markdown':'其他文件'}</small><small className="nutstore-mobile-subtitle">{folderItem?'文件夹':`${queued?'等待上传':downloaded?'本机已保存':'云端'}${row.size>0?' · '+(row.size<1024?row.size+' B':sizeText(row.size)):''}`}</small></span></button>
        <span className="nutstore-file-size">{folderItem?'':queued?'等待上传':downloaded?'已保存':sizeText(row.size)}</span>
        {folderItem?<button className="nutstore-row-action" aria-label={'打开 '+titleOf(item)} onClick={()=>goto((item as {kind:'raw';row:NutstoreEntry}).row.segments)}><ChevronRight size={17}/></button>:<button className="nutstore-row-action" aria-label={downloaded?'打开文献 '+titleOf(item):'下载 '+titleOf(item)} title={downloaded?'打开文献':'保存到文献库'} disabled={!isReadable(item)||!!batch} onClick={()=>downloaded?onOpenPaper(localId(item)!):void saveItems([item])}>{downloaded?<Check size={17}/>:<CloudDownload size={17}/>}</button>}
       </div>
      })}
     </div>
     {!visible.length&&<div className="nutstore-empty"><img src={nutstoreLogo} alt="" width={30} height={30}/><h3>{query?'没有匹配的文件':tab==='vault'?'还没有上传的文献':'这个文件夹为空'}</h3>{tab==='vault'&&!query&&<button className="btn ghost" onClick={openUpload}>从文献库选择上传</button>}</div>}
    </>:null}
   </>}
   </div>
   {inspectorItem&&!sidePreview&&!preview&&connected&&<CloudDocumentInspector
     title={titleOf(inspectorItem)} sourceLabel="坚果云" sourceIcon={nutstoreLogo}
     fields={inspectorFields}
     error={inspectorError?.key===inspectedKey?inspectorError.message:undefined}
     status={batch|| (inspectedSaved?'已保存到本机文献库':isReadable(inspectorItem)?'云端原件 · 按需读取':inspectorItem.kind==='vault'&&inspectorItem.row.queued?'等待上传':'该文件暂不支持预览或导入')}
     primaryLabel={inspectedSaved?'打开本机':'保存到文献库'}
     onPrimary={()=>inspectedSaved?onOpenPaper(inspectedSaved):void saveItems([inspectorItem])}
     primaryDisabled={(!inspectedSaved&&!isReadable(inspectorItem))||!!batch||checkingKey===inspectedKey}
     previewLabel={isPdf(inspectorItem)?'预览 PDF':'预览文件'} onPreview={()=>void openPreview(inspectorItem)}
     previewDisabled={!isReadable(inspectorItem)||!!batch} onClose={closeInspector}/>}
   {inspectorItem&&sidePreview&&connected&&<aside className="nutstore-side-preview nutstore-preview" role="complementary" aria-label="云端文献预览">
    <header className="nutstore-side-header"><span className="cloud-inspector-source"><img src={nutstoreLogo} alt=""/>坚果云</span><div className="nutstore-side-tabs" role="tablist" aria-label="文献视图"><button role="tab" aria-selected={inspectorTab==='preview'} disabled={!isReadable(inspectorItem)} onClick={selectPreviewTab}>预览</button><button role="tab" aria-selected={inspectorTab==='info'} onClick={()=>setInspectorTab('info')}>信息</button></div><button className="nutstore-icon-button" aria-label="关闭文献详情" onClick={closeInspector}><X size={19}/></button></header>
    <div className="nutstore-side-title" title={titleOf(inspectorItem)}>{titleOf(inspectorItem)}</div>
    {inspectorTab==='preview'?preview&&itemKey(preview.item)===itemKey(inspectorItem)?renderPreview(preview):<div className="nutstore-empty">正在准备预览…</div>:<div className="cloud-inspector-scroll nutstore-side-info"><dl className="cloud-inspector-fields">{inspectorFields.filter(f=>f.value!=null&&String(f.value).trim()!=='').map((field,i)=><div key={field.label+i}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl></div>}
    <footer className="cloud-inspector-actions nutstore-side-actions"><button className="btn primary" disabled={(!inspectedSaved&&!isReadable(inspectorItem))||!!batch||!!preview?.saving||checkingKey===inspectedKey||!!(preview&&!preview.blob&&!preview.error)} onClick={()=>inspectedSaved?onOpenPaper(inspectedSaved):preview?.blob?void savePreview():void saveItems([inspectorItem])}>{inspectedSaved?<Check size={16}/>:<CloudDownload size={16}/>} {inspectedSaved?'打开本机':'保存到文献库'}</button></footer>
   </aside>}
   </div>
  </main>
  {notice&&<div className="nutstore-toast" role="status">{notice}</div>}
  {uploadOpen&&<div className="nutstore-picker-mask" onMouseDown={()=>setUploadOpen(false)}><section className="nutstore-picker" role="dialog" aria-modal="true" aria-label="选择上传文献" onMouseDown={e=>e.stopPropagation()}><header><h3>从文献库上传</h3><button aria-label="关闭" onClick={()=>setUploadOpen(false)}><X size={20}/></button></header><label className="nutstore-search"><Search size={16}/><input placeholder="搜索本地文献" value={uploadQuery} onChange={e=>setUploadQuery(e.target.value)}/></label>{accountMode&&<small style={{padding:'0 16px',color:'var(--muted)'}}>PDF ≤ 32 MB · Markdown ≤ 10 MB · 原件直接保存至你的坚果云</small>}<div className="nutstore-picker-list">{uploadRows.map(row=><label key={row.id}><input type="checkbox" checked={uploadSelected.has(row.id)} onChange={()=>setUploadSelected(v=>toggle(v,row.id))}/><FileText size={18}/><span><b>{row.title}</b><small>{sizeText(row.size)}</small></span></label>)}{!uploadRows.length&&<div className="nutstore-empty">没有可上传的文献</div>}</div><footer><label><input type="checkbox" checked={uploadRows.length>0&&uploadRows.every(r=>uploadSelected.has(r.id))} onChange={e=>setUploadSelected(e.target.checked?new Set(uploadRows.map(r=>r.id)):new Set())}/> 全选</label><button className="btn primary" disabled={!uploadSelected.size||!!batch} onClick={()=>void upload()}><CloudUpload size={16}/> 上传 {uploadSelected.size} 篇</button></footer></section></div>}
  {preview&&!sidePreview&&<div className="nutstore-preview-mask" role="dialog" aria-modal="true" aria-label="云文献预览"><section className="nutstore-preview"><header><button className="nutstore-icon-button" aria-label="返回" onClick={closePreview}><ArrowLeft size={20}/></button><div><b>{titleOf(preview.item)}</b><small>{sizeText(preview.item.row.size)} · {preview.saved?'已保存到文献库':'云端预览'}</small></div><button className="btn primary" disabled={preview.saving||(!preview.blob&&!preview.saved)} onClick={()=>preview.saved?onOpenPaper(preview.saved):void savePreview()}>{preview.saved?<Check size={16}/>:<CloudDownload size={16}/>}<span>{preview.saving?'保存中…':preview.saved?'打开文献':'保存到文献库'}</span></button></header>
   {renderPreview(preview)}
  </section></div>}
  {settings&&<Suspense fallback={<div/>}><SettingsDialog open={settings} onClose={()=>setSettings(false)} initialConnection/></Suspense>}
 </div>
}