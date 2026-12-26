import type { Paper } from '../types'
import type { Guide, HighlightCategory, ReadingHighlight, ReadingHighlightsData } from './library'
import { streamLocalChat, type LocalLlmConfig } from './localLlm'
import { buildLocalDossier } from './localSearch'
import { listLocalReadingAi, readLocalReadingAi, writeLocalReadingAi } from './offlineStore'

const text=(value:unknown,limit=1600)=>typeof value==='string'?value.trim().slice(0,limit):''
const strings=(value:unknown,limit=8)=>Array.isArray(value)?value.map(s=>text(s)).filter(Boolean).slice(0,limit):[]
const json=(raw:string):unknown=>{
  const value=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')
  return JSON.parse(value)
}
export const readLocalGuide=(paperId:string)=>readLocalReadingAi<Guide>(paperId,'guide')
export async function makeLocalGuide(paper:Paper,config:LocalLlmConfig):Promise<Guide>{
  if(!paper.blocks.some(b=>b.text.trim()))throw new Error('这篇 PDF 没有可读取的文字层；扫描件需要电脑端 OCR/解析。')
  const context=buildLocalDossier(paper,'概括研究背景、目标、方法、实验和结论').text.slice(0,30000)
  const answer=await streamLocalChat({config,messages:[
    {role:'system',content:'你是学术阅读助手。只根据提供的论文文字材料生成结构化中文导读，不要虚构参考文献、实验结果或页码。返回 JSON 对象，字段 summary, oneliner, domains(string[]), difficulty({stars,minutes,math,terms}), overview({problem,approach,contributions,findings,limitations}), glossary([{en,zh,kind,explain,where}]), outline([{section,what,focus}]), questions(string[])。没有证据的项目留空。'},
    {role:'user',content:context+'\n\n请生成上述 JSON 导读。'}
  ],temperature:.2,maxTokens:4000,onDelta:()=>{}})
  let value:any
  try{value=json(answer)}catch{value={summary:answer,degraded:true}}
  if(!value||typeof value!=='object'||Array.isArray(value)||!text(value.summary))
    throw new Error('模型没有返回有效导读，请重试。')
  const overview=value.overview??{},difficulty=value.difficulty??{}
  const guide:Guide={
    status:'ready',summary:text(value.summary,6000),oneliner:text(value.oneliner),domains:strings(value.domains),
    difficulty:{stars:Math.max(1,Math.min(5,Number(difficulty.stars)||3)),
      minutes:Math.max(1,Math.min(180,Number(difficulty.minutes)||20)),math:text(difficulty.math),terms:text(difficulty.terms)},
    overview:{problem:text(overview.problem),approach:text(overview.approach),
      contributions:strings(overview.contributions),findings:strings(overview.findings),limitations:strings(overview.limitations)},
    glossary:Array.isArray(value.glossary)?value.glossary.slice(0,20).filter((item:any)=>item&&typeof item==='object')
      .map((item:any)=>({en:text(item.en,100),zh:text(item.zh,100),kind:text(item.kind,40)||'term',
        explain:text(item.explain),where:text(item.where,150)})):[],
    outline:Array.isArray(value.outline)?value.outline.slice(0,20).filter((item:any)=>item&&typeof item==='object')
      .map((item:any)=>({section:text(item.section,200),what:text(item.what),focus:text(item.focus)})):[],
    questions:strings(value.questions),prereqs:[],path:[],degraded:Boolean(value.degraded),
  }
  await writeLocalReadingAi(paper.paper_id,'guide',guide).catch(()=>undefined)
  return guide
}

const CATEGORIES=new Set<HighlightCategory>(['objective','method','conclusion'])
export function verifyLocalHighlights(paper:Paper,page:number,value:unknown):ReadingHighlight[]{
  if(!Array.isArray(value))throw new Error('模型没有返回有效阅读重点，请重试。')
  const byId=new Map(paper.blocks.filter(b=>b.page===page).map(b=>[b.id,b]))
  const seen=new Set<string>(), result:ReadingHighlight[]=[]
  for(const item of value.slice(0,12)){
    if(!item||typeof item!=='object')continue
    const block=byId.get(text(item.block_id,200))
    const category=text(item.category,40) as HighlightCategory
    const quote=text(item.quote_en,500), zh=text(item.quote_zh,500)
    if(!block||!CATEGORIES.has(category)||quote.length<6)continue
    // Never create a highlight from an invented or paraphrased quotation.
    const start=block.text.indexOf(quote)
    if(start<0)continue
    const key=block.id+':'+start+':'+quote.length
    if(seen.has(key))continue
    const zhStart=zh?block.translated.indexOf(zh):-1
    result.push({
      id:'local-highlight-'+key,block_id:block.id,page,category,quote_en:quote,
      quote_zh:zhStart>=0?zh:'',start,end:start+quote.length,
      zh_start:zhStart,zh_end:zhStart>=0?zhStart+zh.length:-1,created_at:Date.now()/1000,
    })
    seen.add(key)
  }
  return result
}

const highlightsKey=(lang:string,page:number)=>'highlights-'+lang+'-'+page
export async function loadLocalHighlights(paperId:string,lang:string):Promise<ReadingHighlightsData>{
  const rows=await listLocalReadingAi<ReadingHighlight[]>(paperId,'highlights-'+lang+'-').catch(()=>[])
  const pages:ReadingHighlightsData['pages']={}, highlights:ReadingHighlight[]=[]
  for(const row of rows){
    const page=Number(row.key.split('-').at(-1))
    if(!Number.isFinite(page)||!Array.isArray(row.value))continue
    pages[String(page)]={at:Date.now()/1000,count:row.value.length}
    highlights.push(...row.value)
  }
  return {pages,highlights}
}
export async function extractLocalHighlights(paper:Paper,page:number,lang:string,config:LocalLlmConfig):Promise<ReadingHighlight[]>{
  const key=highlightsKey(lang,page)
  const old=await readLocalReadingAi<ReadingHighlight[]>(paper.paper_id,key).catch(()=>null)
  if(old)return old
  // Only this translated page is sent, never a raw PDF or screenshot.
  const items=paper.blocks.filter(b=>b.page===page&&b.text.trim()&&b.translated?.trim())
    .map(b=>({block_id:b.id,original:b.text.slice(0,1800),translated:b.translated.slice(0,1800)}))
  if(!items.length)return []
  let content=JSON.stringify(items)
  // Keep JSON well formed, reducing the number of blocks rather than clipping.
  while(content.length>18000 && items.length>1){items.pop();content=JSON.stringify(items)}
  const raw=await streamLocalChat({config,messages:[
    {role:'system',content:'从本页原文与译文中选取最多 5 个重要研究目标、方法、结论。仅返回 JSON 数组 [{block_id, category, quote_en, quote_zh}]，category 必须为 objective/method/conclusion；quote_en 与 quote_zh 必须逐字复制同一块提供的原文和译文，不能概括或杜撰。没有重要内容返回 []。'},
    {role:'user',content}
  ],temperature:.1,maxTokens:2000,onDelta:()=>{}})
  const results=verifyLocalHighlights(paper,page,json(raw))
  await writeLocalReadingAi(paper.paper_id,key,results).catch(()=>undefined)
  return results
}
