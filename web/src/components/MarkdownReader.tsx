import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Markdown, type MarkdownResourceUrls } from './Markdown'
import { exportMarkdownPackage } from '../lib/markdownPackage'
import { readLocalMarkdown, type LocalMarkdownDocument } from '../lib/offlineStore'
import { saveLocalPdfProgress } from '../lib/localPdfState'
import './markdown-reader.css'

interface Props {paperId:string;active?:boolean;onTitle?:(id:string,title:string)=>void;onBack:()=>void}
export function MarkdownReader({paperId,active=true,onTitle,onBack}:Props) {
  const [doc,setDoc]=useState<LocalMarkdownDocument|null>(null)
  // Do not reparse and syntax-highlight the entire document on each scroll.
  const [resourceState,setResources]=useState<{id:string;urls:MarkdownResourceUrls}|null>(null)
  useEffect(()=>{
    const urls=new Map<string,{url:string;name:string;image:boolean}>()
    for(const resource of doc?.resources??[])urls.set(resource.path,{url:URL.createObjectURL(resource.blob),name:resource.path.split('/').pop()!,image:resource.image})
    setResources(doc?{id:doc.id,urls}:null)
    return()=>{for(const resource of urls.values())URL.revokeObjectURL(resource.url)}
  },[doc])
  const renderedMarkdown=useMemo(()=>doc?<Markdown text={doc.text} breaks={false} localDocument localResources={resourceState?.id===doc.id?resourceState.urls:undefined}/>:null,[doc,resourceState])
  const [error,setError]=useState('')
  const [source,setSource]=useState(false)
  const [scale,setScale]=useState(1)
  const [outline,setOutline]=useState<{label:string;level:number;node:HTMLElement}[]>([])
  const [wide,setWide]=useState(()=>matchMedia('(min-width: 960px)').matches)
  const [outlineOpen,setOutlineOpen]=useState(()=>matchMedia('(min-width: 960px)').matches)
  const [activeHeading,setActiveHeading]=useState(0)
  const headingNodes=useRef<HTMLElement[]>([])
  const outlineRef=useRef<HTMLElement>(null)
  useEffect(()=>{
    const query=matchMedia('(min-width: 960px)')
    const resize=()=>{setWide(query.matches);setOutlineOpen(query.matches)}
    query.addEventListener('change',resize)
    return()=>query.removeEventListener('change',resize)
  },[])
  const trackHeading=()=>{
    const host=scroll.current
    if(!host||!headingNodes.current.length)return
    const top=host.getBoundingClientRect().top+48
    let low=0,high=headingNodes.current.length
    while(low<high){const mid=(low+high)>>>1;if(headingNodes.current[mid].getBoundingClientRect().top<=top)low=mid+1;else high=mid}
    setActiveHeading(Math.max(0,low-1))
  }
  useEffect(()=>{
    const panel=outlineRef.current
    const row=panel?.querySelector<HTMLElement>('[data-current="true"]')
    if(!panel||!row)return
    const r=row.getBoundingClientRect(),p=panel.getBoundingClientRect()
    if(r.top<p.top||r.bottom>p.bottom)panel.scrollTop+=r.top-p.top-24
  },[activeHeading,outlineOpen])
  useEffect(()=>{
    if(wide||!outlineOpen)return
    const keydown=(event:KeyboardEvent)=>{if(event.key==='Escape')setOutlineOpen(false)}
    window.addEventListener('keydown',keydown)
    return()=>window.removeEventListener('keydown',keydown)
  },[wide,outlineOpen])
  const [pct,setPct]=useState(0)
  const scroll=useRef<HTMLDivElement>(null)
  const article=useRef<HTMLDivElement>(null)
  const progressKey='paperead.localMarkdown.progress.'+paperId
  const geometry=useRef<{height:number;viewport:number}|null>(null)
  const progress=useRef(0), loaded=useRef(false), restored=useRef(false), timer=useRef<number|undefined>(undefined)
  useEffect(()=>{
    let alive=true
    void readLocalMarkdown(paperId).then(value=>{
      if(!alive)return
      if(!value){setError('找不到本机 Markdown 文件。它可能已被删除，或保存在另一设备。');return}
      let saved=value.progress
      try{const latest=sessionStorage.getItem(progressKey);if(latest!==null&&Number.isFinite(Number(latest)))saved=Math.max(0,Math.min(100,Number(latest)))}catch{}
      loaded.current=true;progress.current=saved;setPct(saved);setDoc(value);onTitle?.(paperId,value.title)
    }).catch(()=>alive&&setError('Markdown 文件读取失败，请重新导入。'))
    return()=>{alive=false;window.clearTimeout(timer.current);if(loaded.current)void saveLocalPdfProgress(paperId,{pct:progress.current,block_id:'',page:0}).catch(()=>undefined)}
  },[paperId,onTitle,progressKey])
  useLayoutEffect(()=>{
    if(!doc||!scroll.current||!active)return
    const el=scroll.current
    restored.current=false
    let release=0
    const targetPct=progress.current
    const rememberGeometry=()=>{geometry.current={height:el.scrollHeight,viewport:el.clientHeight}}
    const restorePosition=(percent:number)=>{rememberGeometry();el.scrollTop=Math.max(0,el.scrollHeight-el.clientHeight)*percent/100}
    const frame=requestAnimationFrame(()=>{
      if(!source){headingNodes.current=Array.from(article.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')??[]);setOutline(headingNodes.current.map(node=>({label:node.textContent||'',level:Number(node.tagName.slice(1)),node})))}
      restorePosition(targetPct)
      // Changing between rendered and source document adjusts the content height.
      // Suppress browser-generated scroll/anchor events until layout stabilizes.
      release=window.setTimeout(()=>{restorePosition(targetPct);requestAnimationFrame(()=>{restored.current=true;if(!source)trackHeading()})},80)
    })
    // A device rotation or desktop viewport resize clamps scrollTop before a
    // rendering update. Treat it as a layout event, never as reading progress.
    const observer=new ResizeObserver(()=>{
      if(!restored.current)return
      const old=geometry.current
      if(!old||old.height!==el.scrollHeight||old.viewport!==el.clientHeight)restorePosition(progress.current)
    })
    observer.observe(el)
    if(article.current)observer.observe(article.current)
    return()=>{cancelAnimationFrame(frame);window.clearTimeout(release);observer.disconnect();restored.current=false}
  },[doc,source,scale,active])
  const updateProgress=()=>{
    if(!restored.current||!scroll.current||!active)return
    const el=scroll.current, max=el.scrollHeight-el.clientHeight
    const old=geometry.current
    if(!old || old.height!==el.scrollHeight || old.viewport!==el.clientHeight){
      geometry.current={height:el.scrollHeight,viewport:el.clientHeight}
      el.scrollTop=Math.max(0,max)*progress.current/100
      return
    }
    if(max<=0)return
    const value=Math.min(100,Math.max(0,el.scrollTop/max*100))
    progress.current=value;setPct(value)
    if(!source)trackHeading()
    try{sessionStorage.setItem(progressKey,String(value))}catch{}
    window.clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>void saveLocalPdfProgress(paperId,{pct:value,block_id:'',page:0}).catch(()=>undefined),180)
  }
  const download=()=>{
    if(!doc)return
    const url=URL.createObjectURL(doc.original),a=document.createElement('a')
    a.href=url;a.download=doc.filename;a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1500)
  }
  const downloadPackage=async()=>{
    if(!doc?.resources.length)return
    try{
      const packageBlob=await exportMarkdownPackage(doc.filename,doc.original,doc.resources)
      const url=URL.createObjectURL(packageBlob),a=document.createElement('a')
      a.href=url;a.download=doc.filename.replace(/\.(?:md|markdown)$/i,'')+'.zip';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1500)
    }catch{window.alert('Markdown ZIP 导出失败，请重试。')}
  }
  const jumpHeading=(entry:typeof outline[number],index:number)=>{
    if(!wide)setOutlineOpen(false)
    requestAnimationFrame(()=>{
      const el=scroll.current
      if(el){el.scrollTop+=entry.node.getBoundingClientRect().top-el.getBoundingClientRect().top-16;setActiveHeading(index)}
    })
  }
  return <div className="markdown-reader" data-local-markdown>
    <header className="markdown-reader-header">
      <button className="markdown-back" type="button" onClick={onBack} aria-label="返回文献库" title="返回文献库"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m14 6-6 6 6 6"/></svg></button>
      <div className="markdown-reader-heading">
        <span className="markdown-file-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M6 3h8l4 4v14H6zM14 3v5h4"/><path d="M9 12h6M9 16h6"/></svg></span>
        <div><strong title={doc?.filename}>{doc?.title??'Markdown 阅读'}</strong><small>Markdown <i/> 已读 {Math.round(pct)}%</small></div>
      </div>
      <div className="markdown-reader-tools">
        <button type="button" aria-pressed={outlineOpen&&!source} aria-expanded={outlineOpen&&!source} onClick={()=>setOutlineOpen(v=>!v)} disabled={source||!outline.length} title="显示/隐藏目录"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M9 5v14"/></svg><span>目录</span></button>
        <span className="markdown-tool-divider"/>
        <button type="button" aria-pressed={source} onClick={()=>{restored.current=false;setSource(v=>!v)}}><span>{source?'阅读':'源码'}</span></button>
        <span className="markdown-tool-divider"/>
        <button type="button" onClick={()=>{restored.current=false;setScale(v=>Math.max(.8,Number((v-.1).toFixed(1))))}} aria-label="缩小文字" disabled={scale<=.8}>A−</button>
        <button type="button" onClick={()=>{restored.current=false;setScale(v=>Math.min(1.6,Number((v+.1).toFixed(1))))}} aria-label="放大文字" disabled={scale>=1.6}>A+</button>
        <span className="markdown-tool-divider"/>
        <button type="button" disabled={!doc} onClick={download} title="下载原始 Markdown"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 4v11m-4-4 4 4 4-4M5 17v3h14v-3"/></svg><span>下载</span></button>
        {!!doc?.resources.length&&<button type="button" onClick={()=>void downloadPackage()} title="下载 Markdown 资料包（附件仅保存在本机）" data-markdown-resource-download>ZIP</button>}
      </div>
    </header>
    <div className="markdown-reader-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}><i style={{width:`${pct}%`}}/></div>
    <div className="markdown-reader-body">
      {outlineOpen&&!source&&<>
        {!wide&&<button type="button" className="markdown-outline-dismiss" aria-label="关闭目录" onClick={()=>setOutlineOpen(false)}/>}
        <aside ref={outlineRef} className="markdown-reader-outline" aria-label="文档目录">
          <div className="markdown-outline-top"><strong>文档目录</strong><button type="button" aria-label="收起目录" title="收起目录" onClick={()=>setOutlineOpen(false)}>×</button></div>
          <div className="markdown-outline-file"><span>MD</span><strong title={doc?.filename}>{doc?.filename??'文档'}</strong></div>
          {outline.length ? <nav aria-label="章节">{outline.map((entry,i)=><button type="button" key={i} data-current={activeHeading===i?'true':undefined} aria-current={activeHeading===i?'location':undefined} style={{paddingInlineStart:Math.min(4,Math.max(0,entry.level-1))*12+12}} title={entry.label} onClick={()=>jumpHeading(entry,i)}>{entry.label}</button>)}</nav> : <p className="markdown-outline-empty">此文档没有标题。</p>}
        </aside>
      </>}
      <div className="markdown-reader-scroll" ref={scroll} onScroll={updateProgress}>
        {error ? <div className="markdown-reader-empty">{error}</div> : !doc ? <div className="markdown-reader-empty">正在读取 Markdown…</div> :
        <div ref={article} className="markdown-reader-document" style={{fontSize:`${scale}rem`}}>
          {source?<pre className="markdown-reader-source">{doc.text}</pre>:renderedMarkdown}
        </div>}
      </div>
    </div>
  </div>
}
