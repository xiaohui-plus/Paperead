"""Single-prompt reader material, preserving whole available text when it fits."""
from __future__ import annotations
from dataclasses import dataclass
import html
import re
import unicodedata

DEFAULT_WINDOW=32768
OUTPUT_TOKENS=4000
MAX_MESSAGE_CHARS=240000
MAX_TOTAL_CHARS=260000

def estimate_tokens(text:str)->int:
    ascii_count=sum(ord(ch)<128 for ch in text)
    return (ascii_count+2)//3+(len(text)-ascii_count)*2

def source_text(block:dict)->str:
    text=str(block.get("text") or block.get("translated") or "")
    if block.get("text") and isinstance(block.get("inline_math"),list):
        boundary=len(text)
        for math in sorted((x for x in block["inline_math"] if isinstance(x,dict)),
                           key=lambda x:x.get("start") if isinstance(x.get("start"),int) else -1,reverse=True):
            start,end,latex=math.get("start"),math.get("end"),math.get("latex")
            source=math.get("source")
            if (math.get("fallback") or not isinstance(latex,str) or not latex
                or not isinstance(source,str) or not source or not isinstance(start,int) or not isinstance(end,int) or start<0 or end<=start or end>boundary):
                continue
            if not text[start:end].strip() or re.sub(r'\s+','',unicodedata.normalize('NFKC',text[start:end])) != re.sub(r'\s+','',unicodedata.normalize('NFKC',source)):
                continue
            text=text[:start]+"$"+latex+"$"+text[end:]
            boundary=start
    return text.strip()

@dataclass
class ReaderContext:
    text:str
    coverage:dict
    included_ids:set[str]

def build_reader_context(paper:dict,blocks:list[dict],question:str,overhead:str,configured_window:int|None=None)->ReaderContext:
    window=configured_window if isinstance(configured_window,int) and 8192<=configured_window<=262144 else DEFAULT_WINDOW
    token_budget=max(0,window-OUTPUT_TOKENS-1024-estimate_tokens(overhead))
    char_budget=max(0,min(MAX_MESSAGE_CHARS,MAX_TOTAL_CHARS)-len(overhead)-1200)
    pages=set()
    rows=[]
    words=set(re.findall(r"[a-z0-9]{3,}|[\u3400-\u9fff]{2,}",question.lower())[:24])
    page_count=int(paper.get("page_count") or paper.get("pages") or 0)
    for block in sorted(blocks,key=lambda b:b.get("order",0)):
        page,kind=int(block.get("page") or 0),str(block.get("kind") or "")
        parts=list(dict.fromkeys(str(x).strip() for x in (source_text(block),block.get("caption") or "",block.get("latex") or "") if str(x).strip()))
        if block.get("table_html") and (not source_text(block) or source_text(block)==str(block.get("caption") or "").strip()):
            table=re.sub(r"</t[dh]>"," | ",str(block["table_html"]),flags=re.I)
            table=re.sub(r"</tr>","\n",table,flags=re.I)
            table=html.unescape(re.sub(r"<[^>]*>"," ",table)).strip()
            if table and not any(table in x for x in parts):
                parts.append(table)
        if not parts:
            continue
        section=str(block.get("section") or "")
        text="\n".join(parts)
        line=f"【第 {page} 页"+(f" · {section}" if section else "")+f" · {kind}】\n{text}"
        score=10 if kind=="heading" else 8 if kind in ("title","keywords") else 0
        score+=5 if page==1 else 3 if page==page_count else 0
        score+=4*sum(word in text.lower() for word in words)
        rows.append({"line":line,"tokens":estimate_tokens(line+"\n\n"),"chars":len(line)+2,
                     "score":score,"id":str(block.get("id") or ""),"page":page})
        if page>0:
            pages.add(page)
    page_count=page_count or len(pages)
    head=(f"【论文文字材料】《{paper.get('title') or '未命名'}》\n作者：{paper.get('authors') or '未提取'}\n"
          f"共 {page_count} 页；只含已提取文字、图表说明及可用公式，不代表模型看见图片或未识别内容。\n")
    used_tokens,used_chars=estimate_tokens(head)+160,len(head)+180
    chosen=set()
    candidates=list(range(len(rows)))
    if sum(row["tokens"] for row in rows)+used_tokens>token_budget or sum(row["chars"] for row in rows)+used_chars>char_budget:
        candidates.sort(key=lambda i:-rows[i]["score"])
    for i in candidates:
        row=rows[i]
        if used_tokens+row["tokens"]>token_budget or used_chars+row["chars"]>char_budget:
            continue
        chosen.add(i)
        used_tokens+=row["tokens"]
        used_chars+=row["chars"]
    if not chosen:
        raise ValueError("当前模型上下文不足以载入论文文字，请扩大上下文窗口或缩短问题。")
    selected=[row for i,row in enumerate(rows) if i in chosen]
    included_pages=len({row["page"] for row in selected if row["page"]>0})
    omitted=len(rows)-len(selected)
    coverage={"included":len(selected),"total":len(rows),"omitted":omitted,"includedPages":included_pages,
              "readablePages":len(pages),"documentPages":page_count,"full":omitted==0 and len(pages)>=page_count,
              "window":window,"windowConfigured":configured_window is not None,"estimated":used_tokens}
    if omitted:
        notice=f"【上下文限制】载入 {len(selected)}/{len(rows)} 个文字块（遗漏 {omitted} 个），覆盖 {included_pages}/{page_count} 页；不能把未载入内容当作已阅读。"
    else:
        notice=f"【文字覆盖】载入全部 {len(rows)} 个已提取文字块，覆盖 {included_pages}/{page_count} 页；未提取图像/文字不在材料内。"
    return ReaderContext(head+notice+"\n\n"+"\n\n".join(r["line"] for r in selected),coverage,{r["id"] for r in selected})

def coverage_label(coverage:dict)->str:
    if coverage["omitted"]:
        return f"上下文有限 · 已载入 {coverage['included']}/{coverage['total']} 个文字块 · {coverage['includedPages']}/{coverage['documentPages']} 页"
    if coverage["includedPages"]<coverage["documentPages"]:
        return f"文字提取不完整 · 已载入全部已提取文字 · {coverage['includedPages']}/{coverage['documentPages']} 页"
    return f"已载入全部可读文字 · {coverage['includedPages']}/{coverage['documentPages']} 页"
