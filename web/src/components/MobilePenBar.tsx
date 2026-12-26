import { useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { PDF_TOOLS, PdfToolIcon, type PdfTool, type PdfAnnotTool } from './Annotations'
import { PdfPen } from './PdfPen'
import { PenSettings, EraserSettings } from './PdfAnnotToolbar'
import { penPrefs, penPrefsRevision, subscribePenPrefs } from '../lib/annotationPrefs'
import { ANNOTATION_COLOR_HEX } from '../lib/library'
const tools: PdfAnnotTool[] = ['pen', 'marker', 'highlight', 'underline', 'wavy', 'eraser', 'rect', 'laser']
const textTools: PdfAnnotTool[] = ['highlight', 'underline', 'wavy', 'eraser']
const shortLabel:Record<PdfAnnotTool,string>={pen:'手写',marker:'荧光',highlight:'高亮',underline:'下划线',wavy:'波浪线',eraser:'橡皮',rect:'矩形',laser:'激光'}
const label = (key: PdfTool) => PDF_TOOLS.find(item => item.key === key)?.label.split('：')[0] ?? key

export function MobilePenBar({tool, onPick, textOnly}: {tool: PdfTool | null; onPick: (tool: PdfTool) => void; textOnly: boolean}) {
  const [editing,setEditing] = useState<PdfAnnotTool | null>(null)
  useSyncExternalStore(subscribePenPrefs, penPrefsRevision)
  return <>
    <div className="mobile-pen-bar" role="toolbar" aria-label="阅读标注笔盒">
      <button type="button" className="mobile-hand" aria-label="浏览" aria-pressed={tool === 'hand' || !tool} onClick={() => {setEditing(null); if (tool !== null) onPick(tool)}}><PdfToolIcon tool="hand"/><span>浏览</span></button>
      <div className="mobile-pen-strip">
        {(textOnly ? textTools : tools).map(key => <button key={key} type="button" className="mobile-pen" aria-label={label(key)} aria-pressed={tool === key} aria-expanded={editing === key}
          onClick={() => { if (tool === key) setEditing(key); else {setEditing(null); onPick(key)} }}
          onContextMenu={e => {e.preventDefault(); if(tool !== key) onPick(key); setEditing(key)}}>
          <span className="mobile-pen-nib"><PdfPen tool={key} ink={key === 'eraser' ? '#fa8087' : ANNOTATION_COLOR_HEX[penPrefs(key).color]}/></span><small>{shortLabel[key]}</small>
        </button>)}
      </div>
    </div>
    {editing && <div className="mobile-pen-overlay">
      <button className="mobile-pen-scrim" aria-label="关闭画笔设置" onClick={() => setEditing(null)} />
      <section className="mobile-pen-settings" role="dialog" aria-label={label(editing)+'设置'}>
        <button className="mobile-pen-close" aria-label="关闭画笔设置" onClick={() => setEditing(null)}><X /></button>
        {editing === 'eraser' ? textOnly ? <p>点击已有标注擦除，可撤销恢复。</p> : <EraserSettings /> : <PenSettings tool={editing} />}
      </section>
    </div>}
  </>
}
