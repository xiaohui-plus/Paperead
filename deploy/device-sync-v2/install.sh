#!/usr/bin/env bash
set -euo pipefail
# Install a new independent service only; never replace a pre-existing deployment.
src="$(cd "$(dirname "$0")" && pwd)"
conf=/etc/nginx/conf.d/paperead.conf
location=/etc/nginx/paperead-sync-v2-location.conf
unit=/etc/systemd/system/paperead-sync-v2.service
app=/opt/paperead-sync-v2
test -f "$conf"
if [[ -e "$unit" ]]; then
  cmp -s "$unit" "$src/paperead-sync-v2.service"
  ! systemctl is-active --quiet paperead-sync-v2.service
fi
if [[ -e "$location" ]]; then cmp -s "$location" "$src/paperead-sync-v2-location.conf"; fi
! grep -q 'include /etc/nginx/paperead-sync-v2-location.conf;' "$conf"
if [[ -e "$app" ]]; then
  test -f "$app/device_sync_v2.py"
  grep -q 'Paperead v2 opaque, authenticated mailbox' "$app/device_sync_v2.py"
fi
! ss -ltn | grep -q ':8792 '
grep -q 'include /etc/nginx/paperead-feedback-location.conf;' "$conf"
backup="$conf.sync-v2-before.$(date +%Y%m%d-%H%M%S).bak"
cp -p "$conf" "$backup"
changed=0
rollback(){
  if [[ "$changed" = 1 ]]; then
    cp -p "$backup" "$conf"
    nginx -t && systemctl reload nginx || true
  fi
  systemctl disable --now paperead-sync-v2.service >/dev/null 2>&1 || true
}
trap rollback ERR
install -d -m 0755 "$app"
install -m 0644 "$src/device_sync_v2.py" "$app/device_sync_v2.py"
python3 -m py_compile "$app/device_sync_v2.py"
install -m 0644 "$src/paperead-sync-v2.service" "$unit"
install -m 0644 "$src/paperead-sync-v2-location.conf" "$location"
python3 - "$conf" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]);s=p.read_text()
needle='    include /etc/nginx/paperead-feedback-location.conf;'
assert s.count(needle)==1
p.write_text(s.replace(needle,needle+'\n    include /etc/nginx/paperead-sync-v2-location.conf;'))
PY
changed=1
nginx -t
systemctl daemon-reload
systemctl enable --now paperead-sync-v2.service
for i in $(seq 1 15); do
  if curl -fsS --max-time 2 http://127.0.0.1:8792/health >/dev/null; then break; fi
  sleep 1
done
curl -fsS --max-time 5 http://127.0.0.1:8792/health
systemctl reload nginx
# Graceful nginx reload may briefly serve old workers. Verify after they switch.
for i in $(seq 1 12); do
  if curl -fsS --max-time 4 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/sync-v2/health >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/sync-v2/health
curl -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/feedback/status >/dev/null
echo "sync v2 active, prior nginx configuration retained at $backup"
trap - ERR
