import asyncio
import json
from pathlib import Path
import httpx
import pymupdf
import pytest
from server import zotero_web
from server.store import LibraryStore

def pdf(text):
    d=pymupdf.open();p=d.new_page();p.insert_text((60,60),text);blob=d.tobytes();d.close();return blob

class Client:
    calls=[]
    can_write=True
    prefix="/users/42"
    def __init__(self, config):pass
    async def __aenter__(self):return self
    async def __aexit__(self,*args):pass
    async def verify(self):return {"userID":42,"username":"fixture","access":{"user":{"library":True,"write":self.can_write}}}
    async def request(self, method,path,**kwargs):
        self.calls.append((method,path,kwargs))
        if path.endswith("/items/top"):
            return httpx.Response(200,json=[item("PAPER001"),item("PAPER002")],headers={"Total-Results":"2"})
        if path.endswith("/PAPER001"):return httpx.Response(200,json=item("PAPER001"))
        if path.endswith("/PAPER002"):return httpx.Response(200,json=item("PAPER002"))
        raise AssertionError(path)
    async def list_all(self,path,params=None):
        self.calls.append(("list",path))
        if path=="collections":return [{"key":"COLL0001","data":{"name":"Reading","parentCollection":False},"meta":{"numItems":2}}]
        if path=="items/PAPER001/children":return [{"key":"ATTACH01","data":{"itemType":"attachment","parentItem":"PAPER001","linkMode":"imported_file","contentType":"application/pdf","filename":"first.pdf","md5":"abc"}}]
        raise AssertionError("unselected / whole-library request "+path)
    async def download_file(self,key):
        self.calls.append(("download",key));assert key=="ATTACH01";return pdf("remote selected")
    async def create_item(self,payload):
        self.calls.append(("create",payload));return "NEWPDF01",1
    async def upload_pdf(self,parent,data,filename,attachment_key=None):
        self.calls.append(("upload",parent,data,filename));return "NEWATT01"

def item(key):
    return {"key":key,"version":1,"data":{"itemType":"journalArticle","title":key,"creators":[],"collections":["COLL0001"]}}

@pytest.fixture
def fixture(tmp_path,monkeypatch):
    zotero_web.save_config(tmp_path,{"api_key":"synthetic","user_id":"42","library_type":"user"})
    Client.calls=[];Client.can_write=True
    monkeypatch.setattr(zotero_web,"ZoteroWebClient",Client)
    return tmp_path,LibraryStore(tmp_path/"library")

def test_paged_browse_and_preview_does_not_import(fixture):
    data,store=fixture
    page=asyncio.run(zotero_web.browse_cloud_page(data,store,"selected","COLL0001",0,50))
    assert page["total"]==2 and page["items"][0]["attachment_unknown"]
    assert Client.calls==[("GET","/users/42/collections/COLL0001/items/top",{"params":{"format":"json","start":0,"limit":50,"q":"selected"}})]
    blob,name=asyncio.run(zotero_web.preview_selected_pdf(data,"PAPER001"))
    assert blob.startswith(b"%PDF-") and name=="first.pdf" and store.list()==[]
    assert ("download","ATTACH01") in Client.calls
    assert not any("PAPER002" in str(c) for c in Client.calls)

def test_download_only_selected_and_empty_rejected(fixture):
    data,store=fixture
    with pytest.raises(zotero_web.ZoteroWebError):asyncio.run(zotero_web.download_selected(data,store,lambda _:None,[]))
    report=asyncio.run(zotero_web.download_selected(data,store,lambda _:None,["PAPER001"]))
    assert report["imported"]==1 and len(store.list())==1
    assert ("download","ATTACH01") in Client.calls
    assert not any("PAPER002" in str(c) for c in Client.calls)
    count=len(Client.calls)
    repeated=asyncio.run(zotero_web.download_selected(data,store,lambda _:None,["PAPER001"]))
    assert repeated["skipped"]==1 and repeated["papers"][0]["id"]==report["papers"][0]["id"]
    assert len(Client.calls)==count
    with pytest.raises(zotero_web.ZoteroWebError):asyncio.run(zotero_web.pull_remote_items(data,store,lambda _:None,[]))

