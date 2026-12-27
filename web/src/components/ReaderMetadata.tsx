import { memo } from 'react'
import type { Paper, ViewMode } from '../types'
import { readerMetadata } from '../lib/readerMetadata'
import './reader-metadata.css'

/** Mobile reading header: document facts occupy a single expandable row. */
export const ReaderMetadata = memo(function ReaderMetadata({paper,mode}:{paper:Paper;mode:ViewMode}) {
  const data = readerMetadata(paper)
  const primary = mode === 'zh' && data.titleZh ? data.titleZh : data.title
  return <header className="hero reader-mobile-hero">
    <h1>{primary || '未命名文献'}</h1>
    {mode === 'bilingual' && data.titleZh && <p className="hero-title-zh">{data.titleZh}</p>}
    {data.fields.length > 0 && <details className="reader-bibliography" key={paper.paper_id}>
      <summary aria-label="作者与文献信息">
        <span className="bibliography-label">作者与文献信息</span>
        {data.preview && <span className="bibliography-preview">{data.preview}</span>}
        <span className="bibliography-chevron" aria-hidden="true" />
      </summary>
      <dl className="bibliography-fields">
        {data.fields.map(item=><div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>)}
      </dl>
    </details>}
  </header>
})
