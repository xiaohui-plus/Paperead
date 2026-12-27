import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Block } from '../types'

export interface PdfOutlineEntry { id: string; title: string; page: number; level: number }
const limit = 500
const normalize = (s: string) => s.replace(/[\u0000-\u001f\s]+/g, ' ').trim()
const knownHeading = /^(?:abstract|introduction|background|related work|literature review|preliminaries|method(?:s|ology)?|materials and methods|approach|model architecture|experimental setup|experiments?|evaluation|results?(?: and discussion)?|discussion|conclusions?|limitations?|future work|references|bibliography|appendix(?: [a-z])?|supplementary (?:material|materials)|acknowledg(?:e)?ments?|ethics statement|ethical considerations|摘要|引言|绪论|研究背景|相关工作|方法|研究方法|实验(?:设置|结果)?|结果(?:与讨论)?|讨论|结论|参考文献|附录|致谢)$/i

export function headingOf(text: string, emphasized = false): { title: string; level: number } | null {
  const title = normalize(text)
  if (!title || title.length > 110 || /[?!。！？;；：:]$/.test(title)) return null
  const numbered = title.match(/^([1-9]\d?(?:\.\d{1,2}){0,3})[.)]?\s+(.+)$/)
  const content = (numbered?.[2] ?? title).replace(/[.:：]$/, '').trim()
  if (knownHeading.test(content)) return { title, level: numbered ? numbered[1].split('.').length : 1 }
  if (!numbered || !emphasized || content.split(/\s+/).length > 12 || /[.!?。]$/.test(content) || !/^\p{L}/u.test(content)) return null
  return { title, level: numbered[1].split('.').length }
}

export function outlineFromBlocks(blocks: Block[]): PdfOutlineEntry[] {
  const seen = new Set<string>()
  const entries: PdfOutlineEntry[] = []
  for (const block of blocks) {
    if (block.kind !== 'heading' && block.kind !== 'para') continue
    const heading = block.kind === 'heading' ? { title: normalize(block.text), level: block.level || 1 } : headingOf(block.text)
    if (!heading?.title || !block.page) continue
    const key = heading.title.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key); entries.push({ id: block.id, title: heading.title, level: Math.min(5,heading.level), page: block.page })
    if (entries.length >= limit) break
  }
  return entries
}

export async function readPdfOutline(doc: PDFDocumentProxy, cancelled = () => false): Promise<PdfOutlineEntry[]> {
  const entries: PdfOutlineEntry[] = []
  const nodes = await doc.getOutline().catch(() => null)
  let visited = 0
  const walk = async (items: NonNullable<typeof nodes>, level: number) => {
    for (const item of items) {
      if (cancelled() || ++visited > 1500 || entries.length >= limit) return
      const title = normalize(item.title || '')
      if (title && item.dest) {
        try {
          const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest
          if (dest && Array.isArray(dest) && dest.length) {
            const ref = dest[0]
            const index = typeof ref === 'number' ? ref : ref && typeof ref === 'object' ? await doc.getPageIndex(ref) : -1
            if (Number.isInteger(index) && index >= 0 && index < doc.numPages) {
              entries.push({ id: 'bookmark-' + visited, title, page: index + 1, level: Math.min(5,level) })
            }
          }
        } catch { /* Broken or external bookmark, not a valid internal destination. */ }
      }
      if (item.items?.length && level < 12) await walk(item.items, level + 1)
    }
  }
  if (nodes?.length) await walk(nodes, 1)
  if (entries.length || cancelled()) return entries

  // Some academic PDFs have no bookmark tree. Identify only actual, short
  // section-heading text, using line boundaries and conservative typography.
  const seen = new Set<string>()
  for (let pageNo = 1; pageNo <= Math.min(doc.numPages, 220); pageNo++) {
    if (cancelled() || entries.length >= limit) break
    try {
      const page = await doc.getPage(pageNo)
      const content = await page.getTextContent()
      type Line = { text:string; size:number; y:number; right:number }
      const lines: Line[] = []
      let current: Line | null = null
      const push = () => { if (current?.text.trim()) lines.push(current); current = null }
      for (const part of content.items) {
        if (!('str' in part) || !part.transform || !part.str.trim()) { if ('hasEOL' in part && part.hasEOL) push(); continue }
        const [,,c,d,x,y] = part.transform
        const size = Math.hypot(c,d) || part.height || 1
        if (!current || Math.abs(current.y-y)>Math.max(1.5,size*.3) || x < current.right-size || x-current.right>size*3) push()
        if (!current) current={text:part.str,size,y,right:x+part.width}
        else { current.text += ' '+part.str; current.right=x+part.width; current.size=Math.max(size,current.size) }
        if (part.hasEOL) push()
      }
      push()
      const sizes = lines.filter(l=>l.text.length>=45).map(l=>l.size).sort((a,b)=>a-b)
      const bodySize = sizes[Math.floor(sizes.length/2)] || 10
      for (const line of lines) {
        const heading = headingOf(line.text,line.size>=bodySize*1.07)
        const key=heading?.title.toLowerCase()
        if (!heading || !key || seen.has(key)) continue
        seen.add(key); entries.push({id:'section-'+pageNo+'-'+entries.length,title:heading.title,level:Math.min(5,heading.level),page:pageNo})
        if (entries.length>=limit) break
      }
    } catch { /* Individual unreadable pages do not remove earlier valid headings. */ }
    if(pageNo%3===0) await new Promise<void>(resolve=>setTimeout(resolve,0))
  }
  return entries
}
