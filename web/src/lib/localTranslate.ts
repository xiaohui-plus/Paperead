/**
 * 手机本机翻译：服务器不可达时，按页把 blocks 交给本机直连的模型流式翻译。
 *
 * 和电脑端保持一致：逐段出结果，先到的段落先显示；译完一页写回离线库，
 * 下次打开不用再翻。
 */
import type { Block, Paper } from '../types'
import { langLabel } from './translation'
import { streamLocalChat, type LocalLlmConfig } from './localLlm'
import { isDotLeaderOnly, stripDotLeaders } from './text'

const SYSTEM = (target: string) =>
  `你是学术论文翻译专家，负责把英文学术论文翻译成${target}。要求：
1. 只输出译文正文，不要任何解释、前言、引号或 Markdown 代码块；
2. 学术书面语，忠实、准确、通顺，不增删内容，不概括；
3. 保持原文的段落、编号、列表结构；目录条目只译标题文字，不要输出点线引导符（如 . . . . .）或目录页码；
4. 术语表未覆盖的专有名词保留英文原名；
5. 数学公式、变量、下标、上标、希腊字母、比较运算符、数值及引用编号必须按原文保留；不要补全原文不存在的方程，不要把变量翻译为中文。行内公式保持原有明确的数学符号；
6. 若提供前后文，只用来理解术语与语法衔接，不得重复翻译前后文，不能替目标段落补写或删掉任何内容。`

/** Mask actual PDF math ranges before translation. The model can read the
 * exact geometry-derived TeX, but cannot change or reconstruct its symbols. */
export function protectLocalTranslationMath(block: Block) {
  const chars=Array.from(block.text)
  const entries:{token:string;reference:string;value:string}[]=[]
  let prefix='PR_MATH_'
  while(block.text.includes('[['+prefix))prefix+='X_'
  let cursor=0,body=''
  for(const item of [...(block.inline_math??[])].sort((a,b)=>a.start-b.start)){
    if(!Number.isInteger(item.start)||!Number.isInteger(item.end)||item.start<cursor||item.end<=item.start||item.end>chars.length)continue
    const original=chars.slice(item.start,item.end).join('')
    if(!original.trim()||item.source&&item.source.trim()!==original.trim())continue
    const verified=!!item.latex&&!item.fallback
    const token='[['+prefix+String(entries.length+1).padStart(4,'0')+']]'
    body+=chars.slice(cursor,item.start).join('')+token
    cursor=item.end
    entries.push({token,reference:verified?item.latex:original,value:verified?'$'+item.latex+'$':original})
  }
  body+=chars.slice(cursor).join('')
  const restore=(output:string,partial=false):string|null=>{
    let result=output
    if(!entries.length)return result
    for(const e of entries){
      const count=result.split(e.token).length-1
      if(!partial&&count!==1)return null
      result=result.split(e.token).join(e.value)
    }
    if(partial){
      // Don't flash a half-received placeholder in streamed Chinese text.
      const i=result.lastIndexOf('[[')
      if(i>=0&&((('[['+prefix).startsWith(result.slice(i)))||result.slice(i).startsWith('[['+prefix)))result=result.slice(0,i)
    }else if(result.includes('[['+prefix))return null
    return result
  }
  return {body,entries,restore}
}

/** Nearby source text is only helpful for an actual continuation. Keep it
 * bounded, and never send figures, metadata, references or other documents as context. */
