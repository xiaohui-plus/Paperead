#!/usr/bin/env bash
set -euo pipefail
stage="$(cd "$(dirname "$0")" && pwd)"
app=/opt/paperead-discover-v1/app/server
state=/var/lib/paperead-discover-v1
svc=paperead-discover-v1
python=/opt/paperead-discover-v1/venv/bin/python
(cd "$stage" && sha256sum -c SHA256SUMS)
"$python" -m py_compile "$stage/public_discovery.py" "$stage/public_note_pdf.py" "$stage/note_pdf_links.py"
"$python" - "$stage/iclr-2026-pdf-index.json" <<'PY'
import json,re,sys
x=json.load(open(sys.argv[1]))
assert 4000<=len(x)<=7000 and all(re.fullmatch(r"/paper_files/paper/2026/file/[a-f0-9]{32}-Paper-Conference\.pdf",s) for s in x.values())
assert x["3d-aware disentangled representation for compositional reinforcement learning"]=="/paper_files/paper/2026/file/696346120014b604da93b5d841ab2989-Paper-Conference.pdf"
PY
if test -f "$stage/public-note-pdf-index-v1.json"; then
    "$python" - "$stage/public-note-pdf-index-v1.json" <<'PY'
import json, os, sys
p=sys.argv[1]
assert os.stat(p).st_size <= 16 * 1024 * 1024
rows=json.load(open(p,encoding="utf-8"))
assert isinstance(rows,dict)
assert all(isinstance(v,dict) for v in rows.values())
assert all(isinstance(urls,list) and 0<len(urls)<=3 and
           all(isinstance(u,str) and u.startswith("https://") and len(u)<=2048 for u in urls)
           for papers in rows.values() for urls in papers.values())
PY
fi
stamp="$(date +%Y%m%d-%H%M%S)-$$"
backup=/opt/paperead-discover-v1/pdf-relay-backup-$stamp
mkdir -m 0700 "$backup"
for file in public_discovery.py public_note_pdf.py note_pdf_links.py; do
    if test -f "$app/$file"; then cp -a "$app/$file" "$backup/$file"; fi
done
if test -f "$state/iclr-2026-pdf-index.json"; then cp -a "$state/iclr-2026-pdf-index.json" "$backup/"; fi
if test -f "$state/public-note-pdf-index-v1.json"; then cp -a "$state/public-note-pdf-index-v1.json" "$backup/"; fi
rollback() {
    for file in public_discovery.py public_note_pdf.py note_pdf_links.py; do
        if test -f "$backup/$file"; then cp -a "$backup/$file" "$app/$file"; fi
    done
    if test -f "$backup/iclr-2026-pdf-index.json"; then cp -a "$backup/iclr-2026-pdf-index.json" "$state/"; fi
    if test -f "$stage/public-note-pdf-index-v1.json"; then
        if test -f "$backup/public-note-pdf-index-v1.json"; then
            cp -a "$backup/public-note-pdf-index-v1.json" "$state/"
        else
            rm -f "$state/public-note-pdf-index-v1.json"
        fi
    fi
    systemctl restart "$svc"
}
trap rollback ERR
uid="$(stat -c '%u' "$state/notes/catalog.json")"; gid="$(stat -c '%g' "$state/notes/catalog.json")"
for file in public_discovery.py public_note_pdf.py note_pdf_links.py; do install -m 0644 "$stage/$file" "$app/$file"; done
install -o "$uid" -g "$gid" -m 0600 "$stage/iclr-2026-pdf-index.json" "$state/iclr-2026-pdf-index.json"
if test -f "$stage/public-note-pdf-index-v1.json"; then
    install -o "$uid" -g "$gid" -m 0600 "$stage/public-note-pdf-index-v1.json" "$state/public-note-pdf-index-v1.json"
fi
systemctl restart "$svc"
ok=0
for i in $(seq 1 20); do
    if curl -fsS --max-time 2 http://127.0.0.1:8793/health | "$python" -c 'import json,sys;s=json.load(sys.stdin);assert s["snapshot_ready"] and s["snapshot_count"]==21361;print(s)'; then ok=1;break;fi
    sleep 1
done
test "$ok" = 1
code="$(curl -sS -o /dev/null -w "%{http_code}" "http://127.0.0.1:8793/notes/pdf?path=../../private.md")"; test "$code" = 400
trap - ERR
echo "PDF relay installed. Backup: $backup"
