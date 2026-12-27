import { useMemo, useState } from 'react'
import { OriginalMedia } from './OriginalMedia'

// Rebuild only the verified geometric table structure as React nodes. Never
// inject source HTML, attributes, scripts, images, links or CSS into the reader.
export function readVerifiedTable(html: string) {
  if (!html || typeof document === 'undefined' || html.length > 250000 || !html.trimStart().startsWith('<table data-paperead-verified="1">')) return null
  const template=document.createElement('template')
  template.innerHTML=html // inert fragment; never attached to the document
  const table=template.content.querySelector('table[data-paperead-verified="1"]')
  if (!table || table.querySelector('table,script,iframe,style,img,object,embed')) return null
  const rows = Array.from((table as HTMLTableElement).rows)
  if (!rows.length || rows.length > 250) return null
  let cellCount=0
  type Segment={kind:'text'|'sup'|'sub'|'br';text:string}
  function segments(node:Node):Segment[]{
    if(node.nodeType===3)return [{kind:'text',text:node.textContent??''}]
    if(node.nodeType!==1)return []
    const tag=(node as Element).tagName
    if(tag==='SUP'||tag==='SUB')return [{kind:tag==='SUP'?'sup':'sub',text:node.textContent??''}]
    if(tag==='BR')return [{kind:'br',text:''}]
    return Array.from(node.childNodes).flatMap(segments)
  }
  const result=rows.map(row=>({head:row.parentElement?.tagName==='THEAD',cells:Array.from(row.cells).map(cell=>{
    cellCount++
    return {header:cell.tagName==='TH',segments:segments(cell),rowSpan:Math.min(100,Math.max(1,cell.rowSpan||1)),colSpan:Math.min(50,Math.max(1,cell.colSpan||1))}
  })}))
  return cellCount>0 && cellCount<=5000 ? result : null
}

export function ReflowTable({html,path,caption}:{html:string;path:string|null;caption:string}) {
  const rows=useMemo(()=>readVerifiedTable(html),[html])
  const [original,setOriginal]=useState(false)
  if(!rows)return <OriginalMedia path={path} alt={caption||'原文表格'}/>
  const renderRows=(items:NonNullable<ReturnType<typeof readVerifiedTable>>)=>items.map((row,i)=><tr key={i}>{row.cells.map((cell,j)=>{
    const Tag=cell.header?'th':'td'
    return <Tag key={j} colSpan={cell.colSpan} rowSpan={cell.rowSpan}>{cell.segments.map((part,k)=>part.kind==='sup'?<sup key={k}>{part.text}</sup>:part.kind==='sub'?<sub key={k}>{part.text}</sub>:part.kind==='br'?<br key={k}/>:part.text)}</Tag>
  })}</tr>)
  return <div className="reflow-verified-table">
    {original&&path?<OriginalMedia path={path} alt={caption||'原文表格'}/>:
      <div className="reflow-table-scroll" tabIndex={0} role="region" aria-label={caption||'表格'}>
        <table>{rows.some(row=>row.head)&&<thead>{renderRows(rows.filter(row=>row.head))}</thead>}<tbody>{renderRows(rows.filter(row=>!row.head))}</tbody></table>
      </div>}
    {path&&<button className="reflow-table-source" type="button" onClick={()=>setOriginal(v=>!v)}>{original?'结构化表格':'查看原表'}</button>}
  </div>
}
