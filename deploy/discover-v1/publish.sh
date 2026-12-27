#!/usr/bin/env bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
conf=/etc/nginx/conf.d/paperead.conf
location=/etc/nginx/paperead-discover-location.conf
limits=/etc/nginx/conf.d/paperead-discover-limits.conf
unit=paperead-discover-v1.service
test -f "$conf"
systemctl is-active --quiet "$unit"
curl -fsS --max-time 3 http://127.0.0.1:8793/health >/dev/null
! grep -q 'include /etc/nginx/paperead-discover-location.conf;' "$conf"
test ! -e "$location"
test ! -e "$limits"
backup="$conf.discover-before.$(date +%Y%m%d-%H%M%S).bak"
cp -p "$conf" "$backup"
rollback(){
  cp -p "$backup" "$conf"
  rm -f "$location" "$limits"
  nginx -t && systemctl reload nginx || true
}
trap rollback ERR
install -m 0644 "$src/paperead-discover-location.conf" "$location"
install -m 0644 "$src/paperead-discover-limits.conf" "$limits"
python3.11 - "$conf" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]);s=p.read_text()
needle='    include /etc/nginx/paperead-sync-v2-location.conf;'
assert s.count(needle)==1
p.write_text(s.replace(needle,needle+'\n    include /etc/nginx/paperead-discover-location.conf;'))
PY
nginx -t
systemctl reload nginx
for i in $(seq 1 12); do
  if curl -fsS --max-time 3 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/discover-v1/health >/dev/null 2>&1; then break; fi
  sleep 1
done
for path in /api/paperead/discover-v1/health /api/paperead/sync-v2/health /api/paperead/feedback/status /; do
  curl -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 "https://paperead.cn$path" >/dev/null
done
trap - ERR
echo "discovery enabled; previous nginx configuration preserved at $backup"
