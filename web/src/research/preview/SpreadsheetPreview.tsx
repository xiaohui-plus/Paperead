import { useEffect, useMemo, useState } from 'react'
import { fetchPreviewText } from './previewText'

const MAX_ROWS = 20000
const MAX_COLS = 256
const PAGE_ROWS = 100
const PAGE_COLS = 30
const MAX_CELLS = 750000

export interface Sheet {
  name: string
  rows: string[][]
  totalRows?: number
  totalCols?: number
}

/** 解析 CSV / TSV，支持引号包裹的逗号、换行与转义引号。 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '')

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === delimiter) {
      if (row.length <= MAX_COLS) row.push(cell)
      cell = ''
    } else if (char === '\n') {
      if (row.length <= MAX_COLS) row.push(cell)
      rows.push(row)
      if (rows.length > MAX_ROWS) return rows
      row = []
      cell = ''
    } else if (char !== '\r') {
      cell += char
    }
  }
  if (cell !== '' || row.length > 0) {
    if (row.length <= MAX_COLS) row.push(cell)
    rows.push(row)
  }
  return rows
}

interface Props {
  url: string
  name: string
  kind: 'csv' | 'sheet'
}

/** 表格预览：CSV/TSV 直接解析，xlsx/xls/ods 用 SheetJS 读取，多工作表可切换。 */
export function SpreadsheetPreview({ url, name, kind }: Props) {
  const [sheets, setSheets] = useState<Sheet[]>([])
  const [active, setActive] = useState(0)
  const [rowPage, setRowPage] = useState(0)
  const [colPage, setColPage] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    setSheets([])
    setActive(0)
    setRowPage(0); setColPage(0)

    const load = async () => {
      if (kind === 'csv') {
        const text = await fetchPreviewText(url, undefined, 24 * 1024 * 1024)
        const delimiter = /\.tsv$/i.test(name) ? '\t' : ','
        return [{ name: '表格', rows: parseDelimited(text, delimiter) }]
      }
      const XLSX = await import('xlsx')
      const response = await fetch(url)
      if (!response.ok) throw new Error(`读取失败（HTTP ${response.status}）`)
      if (Number(response.headers.get('content-length')) > 80 * 1024 * 1024) throw new Error('工作簿过大，请下载查看完整内容。')
      const buffer = await response.arrayBuffer()
      if (buffer.byteLength > 80 * 1024 * 1024) throw new Error('工作簿过大，请下载查看完整内容。')
      const book = XLSX.read(buffer, { type: 'array', sheetRows: MAX_ROWS + 1 })
      let remaining = MAX_CELLS
      return book.SheetNames.map((name) => {
        const sheet = book.Sheets[name]
        const ref = sheet['!fullref'] || sheet['!ref']
        if (!ref) return {name, rows:[], totalRows:0, totalCols:0}
        const range = XLSX.utils.decode_range(ref)
        const totalRows = range.e.r+1, totalCols = range.e.c+1
        const cols = Math.min(MAX_COLS,totalCols)
        const rows = Math.min(MAX_ROWS,totalRows,Math.floor(remaining/Math.max(cols,1)))
        remaining -= rows*cols
        const raw = rows ? XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1, blankrows: true, raw: false, defval:'',
          range: {s:{r:0,c:0},e:{r:rows-1,c:cols-1}},
        }) : []
        return {name,totalRows,totalCols,rows:raw.map(row=>(row as unknown[]).map(cell=>String(cell??'')))}
      })
    }

    load()
      .then((next) => {
        if (alive) setSheets(next)
      })
      .catch((loadError: unknown) => {
        if (alive) {
          setError(loadError instanceof Error ? loadError.message : '表格读取失败')
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [url, kind, name])

  const sheet = sheets[active]
  const { rows, columns, totalRows, totalCols } = useMemo(() => {
    const all=sheet?.rows??[]
    const width=all.reduce((max,row)=>Math.max(max,row.length),0)
    return {rows:all.slice(0,MAX_ROWS),columns:Math.min(width || sheet?.totalCols || 0,MAX_COLS),
      totalRows:sheet?.totalRows??all.length,totalCols:sheet?.totalCols??width}
  },[sheet])
  if(loading)return <p className="project-preview-note">正在读取表格…</p>
  if(error)return <p className="project-preview-note">{error}</p>
  if(!sheet)return <p className="project-preview-note">表格里没有可显示的内容。</p>
  const rowPages=Math.max(1,Math.ceil(rows.length/PAGE_ROWS))
  const colPages=Math.max(1,Math.ceil(columns/PAGE_COLS))
  const currentRowPage=Math.min(rowPage,rowPages-1),currentColPage=Math.min(colPage,colPages-1)
  const startRow=currentRowPage*PAGE_ROWS,startCol=currentColPage*PAGE_COLS
  const pageRows=rows.slice(startRow,startRow+PAGE_ROWS),pageCols=Math.min(PAGE_COLS,columns-startCol)
  const columnName=(n:number)=>{let label='';n++;while(n>0){n--;label=String.fromCharCode(65+n%26)+label;n=Math.floor(n/26)}return label}
  return (
    <div className="sheet-preview">
      {sheets.length > 1 && (
        <div className="sheet-preview-tabs">
          {sheets.map((item, index) => (
            <button
              key={item.name}
              type="button"
              data-active={index === active}
              onClick={() => {setActive(index);setRowPage(0);setColPage(0)}}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}

      <div className="sheet-preview-scroll">
        <table>
          <thead>
            <tr>
              <th className="sheet-preview-index" />
              {Array.from({ length: pageCols }, (_, index) => (
                <th key={index}>{columnName(startCol+index)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <td className="sheet-preview-index">{startRow+rowIndex+1}</td>
                {Array.from({ length: pageCols }, (_, colIndex) => (
                  <td key={colIndex}>{row[startCol+colIndex] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="extended-preview-bar extended-pager">
        <span>{totalRows} 行 × {totalCols} 列{totalRows>rows.length||totalCols>columns?' · 超大表格已限制预览范围':''}</span>
        <span className="extended-pager-spacer"/>
        <button aria-label="上一批行" disabled={!currentRowPage} onClick={()=>setRowPage(p=>p-1)}>‹ 行</button><span>{currentRowPage+1}/{rowPages}</span><button aria-label="下一批行" disabled={currentRowPage>=rowPages-1} onClick={()=>setRowPage(p=>p+1)}>行 ›</button>
        {colPages>1&&<><button aria-label="上一批列" disabled={!currentColPage} onClick={()=>setColPage(p=>p-1)}>‹ 列</button><span>{currentColPage+1}/{colPages}</span><button aria-label="下一批列" disabled={currentColPage>=colPages-1} onClick={()=>setColPage(p=>p+1)}>列 ›</button></>}
      </div>
    </div>
  )
}
