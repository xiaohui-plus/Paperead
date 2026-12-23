"""Synthetic only: exercise actual local renderer data and authorized API routes."""
from __future__ import annotations
import io,json,zipfile,tarfile,wave,subprocess,os,shutil
from pathlib import Path
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from server.research.api import build_router
from server.research.store import ResearchStore
from server.research.file_preview import preview_response,sanitize_html
from server.research.latex import find_pandoc

def make_fixtures(root:Path) -> list[Path]:
    root.mkdir(parents=True,exist_ok=True)
    from PIL import Image
    import fitz
    from docx import Document
    from pptx import Presentation
    from openpyxl import Workbook
    def write(name, text): (root/name).write_text(text,encoding='utf-8')
    write('example.txt','Synthetic plain text')
    write('example.json','{"message":"Synthetic JSON","list":[1,2,3]}')
    write('example.md','# Synthetic Markdown\n\n**Strong text**')
    write('example.csv','name,value\n'+''.join(f'item {i},{i}\n' for i in range(1,251)))
    (root/'example.tsv').write_bytes('名称\t值\n中文\t42\n'.encode('gb18030'))
    write('example.svg','<svg xmlns="http://www.w3.org/2000/svg" width="180" height="100"><rect width="180" height="100" fill="#77aaee"/></svg>')
    im=Image.new('RGB',(180,120),'#3a8dbb')
    im.save(root/'example.png');im.save(root/'example.jpg')
    im.save(root/'example.tiff',save_all=True,append_images=[Image.new('RGB',(90,110),'#ed9762')])
    pdf=fitz.open();page=pdf.new_page();page.insert_text((90,90),'Synthetic PDF');pdf.save(root/'example.pdf');pdf.close()
    word=Document();word.add_heading('Synthetic Word',0);word.add_paragraph('Sample content');word.save(root/'example.docx')
    deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[0]);slide.shapes.title.text='Synthetic presentation';deck.save(root/'example.pptx')
    book=Workbook();book.active.title='First';book.active.append(['Synthetic workbook','Value'])
    for i in range(1,251):book.active.append([f'Row {i}',i])
    book.create_sheet('Second').append(['Second sheet']);book.save(root/'example.xlsx')
    with zipfile.ZipFile(root/'example.zip','w') as z:
        z.writestr('nested/sample.txt','hello');z.writestr('../not-extracted.txt','test')
    with tarfile.open(root/'example.tar.gz','w:gz') as t:t.add(root/'example.txt',arcname='sample.txt')
    tar=Path(os.environ.get('SystemRoot',r'C:\Windows'))/'System32'/'tar.exe'
    if tar.is_file():
        r=subprocess.run([str(tar),'--format=7zip','-cf',str(root/'example.7z'),'-C',str(root),'example.txt'],capture_output=True,timeout=20,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        if r.returncode:
            bad=root/'example.7z'
            if bad.is_file():bad.unlink()
    write('example.html','<!doctype html><html><head><title>Fixture</title><script>alert("bad")</script></head><body><h1>Synthetic HTML</h1><p><b>Bold</b></p><img src="https://never.invalid/pixel" alt="tracking"><iframe src="https://never.invalid/"></iframe><form action="https://never.invalid"><input><button>Send</button></form><script>window.bad=true</script></body></html>')
    write('example.rtf',r'{\rtf1\ansi Synthetic RTF \b bold\b0 text\par}')
    write('example.eml','From: example@example.invalid\nTo: friend@example.invalid\nSubject: Synthetic email\nContent-Type: text/html; charset=utf-8\n\n<h2>Safe message</h2><img src="https://never.invalid/pixel"/><script>alert(1)</script>')
    write('example.ipynb',json.dumps({'nbformat':4,'nbformat_minor':5,'cells':[{'cell_type':'markdown','source':['# Synthetic Notebook']},{'cell_type':'code','source':['print(42)'],'execution_count':1,'outputs':[{'output_type':'stream','text':['42\n']}]}],'metadata':{}}))
    with wave.open(str(root/'example.wav'),'wb') as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(8000);w.writeframes(b'\0\0'*8000)
    # Standard container structures, no external assets.
    with zipfile.ZipFile(root/'example.epub','w') as z:
        z.writestr('mimetype','application/epub+zip',compress_type=zipfile.ZIP_STORED)
        z.writestr('META-INF/container.xml','<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr('book.opf','<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Synthetic EPUB</dc:title><dc:identifier id="id">test</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="ch" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch"/></spine></package>')
        z.writestr('ch.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body><h1>Synthetic EPUB</h1><p>Read-only chapter contents.</p></body></html>')
    with zipfile.ZipFile(root/'example.odp','w') as z:
        z.writestr('mimetype','application/vnd.oasis.opendocument.presentation',compress_type=zipfile.ZIP_STORED)
        z.writestr('content.xml','<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:presentation><draw:page draw:name="One"><draw:frame><draw:text-box><text:p>Synthetic ODP slide</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>')
    exe=find_pandoc()
    if exe:
        result=subprocess.run([exe,'--from=markdown','--to=odt','-o',str(root/'example.odt')],input=b'# Synthetic ODT\n\nDocument contents.',capture_output=True,timeout=25,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        assert result.returncode==0,result.stderr.decode(errors='replace')
        image_input=('![嵌入图片]('+str(root/'example.png').replace('\\','/')+')').encode('utf-8')
        result=subprocess.run([exe,'--from=markdown','--to=odt','-o',str(root/'embedded.odt')],input=image_input,capture_output=True,timeout=25,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        assert result.returncode==0,result.stderr.decode(errors='replace')

    return sorted(p for p in root.iterdir() if p.is_file())

@pytest.fixture(scope='module')
def files(tmp_path_factory):
    root=tmp_path_factory.mktemp('preview-fixtures')
    return {p.name:p for p in make_fixtures(root)}

def body(response):return json.loads(response.body)

@pytest.mark.parametrize('name,expected',[('example.html','Synthetic HTML'),('example.eml','Safe message'),('example.odp','Synthetic ODP slide'),('example.rtf','Synthetic RTF'),('example.odt','Synthetic ODT')])
def test_rich(files,name,expected):
    if name not in files or (name.endswith('.rtf') and not find_pandoc()):pytest.skip('Pandoc not configured')
    result=body(preview_response(files[name],'rich'))
    assert expected in result['html']
    assert 'never.invalid' not in result['html'] and '<script' not in result['html'] and '<iframe' not in result['html']

@pytest.mark.parametrize('name',['example.zip','example.tar.gz','example.7z'])
def test_archive(files,name):
    if name not in files:pytest.skip('7z writer unavailable')
    result=body(preview_response(files[name],'archive'))
    assert any('sample.txt' in i['name'] or 'example.txt' in i['name'] for i in result['entries'])
    assert not (files[name].parent.parent/'not-extracted.txt').exists()

@pytest.mark.parametrize('name,kind,pages',[('example.tiff','raster',2),('example.epub','book',1)])
def test_paged(files,name,kind,pages):
    meta=body(preview_response(files[name],kind+'-info'))
    assert meta['pages']>=pages
    for page in range(pages):
        image=preview_response(files[name],kind+'-page',page)
        assert image.media_type=='image/png' and image.body.startswith(b'\x89PNG')
        from PIL import Image
        with Image.open(io.BytesIO(image.body)) as im:assert im.width>0 and im.height>0

def test_bad_html():
    result=sanitize_html('<h1 onclick="x">Test</h1><img src="javascript:x"><script>bad</script><a href="https://never.invalid">safe</a><meta http-equiv="refresh" content="0;url=https://never.invalid"><svg><foreignObject>hidden</foreignObject></svg>')
    assert result=='<h1>Test</h1>safe'

def test_authorized_routes(tmp_path,files):
    store=ResearchStore(tmp_path/'db');app=FastAPI();app.include_router(build_router(store))
    work=tmp_path/'work';work.mkdir();shutil.copyfile(files['example.html'],work/'page.html')
    (tmp_path/'outside.html').write_text('private outside')
    p=store.create_project('research','Test',root_path=str(work));q=store.create_project('research','Other')
    with TestClient(app) as c:
        base=f'/api/research/projects/{p["id"]}'
        r=c.get(base+'/explorer/file',params={'path':'page.html','preview':'rich'})
        assert r.status_code==200 and 'Synthetic HTML' in r.json()['html']
        assert c.get(base+'/explorer/file',params={'path':'../outside.html','preview':'rich'}).status_code==404
        doc=c.post(base+'/files',files={'file':('example.tiff',files['example.tiff'].read_bytes(),'image/tiff')}).json()
        fid=doc['id'];r=c.get(base+f'/files/{fid}/content',params={'preview':'raster-info'})
        assert r.status_code==200 and r.json()['pages']==2
        assert c.get(f'/api/research/projects/{q["id"]}/files/{fid}/content',params={'preview':'raster-info'}).status_code==404
        assert c.get(base+f'/files/{fid}/content').content==files['example.tiff'].read_bytes()
        assert c.get(base+f'/files/{fid}/content',params={'preview':'raster-page','page':9}).status_code==422

def test_odt_embedded_picture(files):
    if 'embedded.odt' not in files:pytest.skip('Pandoc not configured')
    result=body(preview_response(files['embedded.odt'],'rich'))
    assert 'data:image/png;base64,' in result['html']
    assert 'src="Pictures/' not in result['html']
