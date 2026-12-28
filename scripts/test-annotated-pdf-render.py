"""Validate emitted fixture at rendered-pixel level (Node tests generate it)."""
from pathlib import Path
import pymupdf as fitz
root=Path(__file__).resolve().parents[1]
fixture=root/'.tmp'/'annotated-pdf-fixture'
source=fitz.open(fixture/'source.pdf')
marked=fitz.open(fixture/'marked.pdf')
assert len(source)==4 and len(marked)==7
# Original searchable text, same size/crop and rotation at new positions.
for src,dst in [(0,1),(1,2),(2,4),(3,5)]:
    a,b=source[src],marked[dst]
    assert a.get_text()==b.get_text(),(src,dst)
    assert a.rect==b.rect and a.cropbox==b.cropbox and a.rotation==b.rotation
assert len(source[2].get_images())==len(marked[4].get_images())==1
assert len(marked[6].get_images())==1
notes=list(marked[1].annots())
assert any(a.info['content']=='原文文字批注测试' for a in notes)
paths=marked[1].get_drawings()
assert sum(1 for row in paths if row.get('fill') and row['fill'][0]>.5 and row['fill'][1]<.15)>5,paths
assert len(marked[0].get_drawings())>30
assert len(marked[3].get_drawings())>=1
assert len(marked[6].get_drawings())>50
def pixel(page,x,y):
    pix=page.get_pixmap(annots=False,alpha=False)
    return pix.pixel(int(pix.width*x),int(pix.height*y))
for index,u,v,channel in [(1,.16,.666,'yellow'),(2,.21,.22,'yellow'),(4,.61,.42,'pink'),(5,.27,.24,'green')]:
    c=pixel(marked[index],u,v)
    if channel=='yellow':assert c[2]<210 and c[0]>230,c
    if channel=='pink':assert c[1]<220 and c[0]>230,c
    if channel=='green':assert c[0]<220 and c[1]>225,c
    assert pixel(marked[index],.95,.95)==(255,255,255)
    print('PASS rendered normalized position',index,channel,c)
for i,page in enumerate(marked):
    page.get_pixmap(matrix=fitz.Matrix(.7,.7)).save(fixture/f'marked-page-{i+1}.png')
print('PASS original text exact, crop/rotation unchanged, scanned image and supplement image retained, six ink vectors, CJK Text annot and overlay pixels')
