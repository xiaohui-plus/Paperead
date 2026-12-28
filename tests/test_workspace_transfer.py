from copy import deepcopy

import pytest

from server.research.workspace_manifest import ManifestConflict, WorkspaceManifestStore
from server.research.workspace_transfer import WorkspaceTransfer, validate_payload


@pytest.fixture
def devices(tmp_path):
    root_a, root_b = tmp_path / "source", tmp_path / "receiver"
    root_a.mkdir(); root_b.mkdir()
    a = WorkspaceManifestStore(tmp_path / "a.db")
    b = WorkspaceManifestStore(tmp_path / "b.db")
    wa = a.bind("a", root_a)["workspace_id"]
    wb = b.bind("b", root_b)["workspace_id"]
    return a, b, root_a, root_b, wa, wb


def test_two_device_transfer_conflicts_and_replay(devices):
    a,b,ra,rb,wa,wb = devices
    (ra/"notes").mkdir()
    (ra/"notes/paper.md").write_text("original")
    (ra/"new.md").write_text("file two")
    (rb/"notes").mkdir()
    (rb/"notes/paper.md").write_text("recipient edited")
    sender, receiver = WorkspaceTransfer(a), WorkspaceTransfer(b)
    payload = sender.export("a", ra, wa, 0, ["notes/paper.md", "new.md"], [])
    preview = receiver.receive("b", rb, wb, 0, payload)
    assert [e["status"] for e in preview["entries"]] == ["conflict_copy", "new"]
    assert not (rb/"new.md").exists() and not (rb/preview["entries"][0]["target"]).exists()
    result = receiver.receive("b", rb, wb, 0, payload, apply=True)
    assert result["cursor"] == 2
    target = rb / result["entries"][0]["target"]
    assert target.read_text() == "original"
    assert (rb/"notes/paper.md").read_text() == "recipient edited"
    assert (rb/"new.md").read_text() == "file two"
    assert receiver.receive("b", rb, wb, 2, payload, apply=True)["entries"][0]["status"] == "already_received"
    changed = deepcopy(payload)
    changed["entries"][0]["path"] = "different.md"
    with pytest.raises(ManifestConflict):
        receiver.receive("b", rb, wb, 2, changed, apply=True)
    # New sender revision, original receiver file and prior conflict copy preserved.
    (ra/"notes/paper.md").write_text("revision 2")
    updated = sender.export("a", ra, wa, 2, ["notes/paper.md"], [])
    result2 = receiver.receive("b", rb, wb, 2, updated, apply=True)
    assert (rb/result2["entries"][0]["target"]).read_text() == "revision 2"
    assert target.read_text() == "original"
    assert receiver.receive("b", rb, wb, 3, payload, apply=True)["entries"][0]["status"] == "already_received"


def test_explicit_remote_tombstone_never_deletes_physical_files(devices):
    a,b,ra,rb,wa,wb = devices
    (ra/"paper.md").write_text("source")
    sender,receiver=WorkspaceTransfer(a), WorkspaceTransfer(b)
    data=sender.export("a",ra,wa,0,["paper.md"],[])
    entry=data["entries"][0]
    receiver.receive("b",rb,wb,0,data,apply=True)
    a.tombstone("a",ra,wa,1,entry["file_id"],entry["revision"])
    tomb=sender.export("a",ra,wa,2,[],[entry["file_id"]])
    assert tomb["entries"][0]["content"] is None
    received=receiver.receive("b",rb,wb,1,tomb,apply=True)
    assert received["cursor"]==2 and (rb/"paper.md").read_text()=="source"
    assert b.changes("b",rb,wb,1)["changes"][0]["deleted"]
    assert receiver.receive("b",rb,wb,2,data,apply=True)["entries"][0]["status"]=="already_received"


def test_tombstone_keeps_a_recipient_edit(devices):
    a,b,ra,rb,wa,wb = devices
    (ra/"paper.md").write_text("source")
    sender,receiver=WorkspaceTransfer(a), WorkspaceTransfer(b)
    data=sender.export("a",ra,wa,0,["paper.md"],[])
    receiver.receive("b",rb,wb,0,data,apply=True)
    (rb/"paper.md").write_text("receiver changed")
    entry=data["entries"][0]
    a.tombstone("a",ra,wa,1,entry["file_id"],entry["revision"])
    tomb=sender.export("a",ra,wa,2,[],[entry["file_id"]])
    received=receiver.receive("b",rb,wb,1,tomb,apply=True)
    assert received["entries"][0]["status"]=="tombstone_local_kept"
    assert received["cursor"]==1 and (rb/"paper.md").read_text()=="receiver changed"


