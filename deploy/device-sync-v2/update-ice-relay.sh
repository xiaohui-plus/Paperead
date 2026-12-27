#!/usr/bin/env bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
app=/opt/paperead-sync-v2/device_sync_v2.py
test -f "$app"
systemctl is-active --quiet paperead-sync-v2.service
python3 -m py_compile "$src/device_sync_v2.py"
install -d -m 0755 /etc/systemd/system/paperead-sync-v2.service.d
if [[ ! -e /etc/paperead/sync-ice.env ]]; then
  install -m 0600 /dev/null /etc/paperead/sync-ice.env
fi
cat > /etc/systemd/system/paperead-sync-v2.service.d/ice.conf <<'UNIT'
[Service]
EnvironmentFile=-/etc/paperead/sync-ice.env
UNIT
backup="$app.before-ice.$(date +%Y%m%d-%H%M%S).bak"
cp -p "$app" "$backup"
install -m 0644 "$src/device_sync_v2.py" "$app"
systemctl daemon-reload
rollback(){ cp -p "$backup" "$app"; systemctl restart paperead-sync-v2.service || true; }
trap rollback ERR
systemctl restart paperead-sync-v2.service
for i in $(seq 1 12); do
  if curl -fsS --max-time 3 http://127.0.0.1:8792/health >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS --max-time 5 http://127.0.0.1:8792/health
curl -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/sync-v2/health
curl -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/feedback/status >/dev/null
# Unauthenticated requests must not receive any ICE configuration/credential.
code="$(curl -sS --max-time 8 --resolve paperead.cn:443:127.0.0.1 -o /dev/null -w "%{http_code}" https://paperead.cn/api/paperead/sync-v2/ice)"
test "$code" = 401
echo 'Authenticated ICE API installed; only validated external ICE servers are advertised.'
trap - ERR
