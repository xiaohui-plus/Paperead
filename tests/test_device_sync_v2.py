"""Isolated v2 relay protocol and local adapter safety tests."""
import hashlib
import hmac
import json
import time
import uuid
from pathlib import Path
import pytest
from server.device_sync_v2 import Relay, SyncError, proof, TTL
from server.store import LibraryStore

def rid(): return uuid.uuid4().hex
def secret(): return uuid.uuid4().hex+uuid.uuid4().hex
def body(obj): return json.dumps(obj,separators=(",",":")).encode()

class Device:
    def __init__(self,r,g,d=None,key=None):
        self.relay=r;self.g=g;self.id=d or rid();self.key=key or secret()
    def call(self,method,path,data=None,raw=None,nonce=None,ts=None):
        b=raw if raw is not None else body(data) if data is not None else b""
        ts=ts or str(int(time.time()));nonce=nonce or rid()
        headers={"X-Sync-Group":self.g,"X-Sync-Device":self.id,"X-Sync-Time":ts,"X-Sync-Nonce":nonce,
            "X-Sync-Proof":proof(self.key,method,path,self.g,self.id,ts,nonce,b)}
        return self.relay.request(method,path,headers,b,"127.0.0.1")
    def create(self):return self.call("POST","/groups",{"group":self.g,"device":self.id,"verifier":self.key})
    def invite(self,r=None):
        invite=Device(r or self.relay,self.g)
        self.call("POST","/invite",{"id":invite.id,"verifier":invite.key})
        child=Device(r or self.relay,self.g)
        child.key=hmac.new(bytes.fromhex(invite.key),("device:"+child.id).encode(),hashlib.sha256).hexdigest()
        invite.call("POST","/join",{"device":child.id})
        return child,invite
def event(device,clock=1,tag=None,cipher=None):
    return dict(id=rid(),tag=tag or secret(),clock=clock,actor=device.id,cipher=cipher or "AES_GCM_SYNTHETIC_CIPHERTEXT",ephemeral=False)

def test_pair_once_and_authenticated_operations(tmp_path):
    r=Relay(tmp_path);a=Device(r,rid());assert a.create()[0]==201
    b,i=a.invite()
    with pytest.raises(SyncError) as e:i.call("POST","/join",{"device":rid()})
    assert e.value.status==401
    e1=event(a);assert a.call("POST","/events",{"events":[e1]})[1]["accepted"]==[e1["id"]]
    assert a.call("POST","/events",{"events":[e1]})[1]["accepted"]==[e1["id"]]
    e2=event(b);b.call("POST","/events",{"events":[e2]})
    d=b.call("GET","/events?after=0")[1];assert [x["id"] for x in d["events"]]==[e1["id"],e2["id"]]
    assert b.call("GET","/events?after="+str(d["cursor"]))[1]["events"]==[]
    nonce=rid();b.call("GET","/events?after=0",nonce=nonce)
    with pytest.raises(SyncError) as ex:b.call("GET","/events?after=0",nonce=nonce)
    assert ex.value.status==409
    with pytest.raises(SyncError):Device(r,a.g,b.id,secret()).call("GET","/events?after=0")
    c=Device(r,rid());c.create();assert c.call("GET","/events?after=0")[1]["events"]==[]
    a.call("POST","/devices",{"id":b.id,"verifier":b.key,"revoked":True})
    with pytest.raises(SyncError):b.call("GET","/events?after=0")

def test_chunk_quota_receipt_and_expiry(tmp_path):
    r=Relay(tmp_path,cache_limit=120,group_limit=100);a=Device(r,rid());a.create();b,_=a.invite();c,_=a.invite()
    transfer=rid();path=f"/chunks/{b.id}/{transfer}/0";payload=b"ciphertext"*7
    assert a.call("PUT",path,raw=payload)[0]==201
    assert a.call("PUT",path,raw=payload)[0]==200
    with pytest.raises(SyncError) as ex:c.call("GET",path)
    assert ex.value.status==403
    with pytest.raises(SyncError) as ex:a.call("PUT",f"/chunks/{b.id}/{transfer}/1",raw=payload)
    assert ex.value.status==507
    assert b.call("GET",path)[2]==payload
    b.call("DELETE",path)
    assert a.call("PUT",path,raw=payload)[1]["ack"]
    second=f"/chunks/{b.id}/{transfer}/1"
    assert a.call("PUT",second,raw=payload)[0]==201
    with r.transaction() as db:
        db.execute("UPDATE chunks SET expires=?",(int(time.time())-1,))
        r._last_cleanup=0;r.cleanup(db,int(time.time()))
    with pytest.raises(SyncError) as ex:b.call("GET",second)
    assert ex.value.status==404

