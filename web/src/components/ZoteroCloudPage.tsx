import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react'
import {ArrowLeft,Check,ChevronRight,CloudDownload,CloudUpload,Folder,Grid2X2,List,RefreshCw,Search,CheckSquare,X,LogOut} from 'lucide-react'
import {Sidebar,type NavKey} from './Sidebar'
import {CloudDocumentInspector} from './CloudDocumentInspector'
import {CloudPreviewHeader} from './CloudPreviewHeader'
import {ZoteroConnectionPanel,useZoteroCloud} from './ZoteroConnectionPanel'
import {zoteroCloudCollections,zoteroCloudItems,zoteroCloudPreview,zoteroCloudDetails,zoteroCloudDownload,zoteroCloudUpload,zoteroLocalPapers,refreshZoteroCloud,disconnectZoteroCloud,type CloudZoteroDetails,type CloudZoteroCollection,type CloudZoteroItem,type LocalZoteroPaper} from '../lib/zoteroCloud'
import zoteroLogo from '../assets/zotero.png'
import pdfFileIcon from '../assets/file-icons/pdf.svg'
import recordFileIcon from '../assets/file-icons/bibliographic-record.svg'
import './zotero-cloud.css'
const PdfViewer=lazy(()=>import('../research/preview/PdfViewer').then(m=>({default:m.PdfViewer})))
const SettingsDialog=lazy(()=>import('./SettingsDialog').then(m=>({default:m.SettingsDialog})))
type Props={onNav:(key:NavKey)=>void;onOpenPaper:(id:string)=>void}
type Preview={item:CloudZoteroItem;file?:{blob:Blob;filename:string};localId?:string;error?:string;saving?:boolean}
const readable=(item:CloudZoteroItem)=>!!item.pdf||!!item.attachment_unknown||!!item.local_id
const err=(e:unknown)=>typeof e==='string'?e:e instanceof Error?e.message:'Zotero 操作失败'
const sizeText=(size:number)=>size>=1048576?(size/1048576).toFixed(1)+' MB':Math.max(1,Math.round(size/1024))+' KB'
const itemTypeNames:Record<string,string>={journalArticle:'期刊文章',conferencePaper:'会议论文',book:'图书',bookSection:'书籍章节',thesis:'学位论文',report:'报告',preprint:'预印本',webpage:'网页',attachment:'附件',magazineArticle:'杂志文章',newspaperArticle:'报纸文章',patent:'专利',dataset:'数据集',standard:'标准',presentation:'演示文稿',document:'文档',manuscript:'手稿'}
const itemTypeName=(value?:string)=>value?itemTypeNames[value]||value:undefined
const creatorNames:Record<string,string>={author:'作者',editor:'编辑',bookAuthor:'书籍作者',translator:'译者',contributor:'贡献者',seriesEditor:'系列编辑',reviewedAuthor:'评述对象',inventor:'发明人',director:'导演',programmer:'程序员',presenter:'演讲者',interviewee:'受访者'}
const creatorName=(role:string)=>creatorNames[role]||role||'创作者'
const zoteroExtraFields:Array<[string,string]>=[['journalAbbreviation','刊名简称'],['conferenceName','会议名称'],['bookTitle','书名'],['proceedingsTitle','会议论文集'],['university','大学'],['institution','机构'],['series','系列'],['seriesTitle','系列标题'],['seriesText','系列描述'],['seriesNumber','系列编号'],['numberOfVolumes','卷数'],['shortTitle','短标题'],['archive','档案'],['archiveLocation','档案位置'],['libraryCatalog','馆藏目录'],['callNumber','索书号'],['rights','权利'],['accessDate','访问日期'],['extra','额外信息']]

