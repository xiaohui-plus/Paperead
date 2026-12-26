import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Markdown } from './Markdown'
import { readLocalMarkdown, type LocalMarkdownDocument } from '../lib/offlineStore'
import { saveLocalPdfProgress } from '../lib/localPdfState'
import './markdown-reader.css'

interface Props {paperId:string;active?:boolean;onTitle?:(id:string,title:string)=>void;onBack:()=>void}
export function MarkdownReader({paperId,active=true,onTitle,onBack}:Props) {
  const [doc,setDoc]=useState<LocalMarkdownDocument|null>(null)
  const [error,setError]=useState('')
  const [source,setSource]=useState(false)
  const [scale,setScale]=useState(1)
  const [outline,setOutline]=useState<{label:string;level:number;node:HTMLElement}[]>([])
  const [outlineOpen,setOutlineOpen]=useState(false)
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
      if(!source){setOutline(Array.from(article.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')??[]).map(node=>({label:node.textContent||'',level:Number(node.tagName.slice(1)),node})))}
      restorePosition(targetPct)
      // Changing between rendered and source document adjusts the content height.
      // Suppress browser-generated scroll/anchor events until layout stabilizes.
      release=window.setTimeout(()=>{restorePosition(targetPct);requestAnimationFrame(()=>{restored.current=true})},80)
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
    try{sessionStorage.setItem(progressKey,String(value))}catch{}
    window.clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>void saveLocalPdfProgress(paperId,{pct:value,block_id:'',page:0}).catch(()=>undefined),180)
  }
  const download=()=>{
    if(!doc)return
    const url=URL.createObjectURL(doc.original),a=document.createElement('a')
    a.href=url;a.download=doc.filename;a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1500)
  }
  return <div className="markdown-reader" data-local-markdown>
    <header className="markdown-reader-header">
      <button type="button" onClick={onBack} aria-label="返回文献库" title="返回文献库">‹</button>
      <div className="markdown-reader-heading"><strong>{doc?.title??'Markdown 阅读'}</strong><small>Markdown · 当前设备 · {Math.round(pct)}%</small></div>
      <button type="button" aria-pressed={outlineOpen} onClick={()=>setOutlineOpen(v=>!v)} disabled={source||!outline.length}>目录</button>
      <button type="button" aria-pressed={source} onClick={()=>{restored.current=false;setSource(v=>!v)}}>{source?'阅读':'源码'}</button>
      <button type="button" onClick={()=>{restored.current=false;setScale(v=>Math.max(.8,v-.1))}} aria-label="缩小文字" disabled={scale<=.8}>A−</button>
      <button type="button" onClick={()=>{restored.current=false;setScale(v=>Math.min(1.6,v+.1))}} aria-label="放大文字" disabled={scale>=1.6}>A+</button>
      <button type="button" disabled={!doc} onClick={download} title="下载原始 Markdown">下载</button>
    </header>
    <div className="markdown-reader-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}><i style={{width:`${pct}%`}}/></div>
    <div className="markdown-reader-body">
      {outlineOpen&&!source&&<aside className="markdown-reader-outline"><strong>文档目录</strong>{outline.map((entry,i)=><button key={i} style={{paddingInlineStart:Math.max(0,entry.level-1)*9+6}} onClick={()=>{setOutlineOpen(false);requestAnimationFrame(()=>{const el=scroll.current;if(el){el.scrollTop+=entry.node.getBoundingClientRect().top-el.getBoundingClientRect().top-12}})}}>{entry.label}</button>)}</aside>}
      <div className="markdown-reader-scroll" ref={scroll} onScroll={updateProgress}>
        {error ? <div className="markdown-reader-empty">{error}</div> : !doc ? <div className="markdown-reader-empty">正在读取 Markdown…</div> :
        <div ref={article} className="markdown-reader-document" style={{fontSize:`${scale}rem`}}>
          {source?<pre className="markdown-reader-source">{doc.text}</pre>:<Markdown text={doc.text} breaks={false} localDocument/>}
        </div>}
      </div>
    </div>
  </div>
}
