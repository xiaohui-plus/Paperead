import type { Guide, GuideGlossary, GuideOutline, GuidePrereq, GuideStep } from './library'

const object = (v: unknown): Record<string,unknown> | null => !!v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : null
const cleanThink = (raw: string) => raw.replace(/<think>[\s\S]*?<\/think>/gi,'').replace(/^\uFEFF/,'').trim()
const machineText = (v:string) => /^\s*<(?:think|analysis)>/i.test(v) || /\x60{3}\s*(?:json|javascript|js)\b|\{\s*"[^"]+"\s*:/.test(v) || /^\s*(?:[\[{]|["']?\s*summary["']?\s*:|\x60{3}(?:json|javascript|js)?)/i.test(v) ||
  /["'](?:summary|oneliner|overview|glossary|outline|difficulty|questions|domains)["']\s*:/.test(v)
const prose = (v:unknown,limit=1600):string => {
  if(typeof v!=='string')return ''
  const cleaned=cleanThink(v)
  return cleaned&&!machineText(cleaned)?cleaned.slice(0,limit):''
}
const boundedInt = (v:unknown, fallback:number,min:number,max:number) => {
  const number=Number(v);return Number.isFinite(number)&&number>0 ? Math.min(max,Math.max(min,Math.round(number))) : fallback
}
const list = (v:unknown):unknown[] => Array.isArray(v)?v:[]
const listText = (v:unknown,limit=12) => (Array.isArray(v)?v:typeof v==='string'?[v]:[]).map(x=>prose(x)).filter(Boolean).slice(0,limit)

/** Extract complete JSON values in prose/fences while respecting quoted braces. */
export function structuredValues(output:string):unknown[] {
  const raw=cleanThink(output).slice(0,160000)
  const result:unknown[]=[]
  const tryParse=(candidate:string)=>{
    try {
      let value:unknown=JSON.parse(candidate)
      if(typeof value==='string' && /^[\s]*[\[{]/.test(value)) value=JSON.parse(value)
      result.push(value)
    } catch { /* malformed JSON is never displayed as prose */ }
  }
  tryParse(raw)
  for(const match of raw.matchAll(/\x60{3}(?:json|javascript|js)?\s*([\s\S]*?)\x60{3}/gi)) tryParse(match[1].trim())
  let start=-1, stack:string[]=[], inString=false, escape=false
  for(let i=0;i<raw.length&&result.length<24;i++){
    const char=raw[i]
    if(start<0){if(char==='{'||char==='['){start=i;stack=[char];inString=false;escape=false};continue}
    if(inString){if(escape)escape=false;else if(char==='\\')escape=true;else if(char==='"')inString=false;continue}
    if(char==='"'){inString=true;continue}
    if(char==='{'||char==='['){stack.push(char);continue}
    if(char==='}'||char===']'){
      const opener=stack.pop()
      if((char==='}'&&opener!=='{')||(char===']'&&opener!=='[')){start=-1;stack=[];continue}
      if(!stack.length){tryParse(raw.slice(start,i+1));start=-1}
    }
  }
  return result
}
function isGuideRecord(row:Record<string,unknown>):boolean {
  return ['summary','oneliner','overview','glossary','outline','questions','difficulty','path','prereqs'].some(key=>key in row)
}
function asGuideRecord(value:unknown,depth=0):Record<string,unknown>|null {
  if(depth>3)return null
  if(typeof value==='string'){
    const candidates=structuredValues(value)
    for(const candidate of candidates){
      const guide=asGuideRecord(candidate,depth+1);if(guide)return guide
    }
    // Unknown JSON structure is not human-readable guidance.
    if(candidates.length)return null
    const text=prose(value,6000)
    return text?{summary:text,degraded:true}:null
  }
  const row=object(value)
  if(!row)return null
  // Older clients persisted raw model JSON in summary on parse failure.
  if(typeof row.summary==='string' && machineText(cleanThink(row.summary))){
    for(const candidate of structuredValues(row.summary)){
      const normalized=asGuideRecord(candidate,depth+1)
      if(normalized&&isGuideRecord(normalized))return {...row,...normalized,degraded:Boolean(normalized.degraded)}
    }
    if(!prose(row.oneliner) && !object(row.overview))return null
    return {...row,summary:'',degraded:true}
  }
  for(const key of ['guide','data','result','content']){
    if(key in row && !isGuideRecord(row)){
      const nested=asGuideRecord(row[key],depth+1);if(nested)return nested
    }
  }
  return isGuideRecord(row)?row:null
}
function mapRows<T>(value:unknown,create:(row:Record<string,unknown>)=>T|null):T[]{
  return list(value).slice(0,24).flatMap(item=>{const row=object(item);if(!row)return [];const result=create(row);return result?[result]:[]})
}
export function normalizeGuide(input:unknown):Guide|null {
  const row=asGuideRecord(input);if(!row)return null
  const ov=object(row.overview)??{},diff=object(row.difficulty)??{}
  const overview={
    problem:prose(ov.problem),approach:prose(ov.approach),
    contributions:listText(ov.contributions),findings:listText(ov.findings),limitations:listText(ov.limitations),
  }
  const summary=prose(row.summary,6000)
  const oneliner=prose(row.oneliner,600)
  const glossary=mapRows<GuideGlossary>(row.glossary,item=>{
    const en=prose(item.en,150), zh=prose(item.zh,150)
    if(!en&&!zh)return null
    return {en:en||zh,zh,kind:prose(item.kind,40)||'term',explain:prose(item.explain),where:prose(item.where,200)}
  })
  const outline=mapRows<GuideOutline>(row.outline,item=>{
    const section=prose(item.section,200);return section?{section,what:prose(item.what),focus:prose(item.focus)}:null
  })
  const prereqs=mapRows<GuidePrereq>(row.prereqs,item=>{
    const concept=prose(item.concept,200);if(!concept)return null
    const p=object(item.paper)??{}
    const year=Number(p.year)
    return {concept,en:prose(item.en,200),why:prose(item.why),paper:{
      index:boundedInt(p.index,0,0,100000),title:prose(p.title,300),year:year>=1000&&year<=2200?year:null,raw:prose(p.raw,1000),
    }}
  })
  const path=mapRows<GuideStep>(row.path,item=>{
    const title=prose(item.title,300);if(!title)return null
    const year=Number(item.year)
    return {kind:item.kind==='paper'?'paper':'ref',title,year:year>=1000&&year<=2200?year:null,
      concept:prose(item.concept,200),minutes:boundedInt(item.minutes,15,1,180),
      why:prose(item.why),order:prose(item.order),gain:prose(item.gain)}
  })
  const questions=listText(row.questions)
  if(!summary&&!oneliner&&!overview.problem&&!overview.approach&&!overview.contributions.length&&!overview.findings.length&&
    !overview.limitations.length&&!glossary.length&&!outline.length&&!prereqs.length&&!path.length&&!questions.length)return null
  return {status:'ready',version:typeof row.version==='number'?row.version:undefined,summary,oneliner,
    domains:listText(row.domains),difficulty:{stars:boundedInt(diff.stars,3,1,5),minutes:boundedInt(diff.minutes,20,1,180),
      math:prose(diff.math,150),terms:prose(diff.terms,150)},overview,glossary,outline,questions,prereqs,path,degraded:Boolean(row.degraded)}
}

export function parseGuideResponse(raw:string):Guide {
  const guide=normalizeGuide(raw)
  if(!guide)throw new Error('模型没有返回可读的导读结构，请重试。')
  return guide
}
