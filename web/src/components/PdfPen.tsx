import { memo, useId } from 'react'
import type { PdfAnnotTool } from './Annotations'
import type { TabletInkBrush } from '../lib/annotationPrefs'

/** 笔身向下延伸，笔槽只裁掉末端。提笔时笔尖和色环保持原来的比例。 */
export const PdfPen = memo(function PdfPen({ tool, ink }: { tool: PdfAnnotTool | TabletInkBrush; ink: string }) {
  const id = useId()
  const paint = (name: string) => `url(#${id}-${name})`
  const body = paint('body')
  const metal = paint('metal')
  const tint = paint('tint')
  const edge = 'rgba(47, 66, 91, 0.18)'
  return (
    <svg className="pdf-pen" viewBox="0 0 28 60" width="28" height="60" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-body`}>
          <stop stopColor="#bdc6d0" />
          <stop offset=".16" stopColor="#eef2f7" />
          <stop offset=".38" stopColor="#fff" />
          <stop offset=".62" stopColor="#fafbfd" />
          <stop offset=".88" stopColor="#dfe4eb" />
          <stop offset="1" stopColor="#b3bbc6" />
        </linearGradient>
        <linearGradient id={`${id}-metal`}>
          <stop stopColor="#4b5361" />
          <stop offset=".23" stopColor="#aeb8c5" />
          <stop offset=".4" stopColor="#f8fbff" />
          <stop offset=".63" stopColor="#909bac" />
          <stop offset=".87" stopColor="#475363" />
          <stop offset="1" stopColor="#b2bbc7" />
        </linearGradient>
        <linearGradient id={`${id}-tint`}>
          <stop stopColor="#15253c" stopOpacity=".24" />
          <stop offset=".3" stopColor="white" stopOpacity=".34" />
          <stop offset=".62" stopColor="white" stopOpacity="0" />
          <stop offset="1" stopColor="#412313" stopOpacity=".21" />
        </linearGradient>
      </defs>
      {(tool === 'underline' || tool === 'wavy') && (
        <>
          <path d="M11.3 12 13 2a1 1 0 0 1 2 0l1.7 10Z" fill={ink} />
          <path d="M11 11h6l4.4 15q.6 2 .6 4v30H6V30q0-2 .6-4Z" fill={body} stroke={edge} />
          <path d="M11 11h6l.6 2h-7.2Z" fill={metal} />
          {tool === 'underline' ? (
            <>
              <path d="M11 24v4a3 3 0 0 0 6 0v-4" stroke="#626f80" strokeWidth="1.4" strokeLinecap="round" />
              <path d="M6 33h16v2.5H6z" fill={ink} />
              <path d="M6 33h16v2.5H6z" fill={tint} />
            </>
          ) : (
            <path d="M6 32q2-5 4 0t4 0 4 0 4 0" stroke={ink} strokeWidth="1.7" />
          )}
        </>
      )}
      {tool === 'highlight' && (
        <>
          <rect x="8" y="2" width="12" height="11" rx="1.4" fill={ink} />
          <path d="M8 3h12v9H8z" fill={tint} />
          <path d="M7 11h14l2 8v41H5V19Z" fill={body} stroke={edge} />
          <path d="M5 19h18" stroke={edge} />
          <rect x="7.5" y="26" width="13" height="8" rx="1.5" fill={ink} opacity=".72" />
          <path d="M11 33l3-8 3 8m-5-2.5h4" stroke="#303f51" strokeWidth="1.4" strokeLinejoin="round" />
        </>
      )}
      {tool === 'rect' && (
        <>
          <rect x="4" y="5" width="20" height="55" rx="2" fill={body} stroke={edge} />
          <path d="M4 10h6m-6 4h3m-3 4h3m-3 4h6m-6 4h3m-3 4h3m-3 4h6m-6 4h3m-3 4h3m-3 4h6"
            stroke="#7e899a" strokeWidth=".9" />
          <rect x="11" y="22" width="10" height="8" rx=".7" stroke={ink} strokeWidth="1.5" />
        </>
      )}
      {tool === 'marker' && (
        <>
          <path d="M8 7 19 1l1 1v11H8Z" fill={ink} />
          <path d="M8 7 19 1l1 1v11H8Z" fill={tint} />
          <path d="M7 11h14v5c0 4 3 5 3 10v34H4V26c0-5 3-6 3-10Z" fill={body} stroke={edge} />
          <path d="M4 28h20v6H4z" fill={ink} />
          <path d="M4 28h20v6H4z" fill={tint} />
        </>
      )}
      {(tool === 'pen' || tool === 'tablet-pen') && (
        <>
          <path d="M14 1c-1 4-5 11-8 15l3 8h10l3-8C19 12 15 5 14 1Z" fill={metal} stroke="#596373" strokeWidth=".65" />
          <path d="M14 2v13" stroke="#39485c" strokeWidth=".9" />
          <circle cx="14" cy="16" r="1.5" fill="#334154" stroke="white" strokeWidth=".6" />
          <path d="M8.5 23h11l3 8v29h-17V31Z" fill={body} stroke={edge} />
          <path d="M8 23h12v3H8z" fill="#293344" />
          <path d="M5.5 30h17v4h-17z" fill={ink} />
          <path d="M5.5 30h17v4h-17z" fill={tint} />
        </>
      )}
      {tool === 'tablet-ballpoint' && <>
        <circle cx="14" cy="3" r="1.5" fill={ink}/>
        <path d="M11 5h6l4 15-3 4H10l-3-4Z" fill={metal} stroke={edge}/>
        <path d="M7 22h14l2 6v32H5V28Z" fill={body} stroke={edge}/>
        <path d="M5 32h18v4H5Z" fill={ink}/><path d="M9 40h2v16H9Z" fill={metal}/>
      </>}
      {tool === 'tablet-gel' && <>
        <path d="M14 1 11 8h6Z" fill={ink}/><path d="M11 7h6l4 17H7Z" fill={metal} stroke={edge}/><path d="M7 24h14l2 8v28H5V32Z" fill={body} stroke={edge}/><rect x="5" y="31" width="18" height="10" rx="2" fill={ink} opacity=".7"/>
      </>}
      {tool === 'tablet-fineliner' && <>
        <rect x="13" y="1" width="2" height="8" rx="1" fill={ink}/><path d="M11 8h6l3 10v8H8v-8Z" fill={metal}/><rect x="6" y="25" width="16" height="35" rx="2" fill={body} stroke={edge}/><rect x="6" y="29" width="16" height="4" fill={ink}/>
      </>}
      {tool === 'tablet-pencil' && <>
        <path d="M14 1 7 18h14Z" fill="#e4bd83" stroke="#b39162" strokeWidth=".5"/>
        <path d="m14 1-2.5 6h5Z" fill={ink}/>
        <path d="M7 18h14v42H7Z" fill={ink} opacity=".85"/>
        <path d="M7 18h4v42H7Z" fill="#fff" opacity=".34"/>
        <path d="M17 18h4v42h-4Z" fill="#111827" opacity=".13"/>
        <path d="M7 38h14v3H7Z" fill={metal}/>
      </>}
      {tool === 'tablet-brush' && <>
        <path d="M14 1Q18 6 20 15L18 22H10l-2-7Q10 6 14 1Z" fill={ink}/>
        <path d="M14 4Q12 9 12 19" stroke="#fff" strokeOpacity=".36" strokeWidth="1"/>
        <path d="M9 21h10l2 9H7Z" fill={metal} stroke={edge}/>
        <path d="M7 29h14l2 6v25H5V35Z" fill={body} stroke={edge}/>
        <path d="M5 37h18v5H5Z" fill={ink}/>
      </>}
      {tool === 'laser' && (
        <>
          <rect x="10" y="2" width="8" height="6" rx="2" fill={ink} />
          <path d="M9 6h10l2 5v49H7V11Z" fill={metal} stroke={edge} />
          <path d="M7 12h14v48H7z" fill={body} />
          <path d="M7 12h14v3H7z" fill={ink} />
          <rect x="11.6" y="21" width="4.8" height="10" rx="2.4" fill={ink} stroke="#b71b39" strokeWidth=".7" />
          <path d="M13 23v4" stroke="white" strokeOpacity=".6" strokeLinecap="round" />
        </>
      )}
      {tool === 'eraser' && (
        <>
          <rect x="5" y="3" width="18" height="17" rx="4" fill="#fa8087" />
          <rect x="5" y="3" width="18" height="17" rx="4" fill={tint} />
          <path d="M4.5 15h19v45h-19z" fill={body} stroke={edge} />
          <path d="M4.5 13h19v5h-19z" fill={metal} />
          <path d="m11 26 6 6m0-6-6 6" stroke="#8792a3" strokeWidth="1.4" strokeLinecap="round" />
        </>
      )}
    </svg>
  )
})
