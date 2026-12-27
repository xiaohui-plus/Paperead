import type { Paper } from '../types'
import { structuredValues } from './readingGuideFormat'

export interface LocalCitationEvidence {
  id:string
  blockId:string
  page:number
  kind:'citation'|'reference'
  markers:string[]
  original:string
  translated:string
}
export interface LocalCitationExplanation {id:string;quote:string;explanation:string}
const REFERENCE=/^(?:\d+\.?\s+)?(?:references|bibliography|参考文献|参考资料)\s*[:：]?$/i
const REFERENCE_HEADING=/(?:^|\n)\s*(?:\d+\.?\s+)?(?:references|bibliography|参考文献|参考资料)\s*[:：]?\s*(?:\n|$)/i
const NON_REFERENCE=/^(?:appendix|supplementary|acknowledg|附录|补充材料|致谢)\b/i
const CITE_MARKER=/\[(?:\d+\s*(?:[,;，、–—-]\s*\d+\s*)*)\]|\((?=[^()\n]{0,100}\b(?:19|20)\d{2}[a-z]?\b)(?=[^()\n]{0,100}[A-Za-z\u3400-\u9fff])[^()\n]{3,100}\)/g
const cjk=/[\u3400-\u9fff]/
const clean = (v:unknown) => typeof v==='string'?v.trim():''
const bounded = (value:string,at:number,limit=900) => {
  if(value.length<=limit)return value.trim()
  const start=Math.max(0,Math.min(at-260,value.length-limit))
  return value.slice(start,start+limit).trim()
}
export function collectLocalCitationEvidence(paper:Paper):LocalCitationEvidence[]{
  const citations:LocalCitationEvidence[]=[],references:LocalCitationEvidence[]=[]
  let referenceSection=false
  const dedup=new Set<string>()
  for(const block of paper.blocks){
    const raw=clean(block.text)
    if(!raw)continue
    const section=clean(block.section)
    if(block.kind==='heading'&&NON_REFERENCE.test(raw))referenceSection=false
    if(REFERENCE.test(section)||REFERENCE.test(raw)){referenceSection=true;if(REFERENCE.test(raw))continue}
    const heading=REFERENCE_HEADING.exec(raw)
    const isReference=block.kind==='reference'||referenceSection||Boolean(heading)
    if(heading)referenceSection=true
    if(['title','author','affiliation','equation','figure','table','caption'].includes(block.kind))continue
    if(!Number.isFinite(block.page)||block.page<1)continue
    const candidate=heading ? raw.slice(heading.index+heading[0].length).trim() : raw
    if(candidate.length<12)continue
    const matches=[...candidate.matchAll(CITE_MARKER)]
    if(!isReference&&!matches.length)continue
    // Use a contiguous exact excerpt from the currently loaded document.
    const original=bounded(candidate,matches[0]?.index??0)
    if(dedup.has(original))continue
    const markers=[...new Set([...original.matchAll(CITE_MARKER)].map(m=>m[0]))].slice(0,8)
    if(!isReference&&!markers.length)continue
    const translated=clean(block.translated)
    const item:LocalCitationEvidence={id:block.id+':'+(isReference?'reference':'citation'),blockId:block.id,page:block.page,
      kind:isReference?'reference':'citation',markers,original,
      translated:translated&&cjk.test(translated)&&translated!==raw?translated.slice(0,900):''}
    if(isReference){
      if(references.length>=8)continue
      references.push(item)
    }else{
      if(citations.length>=12)continue
      citations.push(item)
    }
    dedup.add(original)
    if(citations.length>=12&&references.length>=8)break
  }
  return [...citations,...references]
}
export function citationEvidenceKey(items:LocalCitationEvidence[]):string{
  let hash=2166136261
  for(const item of items){
    const source=item.id+'|'+item.page+'|'+item.original
    for(let i=0;i<source.length;i++){hash^=source.charCodeAt(i);hash=Math.imul(hash,16777619)}
  }
  return 'v1:'+items.length+':'+(hash>>>0).toString(16)
}
export function validateLocalCitationExplanations(value:unknown,items:LocalCitationEvidence[]):LocalCitationExplanation[]{
  if(!Array.isArray(value))return []
  const ev=new Map(items.map(item=>[item.id,item])),seen=new Set<string>(),result:LocalCitationExplanation[]=[]
  for(const raw of value.slice(0,items.length*2)){
    if(!raw||typeof raw!=='object')continue
    const id=clean(raw.id),quote=clean(raw.quote),explanation=clean(raw.explanation)
    const item=ev.get(id)
    // No model-created evidence, page, citation identity or relationship is accepted.
    if(!item||seen.has(id)||quote.length<8||quote.length>900||!item.original.includes(quote)||
      explanation.length<4||explanation.length>500||!cjk.test(explanation)||/^[\[{]|\x60{3}/.test(explanation))continue
    result.push({id,quote,explanation});seen.add(id)
  }
  return result
}
export function parseLocalCitationExplanations(raw:string,items:LocalCitationEvidence[]):LocalCitationExplanation[]{
  for(const value of structuredValues(raw)){
    const rows=validateLocalCitationExplanations(value,items)
    if(rows.length)return rows
  }
  return []
}
export function evidenceDescription(item:LocalCitationEvidence):string{
  return item.kind==='reference'
    ? '此片段位于论文参考文献区域。仅凭参考文献条目，不能判断本文是否采用、改进或对比该工作。'
    : '本页正文出现引用标记'+(item.markers.length?' '+item.markers.join('、'):'')+'。可查看原文上下文了解其作用；仅凭引用标记不推断文献关系。'
}
