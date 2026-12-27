#!/usr/bin/env bash
# Atomically install a preprocessed public snapshot into the existing isolated
# discovery service. This does not restart or modify the website/sync/feedback.
set -euo pipefail
stage="$(cd "$(dirname "$0")" && pwd)"
app=/opt/paperead-discover-v1/app
state=/var/lib/paperead-discover-v1
svc=paperead-discover-v1
python=/opt/paperead-discover-v1/venv/bin/python
db="$stage/public-notes-v1.sqlite3"
test -f "$db"
test -f "$state/notes/catalog.json"
test -s "$stage/public_discovery.py"
test -s "$stage/public_note_snapshot.py"
test -s "$stage/notes_import.py"
(cd "$stage" && sha256sum -c SHA256SUMS)
"$python" - "$db" <<'PY'
import sqlite3,sys,pathlib
p=pathlib.Path(sys.argv[1])
with sqlite3.connect(p.absolute().as_uri()+"?mode=ro&immutable=1",uri=True) as c:
    m=dict(c.execute("select key,value from meta"))
    assert m["schema"]=="1" and m["license"]=="CC BY-NC-SA 4.0"
    assert c.execute("pragma quick_check").fetchone()[0]=="ok"
    count=int(m["count"])
    assert 10000<=count<=35000 and int(m["descriptions"])==count
    assert c.execute("select count(*) from notes").fetchone()[0]==count
    print("Snapshot verified:",count,"Chinese descriptions:",m["chinese_descriptions"])
PY
"$python" -m py_compile "$stage/public_discovery.py" "$stage/public_note_snapshot.py" "$stage/notes_import.py"
stamp="$(date +%Y%m%d-%H%M%S)-$$"
backup="/opt/paperead-discover-v1/snapshot-backup-$stamp"
mkdir -m 0700 "$backup"
cp -a "$app/server/public_discovery.py" "$backup/public_discovery.py"
cp -a "$app/paperead/notes_import.py" "$backup/notes_import.py"
if test -f "$app/server/public_note_snapshot.py"; then cp -a "$app/server/public_note_snapshot.py" "$backup/public_note_snapshot.py"; fi
if test -f "$state/public-notes-v1.sqlite3"; then ln "$state/public-notes-v1.sqlite3" "$state/.public-notes-backup-$stamp.sqlite3"; fi
uid="$(stat -c '%u' "$state/notes/catalog.json")"
gid="$(stat -c '%g' "$state/notes/catalog.json")"
# Prepare a fully verified replacement before touching the active service.
install -m 0600 -o "$uid" -g "$gid" "$db" "$state/.public-notes-stage-$stamp.sqlite3"
rollback() {
    echo "Rolling back discovery snapshot/code only" >&2
    cp -a "$backup/public_discovery.py" "$app/server/public_discovery.py"
    cp -a "$backup/notes_import.py" "$app/paperead/notes_import.py"
    if test -f "$backup/public_note_snapshot.py"; then cp -a "$backup/public_note_snapshot.py" "$app/server/public_note_snapshot.py"; fi
    if test -f "$state/.public-notes-backup-$stamp.sqlite3"; then
        mv -f "$state/.public-notes-backup-$stamp.sqlite3" "$state/public-notes-v1.sqlite3"
    else
        mv -f "$state/public-notes-v1.sqlite3" "$state/.public-notes-rejected-$stamp.sqlite3" || true
    fi
    systemctl restart "$svc"
}
trap rollback ERR
install -m 0644 "$stage/public_discovery.py" "$app/server/public_discovery.py"
install -m 0644 "$stage/public_note_snapshot.py" "$app/server/public_note_snapshot.py"
install -m 0644 "$stage/notes_import.py" "$app/paperead/notes_import.py"
mv -f "$state/.public-notes-stage-$stamp.sqlite3" "$state/public-notes-v1.sqlite3"
systemctl restart "$svc"
ok=0
for i in $(seq 1 20); do
    if curl -fsS --max-time 2 http://127.0.0.1:8793/health >"$stage/health.json" && "$python" -c 'import json,sys;x=json.load(open(sys.argv[1]));assert x.get("snapshot_ready") and x["snapshot_count"]>10000 and x["snapshot_count"]==x["snapshot_descriptions"];print(x)' "$stage/health.json"; then ok=1;break;fi
    sleep 1
done
if test "$ok" != 1;then false;fi
trap - ERR
echo "Persistent public notes snapshot installed. Backup: $backup"
