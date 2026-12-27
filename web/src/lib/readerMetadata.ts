import type { Paper, PaperBibliography } from '../types'

export interface ExtractedReaderMetadata {
  title?: string
  authors?: string
  affiliation?: string
  bibliography?: PaperBibliography
}

const normalized = (value: unknown, max = 20_000): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0,max) : ''
const key = (s:string) => normalized(s).normalize('NFKC').toLowerCase()
const unknown = (s: string) => /^(?:unknown|anonymous|untitled|n\/a|none|作者未知|未知|未命名|无)$/i.test(s)
const fact = (value: unknown, max=20_000) => { const s=normalized(value,max);return s&&!unknown(s)?s:'' }

function unique(values: string[]): string[] {
  const seen = new Set<string>()
  return values.filter(text => {
    const k=key(text)
    if (!k || seen.has(k)) return false
    seen.add(k);return true
  })
}

function bibliography(value: PaperBibliography | undefined): PaperBibliography {
  const doi = fact(value?.doi,240).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').replace(/^doi:\s*/i,'')
  const year = fact(value?.year,16)
  const venue = fact(value?.venue,500)
  const keywords = unique((Array.isArray(value?.keywords) ? value.keywords : []).map(x=>fact(x,120)).filter(Boolean)).slice(0,40)
  return {
    ...( /^10\.\d{4,9}\/[^\s<>"{}|\\^]+$/i.test(doi) ? {doi} : {} ),
    ...( /^(?:18|19|20)\d{2}$/.test(year) ? {year} : {} ),
    ...(venue ? {venue} : {}),
    ...(keywords.length ? {keywords} : {}),
  }
}

/** Called only with document-backed extraction results. Preserve existing
 * valid metadata when an extraction has no field; never add a guessed year,
 * cited DOI or invented author. */
export function mergeExtractedMetadata(paper: Paper, metadata?: ExtractedReaderMetadata | null): Paper {
  if (!metadata) return paper
  const existing = bibliography(paper.bibliography)
  const extracted = bibliography(metadata.bibliography)
  const merged={...existing,...extracted}
  return {
    ...paper,
    title: fact(metadata.title,1000) || paper.title,
    authors: fact(metadata.authors) || paper.authors,
    affiliation: fact(metadata.affiliation) || paper.affiliation,
    ...(Object.keys(merged).length ? {bibliography:merged} : {}),
  }
}

export function readerMetadata(paper: Paper) {
  const title = fact(paper.title,1000) || fact(paper.blocks.find(b=>b.kind==='title')?.text,1000)
  const titleBlock = paper.blocks.find(b=>b.kind==='title' && key(b.text)===key(title))
  const titleZh = fact(paper.title_zh,1000) || fact(titleBlock?.translated,1000)
  const authorBlocks = unique(paper.blocks.filter(b=>b.kind==='author').map(b=>fact(b.text)).filter(Boolean))
  const affiliateBlocks = unique(paper.blocks.filter(b=>b.kind==='affiliation').map(b=>fact(b.text)).filter(Boolean))
  const authors= fact(paper.authors) || authorBlocks.join('; ')
  const affiliation= fact(paper.affiliation) || affiliateBlocks.join('; ')
  const info = bibliography(paper.bibliography)
  const fields = [
    {label:'作者',value:authors},
    {label:'作者单位',value:affiliation},
    {label:'期刊 / 会议',value:info.venue || ''},
    {label:'发表年份',value:info.year || ''},
    {label:'DOI',value:info.doi || ''},
    {label:'关键词',value:info.keywords?.join('；') || ''},
  ].filter(item=>item.value)
  // One restrained summary line; full data stays in the collapsible details.
  const preview = authors ? authors.replace(/\s+/g,' ').slice(0,200) : info.venue || info.doi || ''
  return { title, titleZh: key(titleZh)===key(title)?'':titleZh, authors, affiliation, fields, preview }
}
