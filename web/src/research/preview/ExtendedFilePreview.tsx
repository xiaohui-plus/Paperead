import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { IconChevron, IconDownload, IconFolder, IconHand } from '../../components/icons'
import { formatSize } from '../../lib/researchApi'
import { CodeFilePreview } from './CodeFilePreview'
import { fetchPreviewText } from './previewText'
import './extended-file-preview.css'
import { useContinuousPages, usePreviewPan } from './continuousPreview'

function endpoint(url:string,preview:string,page?:number){
  const u=new URL(url,window.location.href)
  u.searchParams.set('preview',preview)
  if(page!==undefined)u.searchParams.set('page',String(page))
  return u.toString()
}
function useJson<T>(url:string,mode:string) {
  const [data,setData]=useState<T|null>(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    setError('');setData(null)
    fetch(endpoint(url,mode),{signal:controller.signal}).then(async response=>{
      const result=await response.json()
      if(!response.ok)throw new Error(typeof result.detail==='string'?result.detail:'无法读取文件。')
      if(!controller.signal.aborted)setData(result as T)
    }).catch(err=>{if(!controller.signal.aborted)setError(String(err.message||err))})
    return ()=>controller.abort()
  },[url,mode])
  return {data,error}
}
export function PreviewFailure({url,name,error}:{url:string;name:string;error:string}) {
  return <div className="extended-preview-failure" role="status">
    <strong>暂时无法显示文件</strong><p>{error}</p>
    <a href={url} download={name}><IconDownload/>下载原文件</a>
  </div>
}
const FRAME_HEAD='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;;img-src data:;style-src &apos;unsafe-inline&apos;;base-uri &apos;none&apos;;form-action &apos;none&apos;"><style>body{font:15px/1.75 system-ui,-apple-system,"Microsoft YaHei",sans-serif;color:#263246;background:#fff;margin:0;padding:24px;overflow-wrap:anywhere}h1,h2,h3{line-height:1.4;color:#23344b;margin:.9em 0 .4em}p{margin:.5em 0}img{max-width:100%;height:auto;display:block}table{width:100%;border-collapse:collapse;font-size:13px}td,th{border:1px solid #dbe3ed;padding:7px;vertical-align:top}th{background:#f1f5fb}pre{padding:12px;background:#f4f6f9;white-space:pre-wrap}blockquote{border-left:3px solid #a5b4cc;padding-left:12px;color:#5c6b7d}hr{border:0;border-top:1px solid #e4eafa;margin:24px 0}</style></head><body>'
export function RichFilePreview({url,name}:{url:string;name:string}) {
  const {data,error}=useJson<{html:string;note:string}>(url,'rich')
  const [source,setSource]=useState(false)
  const [text,setText]=useState('')
  const [sourceError,setSourceError]=useState('')
  const [sourceLoaded,setSourceLoaded]=useState(false)
  const htmlFile=/\.(html?|xhtml)$/i.test(name)
  useEffect(()=>{
    if(!source)return
    const controller=new AbortController()
    setText('');setSourceLoaded(false);setSourceError('')
    fetchPreviewText(url,controller.signal).then(value=>{if(!controller.signal.aborted){setText(value);setSourceLoaded(true)}})
      .catch(err=>{if(!controller.signal.aborted)setSourceError(String(err.message||err))})
    return ()=>controller.abort()
  },[url,source])
  if(error&&!source)return <PreviewFailure url={url} name={name} error={error}/>
  return <div className="extended-rich-preview">
    <div className="extended-preview-bar"><span>{source?'源代码':data?.note||'正在读取文档…'}</span>
      {htmlFile&&<button onClick={()=>setSource(v=>!v)}>{source?'网页预览':'查看源码'}</button>}
    </div>
    {source ? sourceError?<PreviewFailure url={url} name={name} error={sourceError}/>:sourceLoaded?<CodeFilePreview text={text} name={name}/>:<p className="project-preview-note">正在读取源代码…</p>
      :data?<iframe title={name+' 静态文档预览'} sandbox="" referrerPolicy="no-referrer" srcDoc={FRAME_HEAD+data.html+'</body></html>'}/>:<p className="project-preview-note">正在生成文档预览…</p>}
  </div>
}
export function PagedFilePreview({url,name,kind}:{url:string;name:string;kind:'book'|'raster'}) {
  const {data,error}=useJson<{pages:number;width?:number;height?:number}>(url,kind+'-info')
  const [zoom,setZoom]=useState(100)
  const [hand,setHand]=useState(false)
  const [ratios,setRatios]=useState<Record<number,number>>({})
  const [errors,setErrors]=useState<Set<number>>(new Set())
  const scrollRef=useRef<HTMLDivElement>(null)
  const {current,hot,jumpTo}=useContinuousPages(data?.pages||0,scrollRef)
  const pan=usePreviewPan(hand)
  if(error)return <PreviewFailure url={url} name={name} error={error}/>
  if(!data)return <p className="project-preview-note">正在读取文件…</p>
  if(!data.pages)return <PreviewFailure url={url} name={name} error="文件没有可显示页面。"/>
  const max=data.pages
  const defaultRatio=data.width&&data.height?data.height/data.width:4/3
  return <div className="extended-paged-preview">
    <div className="extended-preview-bar extended-pager">
      <button className="prev" aria-label="上一页" disabled={!current} onClick={()=>jumpTo(current-1)}><IconChevron/></button>
      <input type="number" aria-label="页码" min={1} max={max} value={current+1} onChange={e=>{const n=Number(e.target.value);if(n>=1&&n<=max)jumpTo(n-1)}}/><span>/ {max}</span>
      <button aria-label="下一页" disabled={current>=max-1} onClick={()=>jumpTo(current+1)}><IconChevron/></button>
      <span className="extended-pager-spacer"/>
      <button aria-label="缩小" disabled={zoom<=50} onClick={()=>setZoom(v=>v-25)}>−</button><button title="恢复 100%" onClick={()=>setZoom(100)}>{zoom}%</button><button aria-label="放大" disabled={zoom>=200} onClick={()=>setZoom(v=>v+25)}>+</button>
      <button type="button" className="preview-hand-toggle" aria-pressed={hand} aria-label="手形拖动预览" title="按住鼠标拖动" onClick={()=>setHand(v=>!v)}><IconHand/></button>
    </div>
    <div className="extended-page-scroll continuous-preview-scroll" ref={scrollRef} aria-label="连续页面预览" tabIndex={0} {...pan}>
      <div className="extended-page-stack" style={{width:zoom+'%',minWidth:zoom<100?undefined:'100%'}}>
        {Array.from({length:max},(_,index)=><div key={index} data-preview-page={index} className="continuous-preview-page extended-page-card" style={{aspectRatio:'1 / '+(ratios[index]||defaultRatio)}}>
          {errors.has(index)?<PreviewFailure url={url} name={name} error={'第 '+(index+1)+' 页无法解码，请尝试其他页或下载。'}/>
            :hot.has(index)?<img alt={name+' 第 '+(index+1)+' 页'} src={endpoint(url,kind+'-page',index)}
              onLoad={event=>{const el=event.currentTarget;const ratio=el.naturalHeight/Math.max(el.naturalWidth,1);setRatios(prev=>Math.abs((prev[index]||0)-ratio)<.001?prev:{...prev,[index]:ratio})}}
              onError={()=>setErrors(prev=>new Set([...prev,index]))}/>
            :<span className="continuous-preview-placeholder">第 {index+1} 页</span>}
        </div>)}
      </div>
    </div>
  </div>
}
interface ArchiveEntry {name:string;size:number|null;compressed?:number;directory:boolean;encrypted?:boolean;link?:boolean}
export function ArchiveFilePreview({url,name}:{url:string;name:string}) {
  const {data,error}=useJson<{entries:ArchiveEntry[];truncated:boolean}>(url,'archive')
  const [search,setSearch]=useState('')
  const [page,setPage]=useState(0)
  const filtered=useMemo(()=>data?.entries.filter(e=>e.name.toLowerCase().includes(search.toLowerCase()))??[],[data,search])
  const limit=100
  const pages=Math.max(1,Math.ceil(filtered.length/limit))
  const current=Math.min(page,pages-1)
  if(error)return <PreviewFailure url={url} name={name} error={error}/>
  if(!data)return <p className="project-preview-note">正在读取压缩包目录（不会解压文件）…</p>
  return <div className="extended-archive-preview">
    <div className="extended-preview-bar"><span>{data.entries.length} 项{data.truncated?' · 已达到安全读取上限':''} · 只浏览目录，不解压</span><input aria-label="筛选压缩包目录" placeholder="筛选文件…" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/></div>
    <div className="extended-archive-scroll"><table><thead><tr><th>名称</th><th>大小</th><th>类型</th></tr></thead><tbody>
      {filtered.slice(current*limit,(current+1)*limit).map((entry,i)=><tr key={i}><td title={entry.name}>{entry.directory&&<IconFolder/>}<span>{entry.name}</span></td><td>{entry.directory||entry.size===null?'—':formatSize(entry.size)}</td><td>{entry.encrypted?'加密':entry.link?'链接':entry.directory?'文件夹':'文件'}</td></tr>)}
      {!filtered.length&&<tr><td colSpan={3}>没有匹配的条目</td></tr>}
    </tbody></table></div>
    <div className="extended-preview-bar extended-pager"><button disabled={!current} onClick={()=>setPage(p=>Math.max(0,p-1))}>上一页</button><span>{current+1} / {pages}</span><button disabled={current>=pages-1} onClick={()=>setPage(p=>p+1)}>下一页</button></div>
  </div>
}
type Cell={cell_type?:string;source?:string|string[];execution_count?:number|null;outputs?:{text?:string|string[];output_type?:string;ename?:string;evalue?:string;traceback?:string[];data?:Record<string,unknown>}[]}
const textOf=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.filter(v=>typeof v==='string').join(''):''
export function NotebookFilePreview({url,name}:{url:string;name:string}) {
  const [cells,setCells]=useState<Cell[]|null>(null)
  const [error,setError]=useState('')
  const [shown,setShown]=useState(40)
  useEffect(()=>{
    const c=new AbortController();setCells(null);setError('');setShown(40)
    fetchPreviewText(url,c.signal).then(text=>{
      const book=JSON.parse(text)
      if(!Array.isArray(book.cells))throw new Error('不是有效的 Jupyter Notebook 文件。')
      if(!c.signal.aborted)setCells(book.cells)
    }).catch(err=>{if(!c.signal.aborted)setError(String(err.message||err))})
    return ()=>c.abort()
  },[url])
  if(error)return <PreviewFailure url={url} name={name} error={error}/>
  if(!cells)return <p className="project-preview-note">正在读取 Notebook…</p>
  return <div className="extended-notebook-preview">
    <div className="extended-preview-bar"><span>{cells.length} 个单元格 · 静态只读，绝不运行代码</span></div>
    <div className="extended-notebook-scroll">
      {cells.slice(0,shown).map((cell,index)=>{
        if(!cell||typeof cell!=='object')return null
        const src=textOf(cell.source)
        return <section className="notebook-cell" key={index}>
          <div className="notebook-cell-label">{cell.cell_type==='markdown'?'Markdown':cell.cell_type==='code'?'In ['+(cell.execution_count??' ')+']':'文本'} · {index+1}</div>
          {cell.cell_type==='markdown'?<ReactMarkdown remarkPlugins={[remarkGfm]} components={{img:({alt})=><span>[图片：{alt||'已隔离'}]</span>,a:({children})=><span>{children}</span>}}>{src}</ReactMarkdown>:<pre>{src}</pre>}
          {(Array.isArray(cell.outputs)?cell.outputs:[]).slice(0,100).map((output,i)=>{
            if(!output||typeof output!=='object')return null
            const msg=textOf(output.text)||textOf(output.data?.['text/plain'])||(output.ename?[output.ename,output.evalue,textOf(output.traceback)].filter(Boolean).join('\n'):'')
            const type=['image/png','image/jpeg'].find(t=>typeof output.data?.[t]==='string')
            const b64=type?output.data?.[type]:undefined
            const safe=typeof b64==='string'&&b64.length<3*1024*1024&&/^[\w+/=\r\n]+$/.test(b64)
            return <div className="notebook-output" key={i}>{msg&&<pre>{msg.slice(0,150000)}</pre>}{safe&&<img alt="Notebook 已保存的输出图片" src={'data:'+type+';base64,'+b64}/>}</div>
          })}
        </section>
      })}
      {shown<cells.length&&<button className="extended-load-more" onClick={()=>setShown(v=>v+40)}>继续显示 {Math.min(40,cells.length-shown)} 个单元格</button>}
    </div>
  </div>
}
export function NativeMediaPreview({url,name,kind}:{url:string;name:string;kind:'image'|'audio'|'video'}) {
  const [error,setError]=useState(false)
  if(error)return <PreviewFailure url={url} name={name} error="当前浏览器无法解码此文件（格式、编码或文件可能不兼容）。"/>
  return kind==='image'?<div className="project-preview-image-wrap"><img src={url} alt={name} className="project-preview-image" onError={()=>setError(true)}/></div>
    :<div className="project-preview-media-wrap">{kind==='audio'?<audio controls preload="metadata" src={url} className="project-preview-media" onError={()=>setError(true)}/>:<video controls preload="metadata" src={url} className="project-preview-media" onError={()=>setError(true)}/>}</div>
}
