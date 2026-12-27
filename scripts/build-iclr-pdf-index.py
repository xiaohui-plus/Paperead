"""Extract exact titles and PDF paths from the official ICLR 2026 proceedings HTML.
Download only the metadata page https://proceedings.iclr.cc/paper_files/paper/2026.
Usage: python scripts/build-iclr-pdf-index.py source.html output.json
"""
import json,re,sys,unicodedata
from html.parser import HTMLParser
from pathlib import Path

class Papers(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.pending=None; self.parts=[]; self.rows={}; self.duplicates=set()
    def handle_starttag(self,tag,attrs):
        if tag!="a": return
        a=dict(attrs); m=re.fullmatch(r"/paper_files/paper/2026/hash/([a-f0-9]{32})-Abstract-Conference\.html",a.get("href",""))
        if m and a.get("title")=="paper title":
            self.pending=m[1]; self.parts=[]
    def handle_data(self,data):
        if self.pending: self.parts.append(data)
    def handle_endtag(self,tag):
        if tag!="a" or not self.pending:return
        key=" ".join(unicodedata.normalize("NFKC","".join(self.parts)).casefold().split())
        pdf="/paper_files/paper/2026/file/"+self.pending+"-Paper-Conference.pdf"
        if key in self.rows and self.rows[key]!=pdf: self.duplicates.add(key)
        elif key and len(key)<=500: self.rows[key]=pdf
        self.pending=None
if __name__=="__main__":
    src,out=map(Path,sys.argv[1:])
    assert src.stat().st_size<=8*1024*1024
    p=Papers();p.feed(src.read_text(encoding="utf-8"))
    rows={k:v for k,v in p.rows.items() if k not in p.duplicates}
    assert 4000<=len(rows)<=7000
    out.write_text(json.dumps(rows,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    print("Exact official proceedings matches:",len(rows))