export function buildLocalTranslationPrompt(block: Block, target: string, previous?: Block, next?: Block): string {
  const parts: string[] = []
  if (block.section) parts.push('【当前章节】' + block.section.slice(0,180))
  const adjacent = (other?: Block) => !!other && block.kind==='para' && other.kind==='para'
    && Math.abs(other.page-block.page)<=1 && other.section===block.section && !!other.text.trim()
  const math = protectLocalTranslationMath(block)
  const text = stripDotLeaders(math.body)
  const startsMidSentence = /^[a-z\u03b1-\u03c9]|^[,;:，；：)\]}]/u.test(text.trim())
  const endsMidSentence = /[-–—=+<>≤≥,:;，；：]$/.test(text.trim()) || !/[.!?。！？]\s*(?:["')”’])?$/.test(text.trim())
  if (startsMidSentence && adjacent(previous)) parts.push('【上文（仅供理解，不翻译）】\n'+previous!.text.trim().slice(-360))
  if (endsMidSentence && adjacent(next)) parts.push('【下文（仅供理解，不翻译）】\n'+next!.text.trim().slice(0,360))
  if(math.entries.length)parts.push('【公式保护】以下为原文精确数学结构，仅供理解。译文中每个占位符必须原样保留一次，不要改写、删除、增加或展开；占位符位置可按中文语序调整。\n'+math.entries.map(e=>e.token+' = '+e.reference).join('\n'))
  parts.push('【待翻译段落】\n'+text)
  parts.push('仅输出“待翻译段落”的'+target+'译文，按完整的句意与真实段落排版，保留公式和引用原有符号。')
  return parts.join('\n\n')
}

function clean(text: string): string {
  return stripDotLeaders(text.replace(/^```[a-zA-Z]*\s*|\s*```$/g, '').trim())
}

async function pool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      if (signal?.aborted) throw new DOMException('已停止翻译', 'AbortError')
      const index = next
      next += 1
      if (index >= items.length) return
      await worker(items[index])
    }
  })
  const results = await Promise.allSettled(runners)
  const rejected = results.find(r => r.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
}

export interface LocalTranslateOptions {
  paper: Paper
  pages: number[]
  blockIds?: string[]
  config: LocalLlmConfig
  targetLang: string
  signal?: AbortSignal
  /** 流式增量：调用方直接更新这一段显示的译文 */
  onPartial: (blockId: string, text: string) => void
  /** 这一段翻译完成 */
  onBlock: (blockId: string, text: string) => void
  /** 整页完成，调用方可以写回离线库 */
  onPageDone?: (page: number, translations: Map<string, string>) => void | Promise<void>
}

/** 逐页、逐段流式翻译；失败时抛出，已完成的段落保留。 */
export async function translatePagesLocal(options: LocalTranslateOptions): Promise<void> {
  const target = langLabel(options.targetLang)
  const ordered = options.paper.blocks
  const positions = new Map(ordered.map((b,i)=>[b.id,i]))
  for (const page of options.pages) {
    if (options.signal?.aborted) throw new DOMException('已停止翻译', 'AbortError')
    const blocks = options.paper.blocks.filter(
      (block) =>
        block.page === page
        && (!options.blockIds || options.blockIds.includes(block.id))
        // 图注/表注也要翻：历史论文的 caption 块 translatable 仍是 false
        && (block.translatable || block.kind === 'caption')
        && block.text.trim()
        // 目录页残留的纯点线块没有可译内容，送模型只会被原样复制
        && !isDotLeaderOnly(block.text)
        && !block.translated,
    )
    if (options.blockIds) {
      blocks.sort((a, b) => options.blockIds!.indexOf(a.id) - options.blockIds!.indexOf(b.id))
    }
    if (!blocks.length) continue

    const translations = new Map<string, string>()
    try { await pool(
      blocks,
      2,
      async (block) => {
        const messages = [
          { role: 'system' as const, content: SYSTEM(target) },
          { role: 'user' as const, content: buildLocalTranslationPrompt(block, target, ordered[(positions.get(block.id) ?? -1)-1], ordered[(positions.get(block.id) ?? -1)+1]) },
        ]
        const budget = Math.min(8000, Math.max(2048, Math.round(block.text.length * 1.2) + 1500))
        const math=protectLocalTranslationMath(block)
        let text = ''
        try {
          const full = await streamLocalChat({
            config: options.config,
            messages,
            temperature: 0.25,
            maxTokens: budget,
            signal: options.signal,
            onDelta: (delta) => {
              text += delta
              options.onPartial(block.id, math.restore(text,true)??'')
            },
          })
          text = full
        } catch (error) {
          options.onPartial(block.id, '')
          if (options.signal?.aborted) throw error
          // 清掉流到一半的内容，否则失败段落会永久显示残缺译文
          options.onPartial(block.id, '')
          // 单段失败不拖垮整页：下次进入这页还能重试
          return
        }
        const restored=math.restore(clean(text))
        // Never cache a translation that lost or duplicated protected source math.
        const value=restored??''
        if (!value) {
          options.onPartial(block.id, '')
          return
        }
        translations.set(block.id, value)
        options.onBlock(block.id, value)
      },
      options.signal,
    )

    } finally { if (translations.size) await options.onPageDone?.(page, translations) }
  }
}