def test_bridge_preserves_operation_and_opaque_compaction(tmp_path):
    lan=Relay(tmp_path/"lan",lan=True);cloud=Relay(tmp_path/"cloud")
    a=Device(lan,rid());a.create();peer,_=a.invite()
    public=Device(cloud,a.g,a.id,a.key);public.create()
    public.call("POST","/devices",{"id":peer.id,"verifier":peer.key})
    phone_cloud=Device(cloud,a.g,peer.id,peer.key)
    e=event(peer);peer.call("POST","/events",{"events":[e]})
    public.call("POST","/events",{"events":[e]})
    got=phone_cloud.call("GET","/events?after=0")[1]["events"][0]
    assert got["id"]==e["id"] and got["cipher"]==e["cipher"]
    newer=event(peer,2,e["tag"]);phone_cloud.call("POST","/events",{"events":[newer]})
    high=phone_cloud.call("GET","/events?after=0")[1]["cursor"]
    public.call("POST","/ack",{"cursor":high});phone_cloud.call("POST","/ack",{"cursor":high})
    assert [x["id"] for x in public.call("GET","/events?after=0")[1]["events"]]==[newer["id"]]

def test_snapshot_and_exact_mark_id(tmp_path):
    import pymupdf
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from server.sync_v2_local import build_sync_v2_local_router
    s=LibraryStore(tmp_path);pdf=pymupdf.open();pdf.new_page().insert_text((50,50),"Synthetic document only");raw=pdf.tobytes();pdf.close()
    row=s.add("fixture.pdf",raw)
    app=FastAPI();app.include_router(build_sync_v2_local_router(s,tmp_path,lambda:[]))
    first=s.add_annotation(row["id"],{"block_id":"b","quote":"Synthetic","source":"en","color":"yellow"})
    c=TestClient(app);snap=c.get("/api/sync/v2/local/snapshot").json()
    assert snap["papers"][0]["hash"]==hashlib.sha256(raw).hexdigest()
    mark={**first,"id":"remote-test-mark","note":"synced note"}
    assert c.post("/api/sync/v2/local/mark/"+row["id"],json={"id":mark["id"],"annotation":mark}).status_code==200
    assert c.post("/api/sync/v2/local/mark/"+row["id"],json={"id":mark["id"],"annotation":mark}).status_code==200
    assert sorted(a["id"] for a in s.list_annotations(row["id"]))==sorted([first["id"],mark["id"]])
    c.post("/api/sync/v2/local/mark/"+row["id"],json={"id":mark["id"],"annotation":None})
    assert s.list_annotations(row["id"])[0]["id"]==first["id"]
    assert c.get("/api/sync/v2/local/file/"+row["id"]).content==raw

def test_small_valid_pdf_import_is_idempotent(tmp_path):
    import pymupdf
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from server.sync_v2_local import build_sync_v2_local_router
    s=LibraryStore(tmp_path)
    app=FastAPI();app.include_router(build_sync_v2_local_router(s,tmp_path,lambda:[]))
    c=TestClient(app)
    pdf=pymupdf.open();pdf.new_page().insert_text((50,50),"Short valid fixture");raw=pdf.tobytes();pdf.close()
    global_id=rid();h=hashlib.sha256(raw).hexdigest()
    args={"files":{"file":("small.pdf",raw,"application/pdf")},"data":{"expected_hash":h}}
    a=c.post("/api/sync/v2/local/import/"+global_id,**args)
    b=c.post("/api/sync/v2/local/import/"+global_id,**args)
    assert a.status_code==200 and a.json()==b.json()
    assert len(s.list())==1
    assert c.get("/api/sync/v2/local/chunk/"+a.json()["id"]+"?part=0").content==raw
    assert c.get("/api/sync/v2/local/chunk/"+a.json()["id"]+"?part=1").status_code==416
    assert c.post("/api/sync/v2/local/import/"+rid(),files=args["files"],data={"expected_hash":"0"*64}).status_code==400

def test_ice_config_only_for_authorized_devices(tmp_path,monkeypatch):
    import base64
    monkeypatch.setenv("PAPEREAD_SYNC_STUN_URLS","stun:relay.example:3478,https://not-stun.example/path")
    monkeypatch.setenv("PAPEREAD_SYNC_TURN_URLS","turn:relay.example:3478?transport=udp")
    turn_secret=secret()
    monkeypatch.setenv("PAPEREAD_SYNC_TURN_SECRET",turn_secret)
    cloud=Relay(tmp_path/"cloud");admin=Device(cloud,rid());admin.create()
    peer,_=admin.invite()
    config=peer.call("GET","/ice")[1]
    assert config["iceServers"][0]["urls"]==["stun:relay.example:3478"]
    turn=config["iceServers"][1]
    assert turn["username"].split(":")[1]!=peer.id and admin.g not in turn["username"]
    assert int(turn["username"].split(":")[0])==config["expiresAt"]//1000
    assert 590 <= int(turn["username"].split(":")[0])-int(time.time()) <= 601
    assert turn["credential"]==base64.b64encode(hmac.new(turn_secret.encode(),turn["username"].encode(),hashlib.sha1).digest()).decode("ascii")
    assert turn_secret not in json.dumps(config)
    with pytest.raises(SyncError):Device(cloud,admin.g,peer.id,secret()).call("GET","/ice")
    lan=Relay(tmp_path/"lan",lan=True);dev=Device(lan,rid());dev.create()
    assert dev.call("GET","/ice")[1]["iceServers"]==[]