def test_tamper_path_and_invalid_content_rejected_before_write(devices):
    a,b,ra,rb,wa,wb=devices
    (ra/"paper.md").write_text("source")
    sender,receiver=WorkspaceTransfer(a),WorkspaceTransfer(b)
    data=sender.export("a",ra,wa,0,["paper.md"],[])
    for patch in ({"path":"../workspace-escape"},{"sha256":"f"*64},{"content":"AAAA"},
                  {"size":13*1024*1024},{"path":".env"},{"path":"run.exe"}):
        edited=deepcopy(data); edited["entries"][0].update(patch)
        with pytest.raises(ValueError):
            receiver.receive("b",rb,wb,0,edited,apply=True)
        assert list(rb.iterdir())==[]
    with pytest.raises(ManifestConflict):
        receiver.receive("b",rb,wb,1,data,apply=True)
    assert receiver.receive("b",rb,wb,0,data,apply=True)["cursor"]==1


def test_nested_directories_created_only_on_confirmation(devices):
    a,b,ra,rb,wa,wb=devices
    (ra/"a/b").mkdir(parents=True)
    (ra/"a/b/paper.md").write_text("nested")
    data=WorkspaceTransfer(a).export("a",ra,wa,0,["a/b/paper.md"],[])
    receiver=WorkspaceTransfer(b)
    receiver.receive("b",rb,wb,0,data)
    assert list(rb.iterdir())==[]
    receiver.receive("b",rb,wb,0,data,apply=True)
    assert (rb/"a/b/paper.md").read_text()=="nested"


def test_local_api_actual_router(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from server.research.store import ResearchStore
    from server.research.api import build_router
    store=ResearchStore(tmp_path/"store")
    ra,rb=tmp_path/"a",tmp_path/"b"
    ra.mkdir(); rb.mkdir(); (ra/"selected.md").write_text("selected")
    (ra/"unselected.md").write_text("excluded")
    a,b=[store.create_project("research",name,root_path=str(root))["id"] for name,root in (("A",ra),("B",rb))]
    app=FastAPI(); app.include_router(build_router(store))
    headers={"X-Paperead-Local-Action":"workspace-manifest","Sec-Fetch-Site":"same-origin"}
    with TestClient(app) as client:
        url=lambda pid: f"/api/research/projects/{pid}/workspace-manifest"
        def post(pid,route,body):
            return client.post(url(pid)+route,json=body,headers=headers)
        wa=post(a,"/bind",{"confirmed":True}).json()
        wb=post(b,"/bind",{"confirmed":True}).json()
        assert post(a,"/transfer/export",wa|{"paths":["selected.md"]}).status_code==400
        req=post(a,"/transfer/export",wa|{"paths":["selected.md"],"confirmed":True})
        assert req.status_code==200
        data=req.json()
        assert [e["path"] for e in data["entries"]]==["selected.md"]
        body=wb|{"payload":data}
        assert post(b,"/transfer/import",body).status_code==400
        assert post(b,"/transfer/preview",body).json()["entries"][0]["status"]=="new"
        assert list(rb.iterdir())==[]
        assert post(b,"/transfer/import",body|{"confirmed":True}).json()["applied"]
        assert (rb/"selected.md").read_text()=="selected"
        assert not (rb/"unselected.md").exists()


def test_non_allowlisted_source_and_reparse_destination(devices):
    a,b,ra,rb,wa,wb=devices
    (ra/"run.exe").write_bytes(b"not really executable")
    with pytest.raises(ValueError, match="file type"):
        WorkspaceTransfer(a).export("a",ra,wa,0,["run.exe"],[])
    assert a.changes("a",ra,wa)["cursor"] == 0
    (ra/"paper.md").write_text("source")
    outside=rb.parent/"outside.md"
    outside.write_text("untouched")
    try:
        (rb/"paper.md").symlink_to(outside)
    except OSError:
        pytest.skip("symlinks unavailable")
    data=WorkspaceTransfer(a).export("a",ra,wa,0,["paper.md"],[])
    with pytest.raises(ValueError, match="symlink"):
        WorkspaceTransfer(b).receive("b",rb,wb,0,data,apply=True)
    assert outside.read_text()=="untouched"
