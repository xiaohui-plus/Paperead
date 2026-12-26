import type { ReactNode } from 'react'

/** Small, dependency-free lexical highlighting for familiar source languages.
 * All source stays React text nodes; never inserts generated HTML or runs code. */
const aliases: Record<string,string> = {
  js:'javascript', jsx:'javascript', mjs:'javascript', cjs:'javascript', ts:'typescript', tsx:'typescript',
  py:'python', shell:'bash', sh:'bash', zsh:'bash', yml:'yaml', cplusplus:'cpp', 'c++':'cpp',
  'c#':'csharp', cs:'csharp', rs:'rust', golang:'go', htm:'html', xml:'html',
}
const keywordText:Record<string,string>={
  javascript:'async await break case catch class const continue debug debugger default delete do else export extends false finally for function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield',
  typescript:'abstract any as async await boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function if implements import in infer instanceof interface keyof let module namespace never new null number object of private protected public readonly return satisfies static string super switch symbol this throw true try type typeof undefined unknown var void while yield',
  python:'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case',
  c:'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL',
  cpp:'alignas auto break case catch char class const constexpr continue default do double else enum explicit export extern false float for friend goto if inline int long namespace new nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while',
  csharp:'abstract as async await bool break byte case catch char class const continue decimal default delegate do double else enum event false finally float for foreach get if implicit int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sealed set short static string struct switch this throw true try typeof ulong using var virtual void while yield',
  java:'abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for if implements import instanceof int interface long native new null package private protected public return short static strictfp super switch synchronized this throw throws true try void volatile while',
  rust:'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
  go:'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil',
  bash:'if then else elif fi for while do done case esac function in select until export local readonly return exit',
  sql:'select from where join inner outer left right full on group by having order asc desc limit offset union all distinct insert into values update set delete create table alter drop primary key null not and or is exists as in between like with case when then else end',
  json:'true false null', yaml:'true false null yes no on off',
  html:'', css:'important inherit initial unset auto none',
  r:'if else for while repeat function in next break TRUE FALSE NULL NA',
}
const keywords=new Map(Object.entries(keywordText).map(([language,words])=>[language,new Set(words.split(' '))]))
const hashComments=new Set(['python','bash','yaml','r'])
const slashComments=new Set(['javascript','typescript','c','cpp','csharp','java','rust','go','css'])
const common=String.raw`(?<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\])*\x60)|(?<number>\b(?:0[xX][0-9a-fA-F]+|0[bB][01]+|(?:\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?)\b)|(?<word>\b[A-Za-z_$][\w$]*\b)`
function normalized(value:string){const name=value.toLowerCase();return aliases[name]??name}
export function codeLanguage(className?:string){return className?.match(/(?:^|\s)language-([\w+#-]+)/)?.[1]??''}
export function highlightMarkdownCode(text:string,language:string):ReactNode{
  const lang=normalized(language),words=keywords.get(lang)
  // Long pasted output is still fully readable, with no unbounded token DOM.
  if(!words||text.length>60_000)return text
  const comment=hashComments.has(lang)?String.raw`#[^\n]*`:slashComments.has(lang)?String.raw`//[^\n]*|/\*[\s\S]*?(?:\*/|$)`:lang==='sql'?String.raw`--[^\n]*|/\*[\s\S]*?(?:\*/|$)`:lang==='html'?String.raw`<!--[\s\S]*?(?:-->|$)`:''
  const pattern=new RegExp((comment?'(?<comment>'+comment+')|':'')+common,'g')
  const parts:ReactNode[]=[];let cursor=0
  for(const token of text.matchAll(pattern)){
    const start=token.index??0,value=token[0],group=token.groups
    if(start>cursor)parts.push(text.slice(cursor,start))
    let kind=group?.comment?'comment':group?.string?'string':group?.number?'number':''
    if(group?.word){
      const key=lang==='sql'||lang==='yaml'?value.toLowerCase():value
      if(words.has(key))kind='keyword'
      else if(/^\s*\(/.test(text.slice(start+value.length,start+value.length+35)))kind='function'
      else if(lang==='json'&&/^\s*:/.test(text.slice(start+value.length,start+value.length+12)))kind='property'
    }
    if(group?.string&&lang==='json'&&/^\s*:/.test(text.slice(start+value.length,start+value.length+12)))kind='property'
    parts.push(kind?<span className={'md-token-'+kind} key={start}>{value}</span>:value)
    cursor=start+value.length
  }
  if(cursor<text.length)parts.push(text.slice(cursor))
  return parts
}
