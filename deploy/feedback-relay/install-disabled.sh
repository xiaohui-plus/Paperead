#!/usr/bin/env bash
# First deployment, intentionally with no credential. Never run against another virtual host.
set -euo pipefail
stage=${1:?staging directory required}
conf=/etc/nginx/conf.d/paperead.conf
location=/etc/nginx/paperead-feedback-location.conf
limits=/etc/nginx/conf.d/paperead-feedback-limits.conf
unit=/etc/systemd/system/paperead-feedback-relay.service
app=/opt/paperead-feedback-relay
secret=/etc/paperead/feedback-relay.env
for f in "$location" "$limits" "$unit" "$secret"; do
  if [ -e "$f" ]; then echo "Refusing to overwrite existing relay configuration" >&2; exit 2; fi
done
[ -f "$conf" ] && [ -x /usr/local/bin/node ]
if [ -e "$app" ]; then
  # Accept only the exact inert file left by our rolled-back first installation.
  [ -d "$app" ] && [ ! -L "$app" ] && [ "$(find "$app" -mindepth 1 -maxdepth 1 | wc -l)" -eq 1 ] && [ ! -L "$app/feedback-relay.mjs" ] && cmp -s "$app/feedback-relay.mjs" "$stage/feedback-relay.mjs" || { echo 'Existing application is not the expected staged relay' >&2; exit 2; }
fi
/usr/local/bin/node --check "$stage/feedback-relay.mjs"
if ss -ltn | grep -q ':8791 '; then echo 'Port occupied' >&2; exit 2; fi
backup="${conf}.before-feedback-relay.$(date +%Y%m%d%H%M%S)"
cp -a -- "$conf" "$backup"
rollback() {
  status=$?
  trap - ERR
  echo 'Relay install failed, restoring nginx configuration' >&2
  cp -a -- "$backup" "$conf"
  systemctl disable --now paperead-feedback-relay.service >/dev/null 2>&1 || true
  rm -f -- "$location" "$limits" "$unit"
  systemctl daemon-reload || true
  nginx -t && systemctl reload nginx || true
  exit "$status"
}
trap rollback ERR
if [ ! -d "$app" ]; then mkdir -m 0755 "$app"; fi
install -m 0644 "$stage/feedback-relay.mjs" "$app/feedback-relay.mjs"
install -m 0644 "$stage/feedback-outbox.mjs" "$app/feedback-outbox.mjs"
install -m 0644 "$stage/feedback-mail.py" "$app/feedback-mail.py"
install -m 0700 "$stage/configure-mail.sh" "$app/configure-mail.sh"
install -m 0700 "$stage/configure-token.sh" "$app/configure-token.sh"
mkdir -p /etc/paperead
install -m 0644 "$stage/paperead-feedback-relay.service" "$unit"
install -m 0644 "$stage/paperead-feedback-location.conf" "$location"
install -m 0644 "$stage/paperead-feedback-limits.conf" "$limits"
python3.11 - "$conf" <<'PY'
from pathlib import Path
import re,sys
p=Path(sys.argv[1]);s=p.read_text();pattern=r'(?m)^(\s*server_name\s+paperead\.cn\s+www\.paperead\.cn\s*;\s*)$'
matches=list(re.finditer(pattern,s));assert len(matches)==2, 'unexpected vhost layout'
first=matches[0]
segment=s[first.end():matches[1].start()]
assert re.search(r'listen\s+(?:\[::\]:)?443\s+ssl',segment), 'first vhost is not HTTPS'
assert 'paperead-feedback-location.conf' not in s
s=s[:first.end()]+'\n    include /etc/nginx/paperead-feedback-location.conf;\n'+s[first.end():]
p.write_text(s)
PY
nginx -t
systemctl daemon-reload
systemctl enable --now paperead-feedback-relay.service
for i in $(seq 1 15); do
  if curl --noproxy "*" -fsS --max-time 2 http://127.0.0.1:8791/api/paperead/feedback/status >/dev/null; then break; fi
  sleep 1
done
curl --noproxy "*" -fsS --max-time 5 http://127.0.0.1:8791/api/paperead/feedback/status | python3.11 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("available") is False; print("loopback status: disabled, no credential")'
systemctl reload nginx
# Nginx reload completes asynchronously; wait for the new HTTPS workers.
for i in $(seq 1 15); do
  if curl --noproxy "*" -fsS --max-time 3 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/feedback/status >/dev/null; then break; fi
  sleep 1
done
curl --noproxy "*" -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/feedback/status | python3.11 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("available") is False; print("HTTPS status: disabled, no credential")'
trap - ERR
printf 'Installed disabled; original nginx config backed up at %s\n' "$backup"
