#!/usr/bin/env bash
set -euo pipefail
stage=${1:?staging directory required}
recipient=${2:?recipient required}
[[ "$recipient" =~ ^[0-9]+@qq\.com$ ]]
app=/opt/paperead-feedback-relay
unit=/etc/systemd/system/paperead-feedback-relay.service
[ -f "$app/feedback-relay.mjs" ] && [ -f "$unit" ]
[ -x /usr/local/bin/node ] && [ -x /usr/bin/python3.11 ]
/usr/local/bin/node --check "$stage/feedback-relay.mjs"
/usr/local/bin/node --check "$stage/feedback-outbox.mjs"
/usr/bin/python3.11 -c 'import ast,sys;ast.parse(open(sys.argv[1]).read())' "$stage/feedback-mail.py"
bash -n "$stage/configure-mail.sh"; bash -n "$stage/configure-token.sh"
# Do not change Nginx or any credential file. Preserve the old executable and service definition.
backup=$(mktemp -d /root/paperead-feedback-upgrade.XXXXXX)
cp -a "$app/feedback-relay.mjs" "$unit" "$app/configure-token.sh" "$backup/"
rollback(){
  status=$?; trap - ERR
  cp -a "$backup/feedback-relay.mjs" "$app/feedback-relay.mjs"
  cp -a "$backup/paperead-feedback-relay.service" "$unit"
  cp -a "$backup/configure-token.sh" "$app/configure-token.sh"
  systemctl daemon-reload
  systemctl restart paperead-feedback-relay.service || true
  exit "$status"
}
trap rollback ERR
install -m 0644 "$stage/feedback-relay.mjs" "$app/feedback-relay.mjs"
install -m 0644 "$stage/feedback-outbox.mjs" "$app/feedback-outbox.mjs"
install -m 0644 "$stage/feedback-mail.py" "$app/feedback-mail.py"
install -m 0700 "$stage/configure-mail.sh" "$app/configure-mail.sh"
install -m 0700 "$stage/configure-token.sh" "$app/configure-token.sh"
install -m 0644 "$stage/paperead-feedback-relay.service" "$unit"
if [ ! -e /etc/paperead/feedback-recipient ]; then
  umask 077; printf '%s\n' "$recipient" >/etc/paperead/feedback-recipient
else
  grep -Fxq "$recipient" /etc/paperead/feedback-recipient
fi
systemctl daemon-reload
systemctl restart paperead-feedback-relay.service
for _ in $(seq 1 20); do
 if curl --noproxy '*' -fsS --max-time 3 http://127.0.0.1:8791/api/paperead/feedback/status | python3.11 -c 'import json,sys; d=json.load(sys.stdin); assert "mail_configured" in d and "issue_configured" in d' 2>/dev/null; then break;fi
 sleep 1
done
curl --noproxy '*' -fsS --max-time 8 --resolve paperead.cn:443:127.0.0.1 https://paperead.cn/api/paperead/feedback/status | python3.11 -c 'import json,sys; d=json.load(sys.stdin); assert "mail_configured" in d and "issue_configured" in d; print({k:d[k] for k in ("available","mail_configured","issue_configured")})'
trap - ERR
echo "Upgrade verified; backup at $backup"
