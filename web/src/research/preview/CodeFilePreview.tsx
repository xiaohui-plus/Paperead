import { useMemo, useState } from 'react'
import { IconChevron } from '../../components/icons'
import './code-file-preview.css'

type Token = { text: string; type?: string }
const MAX_LINES = 4000
const KEYWORDS = new Set('abstract as async await bool break case catch class const continue def delete do else enum export extends false False final finally fn for from function if implements import in instanceof int interface let match new None null NULL or and not package pass private protected public raise return self static struct super switch this throw true True try type typeof undefined use var void while with yield SELECT FROM WHERE JOIN INSERT UPDATE DELETE CREATE TABLE AS AND OR NULL TRUE FALSE'.split(' '))
// A deliberately lightweight renderer for source previews, not an editor. React
// renders every token as text, so opening code never executes its contents.
const pattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\/\/.*|\/\*.*?(?:\*\/|$)|#.*$|<!--.*?(?:-->|$))|(-?\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)|([A-Za-z_$][\w$]*)|([{}\[\]():;,=<>+*/!&|?\-])/g
function tokens(line: string, name: string): Token[] {
  if (line.length > 12000 || /\.(txt|text|log)$/i.test(name)) return [{ text: line }]
  const result: Token[] = []
  let end = 0
  pattern.lastIndex = 0
  for (const match of line.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > end) result.push({ text: line.slice(end, start) })
    const [text, string, comment, number, word, punctuation] = match
    const type = string ? (/^\s*:/.test(line.slice(start + text.length)) ? 'key' : 'string') : comment ? 'comment' :
      number ? 'number' : word && KEYWORDS.has(word) ? 'keyword' : punctuation ? 'punctuation' : undefined
    result.push({ text, type })
    end = start + text.length
  }
  if (end < line.length) result.push({ text: line.slice(end) })
  return result
}
function foldRanges(lines: Token[][]) {
  const stack: { text: string; line: number }[] = []
  const folds = new Map<number, number>()
  const closing: Record<string, string> = { '}': '{', ']': '[', ')': '(' }
  lines.forEach((line, index) => line.forEach(token => {
    if (token.type !== 'punctuation') return
    if ('{[('.includes(token.text)) stack.push({ text: token.text, line: index })
    else if (closing[token.text]) {
      const top = stack.at(-1)
      if (top?.text !== closing[token.text]) return
      stack.pop()
      if (index > top.line + 1) folds.set(top.line, Math.max(index, folds.get(top.line) ?? 0))
    }
  }))
  return folds
}
export function CodeFilePreview({ text, name }: { text: string; name: string }) {
  const source = useMemo(() => {
    const all = text.split(/\r?\n/)
    const lines = all.slice(0, MAX_LINES).map(line => tokens(line, name))
    return { lines, total: all.length, folds: foldRanges(lines) }
  }, [text, name])
  const [folded, setFolded] = useState<Set<number>>(new Set())
  const rows = []
  for (let index = 0; index < source.lines.length; index++) {
    const line = source.lines[index]
    const end = source.folds.get(index)
    const isFolded = end !== undefined && folded.has(index)
    const rowIndex = index
    rows.push(<div className="code-preview-line" key={index} data-line={index+1}>
      <span className="code-line-gutter"><i>{index+1}</i>
        {end !== undefined ? <button type="button" className="code-fold" aria-label={isFolded ? '展开代码块' : '折叠代码块'} aria-expanded={!isFolded} title={isFolded ? '展开代码块' : '折叠代码块'}
          onClick={() => setFolded(prev => { const next = new Set(prev); if (next.has(rowIndex)) next.delete(rowIndex); else next.add(rowIndex); return next })}><IconChevron /></button> : <span className="code-fold-spacer" />}
      </span>
      <code>{line.length ? line.map((token,i) => <span key={i} data-token={token.type}>{token.text}</span>) : ' '}
        {isFolded && <span className="code-fold-placeholder"> … {end - index} 行</span>}
      </code>
    </div>)
    if (isFolded) index = end - 1
  }
  return <div className="code-preview code-file-preview" aria-label={name + ' 代码预览'}>
    <div className="code-preview-body">{rows}</div>
    {source.total > MAX_LINES && <div className="code-preview-note">文件较长，仅预览前 {MAX_LINES} 行。下载可查看完整内容。</div>}
  </div>
}
