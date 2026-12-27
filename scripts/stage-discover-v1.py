"""Bundle only the public code and title/path manifest required by discovery."""
import io,json,re,sys,tarfile,time
from pathlib import Path
root=Path(__file__).resolve().parents[1]
out=root/'.tmp'/'paperead-discover-v1-source.tar.gz';out.parent.mkdir(exist_ok=True)
raw=json.loads((root/'notes-catalog.json').read_text(encoding='utf8'))
pattern=re.compile(r"^docs/[A-Z]{2,8}\d{4}/[a-z0-9_-]{1,72}/[^/\\:\x00-\x1f]{1,220}\.md$")
items=[]
for row in raw['items']:
    path=row['path']
    if not pattern.fullmatch(path) or '..' in path or path.endswith('/index.md'):
        continue
    parts=path.split('/')
    items.append({'path':path,'conference':parts[1],'field':parts[2],'slug':parts[3][:-3],'title':str(row['title'])[:500]})
assert 10000<len(items)<35000
def add(tar,name,data):
    item=tarfile.TarInfo(name);item.size=len(data);item.mode=0o644;tar.addfile(item,io.BytesIO(data))
with tarfile.open(out,'w:gz') as tar:
    for source in ('server/public_discovery.py','server/public_note_snapshot.py','server/public_note_pdf.py','server/note_pdf_links.py','server/notes_catalog.py','server/notes_terms.py','server/notes_http.py','server/winproc.py',
                   'paperead/env.py','paperead/notes_import.py','paperead/scholar/__init__.py','paperead/scholar/http.py','paperead/scholar/models.py',
                   'paperead/scholar/search.py','paperead/scholar/sources.py','paperead/scholar/daily.py'):
        add(tar,'app/'+source,(root/source).read_bytes())
    # Avoid importing PDF engine/AI dependencies for an independent read-only service.
    for package in ('paperead','server'):
        add(tar,'app/'+package+'/__init__.py',b'"""Public discovery subset."""\n')
    for name in ('prepare.sh','publish.sh','paperead-discover-v1.service','paperead-discover-location.conf','paperead-discover-limits.conf'):
        data=(root/'deploy/discover-v1'/name).read_text(encoding='utf-8-sig').replace('\r\n','\n').encode('utf8')
        add(tar,name,data)
    add(tar,'catalog.json',json.dumps({'updated_at':time.time(),'source':'curated-public-paper-notes','items':items},ensure_ascii=False,separators=(',',':')).encode('utf8'))
print(f'Public-only discovery bundle: {len(items)} catalog entries, {out.stat().st_size:,} bytes')