export function ZoteroCloudPage({onNav,onOpenPaper}:Props){
 const status=useZoteroCloud()
 const [collections,setCollections]=useState<CloudZoteroCollection[]>([]),[folder,setFolder]=useState('')
 const [items,setItems]=useState<CloudZoteroItem[]>([]),[total,setTotal]=useState(0),[next,setNext]=useState(0),[hasMore,setHasMore]=useState(false)
 const [query,setQuery]=useState(''),[debounced,setDebounced]=useState(''),[view,setView]=useState<'list'|'grid'>(()=>localStorage.getItem('paperead.zotero.view')==='grid'?'grid':'list')
 const [loading,setLoading]=useState(false),[moreLoading,setMoreLoading]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[refresh,setRefresh]=useState(0)
 const [selecting,setSelecting]=useState(false),[selected,setSelected]=useState<Set<string>>(new Set()),[saved,setSaved]=useState<Record<string,string>>({}),[knownPdf,setKnownPdf]=useState<Record<string,boolean>>({})
 const [detailItem,setDetailItem]=useState<CloudZoteroItem|null>(null),[detail,setDetail]=useState<CloudZoteroDetails|null>(null),[detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState('')
 const [preview,setPreview]=useState<Preview|null>(null),[url,setUrl]=useState(''),[settings,setSettings]=useState(false)
 const [wide,setWide]=useState(()=>window.matchMedia('(min-width:820px)').matches),[detailTab,setDetailTab]=useState<'preview'|'info'>('preview')
 useEffect(()=>{const mq=window.matchMedia('(min-width:820px)');const sync=()=>setWide(mq.matches);mq.addEventListener('change',sync);return()=>mq.removeEventListener('change',sync)},[])
 const [uploadOpen,setUploadOpen]=useState(false),[locals,setLocals]=useState<LocalZoteroPaper[]>([]),[uploadQuery,setUploadQuery]=useState(''),[uploads,setUploads]=useState<Set<string>>(new Set()),[batch,setBatch]=useState('')
 const alive=useRef(true),loadToken=useRef(0),previewToken=useRef(0),detailToken=useRef(0),operation=useRef(false)
 const scope=status.userId+':'+status.libraryType+':'+status.groupId
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;previewToken.current++;loadToken.current++}},[])
 useEffect(()=>{const t=window.setTimeout(()=>setDebounced(query.trim()),250);return()=>window.clearTimeout(t)},[query])
 useEffect(()=>{setFolder('');setItems([]);setCollections([]);setSaved({});setKnownPdf({});setSelected(new Set());detailToken.current++;setDetailItem(null);setDetail(null);setPreview(null);setUploadOpen(false);previewToken.current++;setQuery('')},[scope,status.configured])
 useEffect(()=>{if(!status.verified)return;let live=true;void zoteroCloudCollections().then(v=>{if(live)setCollections(v)}).catch(e=>{if(live)setError(err(e))});return()=>{live=false}},[scope,status.verified,refresh])
 const load=async(append=false)=>{
  if(!status.verified)return
  const token=++loadToken.current
  if(append)setMoreLoading(true);else{setLoading(true);setSelected(new Set());setError('')}
  try{
   const page=await zoteroCloudItems({collection:folder,q:debounced,start:append?next:0,refresh:!append&&refresh>0})
   if(!alive.current||token!==loadToken.current)return
   setItems(old=>append?[...old,...page.items.filter(x=>!old.some(v=>v.key===x.key))]:page.items);setTotal(page.total);setNext(page.start+page.limit);setHasMore(page.has_more)
  }catch(e){if(alive.current&&token===loadToken.current){setError(err(e));if(!append)setItems([])}}
  finally{if(alive.current&&token===loadToken.current){setLoading(false);setMoreLoading(false)}}
 }
 useEffect(()=>{void load();return()=>{loadToken.current++}},[scope,status.verified,folder,debounced,refresh])
 useEffect(()=>{if(!preview?.file)return;const next=URL.createObjectURL(preview.file.blob);setUrl(next);return()=>{URL.revokeObjectURL(next);setUrl('')}},[preview?.file])
 useEffect(()=>{if(!notice)return;const t=setTimeout(()=>setNotice(''),4000);return()=>clearTimeout(t)},[notice])
 const children=collections.filter(c=>c.parent===folder)
 const folderPath=useMemo(()=>{let key=folder;const result:CloudZoteroCollection[]=[];const seen=new Set<string>();while(key&&!seen.has(key)){seen.add(key);const c=collections.find(v=>v.key===key);if(!c)break;result.unshift(c);key=c.parent}return result},[collections,folder])
 const closeDetail=()=>{detailToken.current++;previewToken.current++;setPreview(null);setDetailItem(null);setDetail(null);setDetailLoading(false);setDetailError('')}
 const goto=(key:string)=>{closeDetail();setFolder(key);setQuery('');setSelected(new Set());setSelecting(false);setItems([])}
 const toggle=(old:Set<string>,key:string)=>{const n=new Set(old);if(n.has(key))n.delete(key);else n.add(key);return n}
 const localId=(i:CloudZoteroItem)=>saved[i.key]||i.local_id
 const showDetail=async(i:CloudZoteroItem)=>{
  const token=++detailToken.current;previewToken.current++;setPreview(null);setDetailTab('preview');setDetailItem(i);setDetail(null);setDetailLoading(true);setDetailError('')
  try{const value=await zoteroCloudDetails(i);if(alive.current&&token===detailToken.current){setDetail(value);setKnownPdf(old=>({...old,[i.key]:!!value.preview_key}));if(wide&&value.preview_key)void openPreview(i,true,true)}}
  catch(e){if(alive.current&&token===detailToken.current)setDetailError(err(e))}
  finally{if(alive.current&&token===detailToken.current)setDetailLoading(false)}
 }
 const openPreview=async(i:CloudZoteroItem,inline=false,force=false)=>{
  if(inline&&!force)setDetailTab('preview');else if(!inline&&localId(i)){onOpenPaper(localId(i)!);return}
  if(!force&&preview?.item.key===i.key&&preview.file)return
  const token=++previewToken.current
  setPreview({item:i,localId:localId(i)})
  try{const file=await zoteroCloudPreview(i);if(alive.current&&previewToken.current===token)setPreview({item:i,file,localId:localId(i)})}
  catch(e){if(alive.current&&previewToken.current===token)setPreview({item:i,error:err(e)})}
 }
 const closePreview=()=>{previewToken.current++;setPreview(null)}
 const download=async(chosen:CloudZoteroItem[])=>{
  if(operation.current||!chosen.length)return
  operation.current=true;setError('');let successes=0;const errors:string[]=[]
  try{for(let k=0;k<chosen.length;k++){if(!alive.current)break;const i=chosen[k];setBatch('下载 '+(k+1)+'/'+chosen.length)
    try{const id=await zoteroCloudDownload(i);setSaved(old=>({...old,[i.key]:id}));successes++}catch(e){errors.push(i.title+'：'+err(e))}}
   setNotice('已下载 '+successes+' 篇');if(errors.length)setError(errors.slice(0,3).join('；'));setSelected(new Set());setSelecting(false)
  }finally{operation.current=false;setBatch('')}
 }
 const savePreview=async()=>{if(!preview?.file||operation.current)return;const p=preview,token=previewToken.current;operation.current=true;setPreview({...p,saving:true})
  try{const id=await zoteroCloudDownload(p.item,p.file);setSaved(old=>({...old,[p.item.key]:id}));if(token===previewToken.current)setPreview({...p,localId:id,saving:false})}
  catch(e){if(token===previewToken.current)setPreview({...p,error:err(e),saving:false})}finally{operation.current=false}}
 const openUpload=async()=>{setUploads(new Set());setUploadQuery('');setUploadOpen(true);try{setLocals(await zoteroLocalPapers())}catch(e){setError(err(e))}}
 const upload=async()=>{
  if(operation.current||!uploads.size||!status.canWrite)return;operation.current=true;setError('');const chosen=locals.filter(p=>uploads.has(p.id)&&!p.uploaded),errors:string[]=[];let successes=0
  try{for(let k=0;k<chosen.length;k++){if(!alive.current)break;const p=chosen[k];setBatch('上传 '+(k+1)+'/'+chosen.length);try{await zoteroCloudUpload(p,folder);successes++}catch(e){errors.push(p.title+'：'+err(e))}}
   setNotice('已上传 '+successes+' 篇'+(errors.length?'；失败 '+errors.length+' 篇：'+errors[0]:''));setUploadOpen(false);setUploads(new Set());setRefresh(v=>v+1)
  }finally{operation.current=false;setBatch('')}
 }
 const hasCloudPdf=(i:CloudZoteroItem)=>!!i.pdf||knownPdf[i.key]===true
 const attachmentState=(i:CloudZoteroItem)=>localId(i)||i.imported?'已保存':hasCloudPdf(i)?'云端 PDF':knownPdf[i.key]===false?'无云端 PDF':i.attachment_unknown?'附件待检查':'无云端 PDF'
 const dense=wide&&view==='list'
 const selectedItems=items.filter(i=>selected.has(i.key)&&readable(i)&&!localId(i)&&!i.imported)
 const localRows=locals.filter(p=>!p.uploaded&&p.title.toLowerCase().includes(uploadQuery.trim().toLowerCase()))
 const inspector=detailItem?<CloudDocumentInspector title={detailItem.title} subtitle={detail?.creators?.length?undefined:detailItem.authors} sourceLabel="Zotero" sourceIcon={zoteroLogo}
    loading={detailLoading} error={detailError} status={localId(detailItem)?'已保存到文献库':detail?detail.preview_key?'可预览首个云端 PDF':'无可访问的云端 PDF':detailItem.pdf?'PDF 可用':'正在检查附件'}
    fields={[
     {label:'条目类型',value:itemTypeName(detail?.item_type||detailItem.item_type)},
     ...(detail?.creators||[]).map(creator=>({label:creatorName(creator.role),value:creator.name})),
     {label:'标题',value:detailItem.title},{label:'出版物',value:detailItem.publication||detail?.fields.publicationTitle},
     ...zoteroExtraFields.map(([name,label])=>({label,value:detail?.fields[name]})),{label:'日期',value:detail?.fields.date||detailItem.year},
     {label:'卷',value:detail?.fields.volume},{label:'期',value:detail?.fields.issue},{label:'页码',value:detail?.fields.pages},
     {label:'出版社',value:detail?.fields.publisher},{label:'出版地',value:detail?.fields.place},
     {label:'版本',value:detail?.fields.edition},{label:'语言',value:detail?.fields.language},{label:'DOI',value:detail?.fields.DOI||detailItem.doi},
     {label:'ISBN',value:detail?.fields.ISBN},{label:'ISSN',value:detail?.fields.ISSN},{label:'网址',value:detail?.fields.url||detailItem.url},
     {label:'附件',value:detail?detail.attachments.length+' 个':undefined},
     ...(detail?.attachments||[]).map((attachment,index)=>({label:'附件 '+(index+1),value:(attachment.filename||attachment.content_type||'未命名附件')+(attachment.key===detail?.preview_key?' · 首个可预览 PDF':attachment.available_pdf?' · 其他云端 PDF':attachment.link_mode==='linked_file'?' · 本地链接':attachment.link_mode==='linked_url'?' · 网页链接':' · 非当前可预览 PDF')})),
     {label:'标签',value:detail?.tags?.join(' · ')},{label:'摘要',value:detail?.fields.abstractNote},{label:'添加日期',value:detail?.fields.dateAdded||detailItem.date_added},{label:'修改日期',value:detail?.fields.dateModified}
    ]}
    previewLabel="预览 PDF" onPreview={()=>void openPreview(detailItem,wide)} previewDisabled={!localId(detailItem)&&!detail?.preview_key}
    primaryLabel={localId(detailItem)?'打开本地':'保存到文献库'} onPrimary={()=>localId(detailItem)?onOpenPaper(localId(detailItem)!):preview?.item.key===detailItem.key&&preview.file?void savePreview():void download([detailItem])}
    primaryDisabled={!!batch||(!localId(detailItem)&&!detail?.preview_key)} onClose={closeDetail}/>:null
 const previewBody=preview?<> <div className="zotero-preview-body">{preview.file&&url?<Suspense fallback={<div className="zotero-empty">渲染 PDF…</div>}><PdfViewer key={url} url={url} title={preview.item.title} compact={wide&&!!detailItem}/></Suspense>:preview.error?<div className="zotero-empty"><p>{preview.error}</p><button className="btn ghost" onClick={()=>void openPreview(preview.item,wide,true)}>重试</button></div>:<div className="zotero-empty">正在读取云端 PDF…</div>}</div>{preview.file&&preview.error&&<div className="zotero-error">{preview.error}</div>}</>:null
 const cloudHeader=<header className="library-head zotero-cloud-head"><div className="zotero-cloud-brand"><img src={zoteroLogo} alt="Zotero"/><div><h1>Zotero</h1><p>{status.configured?(status.verified?'已连接 · ':'待验证 · ')+(status.username||status.userId):'云文献库'}</p></div></div>
   {status.configured&&<div className="zotero-cloud-actions"><button type="button" className="zotero-icon" title="刷新" aria-label="刷新 Zotero" disabled={!!batch||!!preview?.saving} onClick={()=>{void refreshZoteroCloud();setRefresh(v=>v+1)}}><RefreshCw size={17}/></button><button type="button" className="zotero-icon" title="断开连接" aria-label="断开 Zotero" disabled={!!batch||!!preview?.saving} onClick={()=>{if(window.confirm('解除本机 Zotero 连接？已下载和云端文献将保留。'))void disconnectZoteroCloud().catch(e=>setError(err(e)))}}><LogOut size={17}/></button>
    {status.verified&&<button type="button" className="btn primary" disabled={!status.canWrite||!!batch} title={status.canWrite?'选择本机 PDF 上传':'当前账户仅可读取，需个人库写入权限'} onClick={()=>void openUpload()}><CloudUpload size={16}/>上传</button>}</div>}
  </header>
 return <div className="library workspace-glass workspace-zotero"><Sidebar active="zotero" onNav={key=>{setSettings(false);if(key!=='zotero')onNav(key)}} onSettings={()=>setSettings(true)} settingsOpen={settings}/>
 <main className="library-main zotero-cloud-main">

  {!status.verified?<>{cloudHeader}<ZoteroConnectionPanel/></>:<>
   <div className="cloud-library-with-inspector cloud-dense-layout"><div className="cloud-library-main">{cloudHeader}<div className="zotero-cloud-crumb"><button onClick={()=>goto('')}>{status.libraryType==='group'?'群组文献库':'我的文献库'}</button>{folderPath.map(c=><span key={c.key}><ChevronRight size={13}/><button onClick={()=>goto(c.key)}>{c.name}</button></span>)}</div>
   <div className="zotero-cloud-toolbar"><label className="zotero-search"><Search size={17}/><input aria-label="检索 Zotero" placeholder="搜索文献" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <div className="zotero-view-toggle" role="group" aria-label="视图"><button data-active={view==='list'} aria-label="列表" onClick={()=>{setView('list');localStorage.setItem('paperead.zotero.view','list')}}><List size={17}/></button><button data-active={view==='grid'} aria-label="网格" onClick={()=>{setView('grid');localStorage.setItem('paperead.zotero.view','grid')}}><Grid2X2 size={16}/></button></div>
    <button className="zotero-icon" data-active={selecting} onClick={()=>{setSelecting(v=>!v);setSelected(new Set())}}><CheckSquare size={17}/>{selecting?'取消':'选择'}</button>
   </div>
   {!dense&&!debounced&&children.length>0&&<div className={"zotero-folder-grid "+view}>{children.map(c=><button key={c.key} className="zotero-folder" onClick={()=>goto(c.key)}><Folder size={22}/><span><b>{c.name}</b><small>文件夹 · {c.items} 项</small></span><ChevronRight className="zotero-folder-chevron" size={17}/></button>)}</div>}
   {!!batch&&<div className="zotero-batch" role="status">{batch}</div>}
   {selecting&&<div className="zotero-selection"><span>已选 {selectedItems.length} 篇</span><button className="btn primary" disabled={!selectedItems.length||!!batch} onClick={()=>void download(selectedItems)}><CloudDownload size={16}/>下载所选</button></div>}
   {error&&<div className="zotero-error" role="alert">{error}<button onClick={()=>setError('')} aria-label="关闭错误"><X size={15}/></button></div>}
   {loading?<div className="zotero-empty">正在读取 Zotero 文献…</div>:<><div className={"zotero-result-heading"+(dense?" cloud-dense-count":"")}>{total} 篇文献</div><div className={'zotero-paper-list '+view+(dense?' cloud-dense-table':'')} data-selecting={selecting}>
    {dense&&<div className="cloud-dense-header">{selecting&&<span/>}<span className="cloud-dense-name">名称</span><span className="cloud-dense-status">状态</span><span className="cloud-dense-date">日期</span><span className="cloud-dense-kind">类型</span><span className="cloud-dense-size">作者</span><span/></div>}
    {dense&&!debounced&&children.map(c=><button key={c.key} className="zotero-folder cloud-dense-row" type="button" onClick={()=>goto(c.key)} title={c.name}>{selecting&&<span/>}<span className="cloud-dense-name"><Folder size={18}/><b>{c.name}</b></span><span className="cloud-dense-status">{c.items} 项</span><span className="cloud-dense-date"/><span className="cloud-dense-kind">文件夹</span><span className="cloud-dense-size"/><ChevronRight className="cloud-dense-action" size={15}/></button>)}
    {items.map(i=><article key={i.key} className={'zotero-paper'+(dense?' cloud-dense-row':'')} data-selected={selected.has(i.key)} data-focused={detailItem?.key===i.key} onClick={dense?event=>{if(!(event.target as HTMLElement).closest("button,input")){if(selecting){if(readable(i)&&!i.imported&&!localId(i))setSelected(v=>toggle(v,i.key))}else void showDetail(i)}}:undefined}>
      {selecting&&<input type="checkbox" aria-label={'选择 '+i.title} checked={selected.has(i.key)} disabled={!readable(i)||i.imported||!!localId(i)} onChange={()=>setSelected(v=>toggle(v,i.key))}/>}
      <button className={'zotero-paper-open'+(dense?' cloud-dense-name':'')} onClick={()=>selecting?(readable(i)&&!i.imported&&!localId(i)?setSelected(v=>toggle(v,i.key)):undefined):void showDetail(i)} title={i.title}><div className="zotero-paper-icon"><img className="zotero-mobile-file-type" src={hasCloudPdf(i)||localId(i)||i.imported?pdfFileIcon:recordFileIcon} alt=""/></div><div className="zotero-paper-info"><b>{i.title}</b><small className="zotero-paper-wide-meta">{[i.authors,i.year,i.publication].filter(Boolean).join(' · ')||'Zotero 文献'}</small><small className="zotero-paper-wide-meta">{localId(i)||i.imported?'已保存到文献库':hasCloudPdf(i)?'PDF 可下载':knownPdf[i.key]===false?'无云端 PDF':i.attachment_unknown?'打开检查附件':'无云端 PDF'}</small><small className="zotero-paper-mobile-meta"><span>{i.authors||i.year||i.publication||"Zotero 文献"}</span><span className="zotero-mobile-status">{attachmentState(i)}</span></small></div></button>
      {dense&&<><span className="cloud-dense-status" data-saved={!!(localId(i)||i.imported)} title={attachmentState(i)}>{attachmentState(i)}</span><span className="cloud-dense-date" title={i.date_added}>{i.year||i.date_added?.slice(0,10)||"—"}</span><span className="cloud-dense-kind" title={itemTypeName(i.item_type)}>{hasCloudPdf(i)||localId(i)||i.imported?"PDF":itemTypeName(i.item_type)||"条目"}</span><span className="cloud-dense-size" title={i.authors}>{i.authors||"—"}</span></>}
      {selecting&&dense&&<span className="cloud-dense-action"/>}
      {!selecting&&<button className={'zotero-icon zotero-download'+(dense?' cloud-dense-action':'')} aria-label={(localId(i)?'打开 ':hasCloudPdf(i)?'下载 ':'详情 ')+i.title} title={localId(i)?'打开本地':hasCloudPdf(i)?'下载到文献库':'查看文献详情'} disabled={!!batch} onClick={()=>localId(i)?onOpenPaper(localId(i)!):hasCloudPdf(i)&&!i.imported?void download([i]):void showDetail(i)}>{localId(i)?<Check size={17}/>:hasCloudPdf(i)&&!i.imported?<CloudDownload size={18}/>:<ChevronRight size={19}/>}</button>}
    </article>)}
   </div>{!items.length&&(!children.length||!!debounced)&&<div className="zotero-empty"><img src={zoteroLogo} alt=""/><p>{debounced?'没有匹配的文献':'当前目录暂无文献'}</p></div>}{hasMore&&<button className="btn ghost zotero-more" disabled={moreLoading} onClick={()=>void load(true)}>{moreLoading?'加载中…':'加载更多'}</button>}</>}
   </div>
   {detailItem&&(wide?<aside className="zotero-desktop-preview-rail cloud-compact-preview" aria-label={detailItem.title}>
    <CloudPreviewHeader tab={detailTab} onTab={tab=>{setDetailTab(tab);if(tab==='preview'&&detail?.preview_key&&!preview)void openPreview(detailItem,true)}} tabsClass="zotero-preview-tabs" title={detailItem.title} onClose={closeDetail} saved={!!localId(detailItem)} saving={preview?.saving} saveDisabled={!!batch||(!localId(detailItem)&&!preview?.file)} onSave={()=>localId(detailItem)?onOpenPaper(localId(detailItem)!):void savePreview()}/>
    {detailTab==='info'?inspector:preview?.item.key===detailItem.key?previewBody:<div className="zotero-empty zotero-inline-empty">{detailLoading?'正在读取文献…':detailError||'该条目没有可预览的云端 PDF'}{!detailLoading&&<button className="btn ghost" onClick={()=>setDetailTab('info')}>查看文献信息</button>}</div>}
   </aside>:inspector)}
   </div>
  </>}
 </main>
 {notice&&<div className="zotero-toast" role="status">{notice}</div>}
 {preview&&(!wide||!detailItem)&&<div className="zotero-overlay" role="dialog" aria-modal="true" aria-label="Zotero PDF 预览"><section className="zotero-preview"><header><button className="zotero-icon" aria-label="关闭预览" onClick={closePreview}><ArrowLeft size={20}/></button><div><b>{preview.item.title}</b><small>云端预览 · {preview.localId?'已下载':'未导入本机'}</small></div><button className="btn primary" disabled={preview.saving||(!preview.file&&!preview.localId)} onClick={()=>preview.localId?onOpenPaper(preview.localId):void savePreview()}>{preview.localId?<Check size={16}/>:<CloudDownload size={16}/>}<span>{preview.localId?'打开本机':preview.saving?'下载中…':'保存到文献库'}</span></button></header>
 {previewBody}</section></div>}
 {uploadOpen&&<div className="zotero-overlay" onMouseDown={()=>{if(!operation.current)setUploadOpen(false)}}><section className="zotero-upload-picker" role="dialog" aria-modal="true" aria-label="选择上传的本机文献" onMouseDown={e=>e.stopPropagation()}><header><h3>上传本机 PDF 至 {folderPath.at(-1)?.name||'我的文献库'}</h3><button className="zotero-icon" aria-label="关闭上传" disabled={!!batch} onClick={()=>setUploadOpen(false)}><X size={20}/></button></header>
  <label className="zotero-search"><Search size={16}/><input placeholder="搜索本机 PDF" value={uploadQuery} onChange={e=>setUploadQuery(e.target.value)}/></label><div className="zotero-upload-list">{localRows.map(p=><label key={p.id}><input type="checkbox" checked={uploads.has(p.id)} onChange={()=>setUploads(v=>toggle(v,p.id))} aria-label={'选择上传 '+p.title}/><img className="zotero-upload-type" src={pdfFileIcon} alt=""/><span><b>{p.title}</b><small>{sizeText(p.size)}{p.partial?' · 待继续上传':''}</small></span></label>)}{!localRows.length&&<div className="zotero-empty">没有可上传的新 PDF</div>}</div>
  <footer><span>{status.native?'仅上传选中 PDF（每份最多 25 MiB）':'仅上传明确选择的 PDF'}</span><button className="btn primary" disabled={!uploads.size||!!batch} onClick={()=>void upload()}>上传 {uploads.size} 篇</button></footer></section></div>}
 {settings&&<Suspense fallback={<div/>}><SettingsDialog open={settings} onClose={()=>setSettings(false)} initialConnection/></Suspense>}
 </div>
}
