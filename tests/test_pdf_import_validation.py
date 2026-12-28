import pymupdf
import pytest
from fastapi.testclient import TestClient
from server import main
from server.store import LibraryStore

@pytest.fixture
def api(tmp_path,monkeypatch):
    store=LibraryStore(tmp_path/'library')
    monkeypatch.setattr(main,'store',store)
    monkeypatch.setattr(main,'TOKEN','')
    async def noop(*args,**kwargs):pass
    monkeypatch.setattr(main,'_parse_task',noop)
    with TestClient(main.app) as client:yield client,store

def tiny_pdf():
    with pymupdf.open() as doc:
        doc.new_page().insert_text((40,40),'Tiny PDF fixture')
        data=doc.tobytes()
    assert 0<len(data)<1024
    return data

def test_real_tiny_pdf_upload_and_path_import_exact_original(api,tmp_path):
    client,store=api;data=tiny_pdf()
    result=client.post('/api/papers/upload',files={'files':('small.pdf',data,'application/pdf')})
    assert result.status_code==200 and not result.json()['failed']
    row=result.json()['added'][0];assert row['pages']==1 and store.pdf_path(row['id']).read_bytes()==data
    source=tmp_path/'small.pdf';source.write_bytes(data)
    result=client.post('/api/papers/import',json={'path':str(source)})
    assert result.status_code==200 and result.json()['added'][0]['id']==row['id']

def test_fake_and_truncated_pdf_rejected_before_writing(api):
    client,store=api;data=tiny_pdf()
    fixtures=[data[:-25],data[:-35]+b'\n%%EOF\n',b'%PDF-1.7\n'+b'x'*2048+b'\n%%EOF\n',b'x'*2048]
    for bad in fixtures:
        result=client.post('/api/papers/upload',files={'files':('bad.pdf',bad,'application/pdf')})
        assert result.status_code==200 and not result.json()['added'] and result.json()['failed'],result.json()
    assert not store.list() and not list(store.papers_dir.glob('*.pdf'))


def test_password_protected_original_stays_encrypted(api):
    client,store=api
    with pymupdf.open() as document:
        document.new_page().insert_text((40,40),'Locked fixture')
        data=document.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256,user_pw='fixture-user',owner_pw='fixture-owner')
    result=client.post('/api/papers/upload',files={'files':('locked.pdf',data,'application/pdf')})
    assert result.status_code==200 and not result.json()['failed']
    stored=store.pdf_path(result.json()['added'][0]['id']).read_bytes()
    assert stored==data
    with pymupdf.open(stream=stored,filetype='pdf') as encrypted:
        assert encrypted.needs_pass