def test_selected_upload_does_not_pull_or_push_other_items(fixture):
    data,store=fixture
    selected=store.add("chosen.pdf",pdf("chosen"),{"title":"Chosen"})
    other=store.add("private.pdf",pdf("unselected"),{"title":"Other"})
    folder=store.create_folder("Unrelated folder")
    with pytest.raises(zotero_web.ZoteroWebError):asyncio.run(zotero_web.push_selected(data,store,[]))
    result=asyncio.run(zotero_web.push_selected(data,store,[selected["id"]],"COLL0001"))
    assert result["pdf_uploaded"]==1 and result["pdf_downloaded"]==0
    assert [c[0] for c in Client.calls]==["create","upload"]
    assert Client.calls[0][1]["title"]=="Chosen" and Client.calls[0][1]["collections"]==["COLL0001"]
    assert Client.calls[1][2]==store.pdf_path(selected["id"]).read_bytes()
    assert not store.get(other["id"]).get("zotero_key") and not store.get_folder(folder["id"]).get("zotero_key")
    assert store.get(selected["id"])["zotero_library_scope"]=="user:42"

def test_read_only_and_other_scope_never_writes(fixture):
    data,store=fixture
    row=store.add("chosen.pdf",pdf("chosen"),{"title":"Chosen","zotero_key":"OLDKEY01","zotero_library_scope":"user:99"})
    Client.can_write=False
    with pytest.raises(zotero_web.ZoteroWebError):asyncio.run(zotero_web.push_selected(data,store,[row["id"]]))
    Client.can_write=True
    report=asyncio.run(zotero_web.push_selected(data,store,[row["id"]]))
    assert report["skipped"]==1 and Client.calls==[]

@pytest.mark.parametrize("url",["https://example.com/file","http://zoterofilestorage.s3.amazonaws.com/file","https://user@zoterofilestorage.s3.amazonaws.com/file","https://zoterofilestorage.s3.amazonaws.com:444/file","https://s3.amazonaws.com/other-bucket/file"])
def test_storage_redirect_denied(url):
    assert not zotero_web.storage_url(url)

def test_storage_redirect_allowed():
    assert zotero_web.storage_url("https://zoterofilestorage.s3.us-east-1.amazonaws.com/key?signature=synthetic")
    assert zotero_web.storage_url("https://s3.amazonaws.com/zoterofilestorage/key")

def test_details_only_requests_one_item_and_attachment_metadata(fixture,monkeypatch):
    data,store=fixture
    def rich_item(key):
        row=old_item(key)
        row["data"].update(json.loads((Path(__file__).parent/"fixtures/zotero-detail-rich.json").read_text(encoding="utf8")))
        row["data"].update(date="2026-03-12",volume="12",issue="4",pages="20-29")
        return row
    old_item=item
    monkeypatch.setitem(globals(),"item",rich_item)
    async def children(self,path,params=None):
        assert path=="items/PAPER001/children"
        self.calls.append(("list",path))
        return [
            {"key":"ATTACH01","data":{"itemType":"attachment","parentItem":"PAPER001","linkMode":"imported_file","contentType":"application/pdf","filename":"first.pdf","md5":"abc"}},
            {"key":"ATTACH02","data":{"itemType":"attachment","parentItem":"PAPER001","linkMode":"linked_file","contentType":"application/pdf","filename":"other.pdf"}},
            {"key":"OTHER001","data":{"itemType":"attachment","parentItem":"PAPER002","filename":"unselected.pdf","md5":"other"}}]
    monkeypatch.setattr(Client,"list_all",children)
    result=asyncio.run(zotero_web.cloud_item_details(data,"PAPER001"))
    assert result["fields"]["date"]=="2026-03-12" and result["fields"]["volume"]=="12"
    assert result["item_type"]=="journalArticle"
    assert result["creators"]==[
        {"role":"author","name":"Ada Lovelace","first_name":"Ada","last_name":"Lovelace"},
        {"role":"editor","name":"Synthetic Institute"},
        {"role":"translator","name":"Lin Wang","first_name":"Lin","last_name":"Wang"}]
    assert result["tags"]==["machine learning","中文论文"]
    assert result["fields"]["journalAbbreviation"]=="Synth. J."
    assert result["fields"]["seriesNumber"]=="2" and result["fields"]["numberOfVolumes"]=="3"
    assert result["fields"]["extra"]=="<b>literal text</b>\nCitation hint"
    assert result["fields"]["archiveLocation"]=="Shelf A"
    assert result["fields"]["rights"]=="CC BY"
    assert not {"password","privateField","archiveToken","publisher","websiteTitle"} & result["fields"].keys()
    assert result["preview_key"]=="ATTACH01"
    assert [(a["filename"],a["available_pdf"]) for a in result["attachments"]]==[("first.pdf",True),("other.pdf",False)]
    assert Client.calls==[("GET","/users/42/items/PAPER001",{}),("list","items/PAPER001/children")]
    assert not store.list()
