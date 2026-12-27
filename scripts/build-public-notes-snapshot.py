"""Build one immutable local public-notes cache from an authorised repository ZIP.

Never extract untrusted archive contents. Read only exact allowlisted curated
Markdown paths from the pinned, licensed Paper Notes project snapshot.
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import uuid
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server.public_note_snapshot import build_payload, valid_path, CJK, SCHEMA_VERSION

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--archive", required=True, type=Path)
    p.add_argument("--revision", required=True)
    p.add_argument("--output", required=True, type=Path)
    p.add_argument("--catalog", type=Path, default=ROOT/"notes-catalog.json")
    args = p.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.revision):
        raise SystemExit("Expected pinned 40-character revision")
    expected = sorted({r["path"] for r in json.loads(args.catalog.read_text("utf-8"))["items"] if valid_path(r["path"])})
    if not 10000 <= len(expected) <= 35000:
        raise SystemExit("Unexpected curated catalog size")
    args.output.parent.mkdir(parents=True,exist_ok=True)
    tmp = args.output.with_name(args.output.name+".building-"+uuid.uuid4().hex)
    count=chinese=descriptions=0
    total=0
    with zipfile.ZipFile(args.archive) as archive:
        prefix="paper-notes-"+args.revision+"/"
        license_text=archive.read(prefix+"LICENSE").decode("utf-8")
        if "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International" not in license_text:
            raise SystemExit("Snapshot license differs from approved public source")
        paths={x.filename: x for x in archive.infolist()}
        if len(paths)!=len(archive.infolist()):
            raise SystemExit("Snapshot duplicate path")
        missing=[p for p in expected if prefix+p not in paths]
        if missing:
            raise SystemExit(f"Snapshot missing {len(missing)} curated notes")
        sizes=[paths[prefix+p].file_size for p in expected]
        if max(sizes)>512*1024 or sum(sizes)>1024**3:
            raise SystemExit("Snapshot exceeds public-note safety limits")
        conn=sqlite3.connect(tmp)
        try:
            conn.execute("PRAGMA journal_mode=OFF")
            conn.execute("PRAGMA synchronous=OFF")
            conn.execute("PRAGMA cache_size=-8192")
            conn.execute("CREATE TABLE notes(path TEXT PRIMARY KEY,description TEXT NOT NULL,title TEXT NOT NULL,body BLOB NOT NULL,body_size INTEGER NOT NULL) WITHOUT ROWID")
            conn.execute("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
            rows=[]
            for path in expected:
                raw=archive.read(paths[prefix+path]).decode("utf-8-sig")
                description,title,body,body_size=build_payload(path,raw,args.revision)
                rows.append((path,description,title,body,body_size))
                count+=1; descriptions+=bool(description); chinese+=bool(CJK.search(description))
                total+=len(body)
                if len(rows)>=400:
                    conn.executemany("INSERT INTO notes VALUES(?,?,?,?,?)",rows);conn.commit();rows.clear()
                if count%2000==0:
                    print(f"Indexed {count}/{len(expected)}; Chinese synopsis {chinese}; compressed {total:,} bytes",flush=True)
            if rows:conn.executemany("INSERT INTO notes VALUES(?,?,?,?,?)",rows)
            metadata={"schema":str(SCHEMA_VERSION),"revision":args.revision,"count":str(count),
                      "descriptions":str(descriptions),"chinese_descriptions":str(chinese),
                      "license":"CC BY-NC-SA 4.0","source":"https://github.com/M0rtzz/paper-notes"}
            conn.executemany("INSERT INTO meta VALUES(?,?)",metadata.items())
            conn.commit()
            if conn.execute("PRAGMA quick_check").fetchone()[0]!="ok" or conn.execute("SELECT count(*) FROM notes").fetchone()[0]!=len(expected):
                raise RuntimeError("Snapshot failed integrity check")
        finally:conn.close()
    os.replace(tmp,args.output)
    h=hashlib.sha256()
    with args.output.open("rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):h.update(block)
    print(json.dumps({"count":count,"descriptions":descriptions,"chinese":chinese,"bytes":args.output.stat().st_size,"sha256":h.hexdigest()},ensure_ascii=False),flush=True)
if __name__=="__main__":main()
