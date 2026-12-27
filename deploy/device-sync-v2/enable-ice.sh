#!/usr/bin/env bash
set -euo pipefail
# Run only after an external connectivity probe has succeeded. "turn" additionally
# requires the restricted UDP relay port range to be reachable.
mode="${1:-off}"
conf=/etc/paperead/sync-ice.env
test -f "$conf"
case "$mode" in off|stun|turn) ;; *) echo "Expected off, stun, or turn";exit 2;; esac
umask 077
tmp="$(mktemp /etc/paperead/sync-ice.env.XXXXXX)"
backup="$conf.before-$(date +%Y%m%d-%H%M%S)"
cp -p "$conf" "$backup"
if [[ "$mode" != off ]]; then
  systemctl is-active --quiet paperead-turn.service
  printf 'PAPEREAD_SYNC_STUN_URLS=stun:paperead.cn:3478\n' >>"$tmp"
fi
if [[ "$mode" == turn ]]; then
  read -r secret </etc/paperead/turn-secret
  [[ "$secret" =~ ^[0-9a-f]{64}$ ]]
  printf 'PAPEREAD_SYNC_TURN_URLS=turn:paperead.cn:3478?transport=udp,turn:paperead.cn:3478?transport=tcp\nPAPEREAD_SYNC_TURN_SECRET=%s\n' "$secret" >>"$tmp"
  unset secret
fi
mv "$tmp" "$conf"
chmod 0600 "$conf"
rollback(){ cp -p "$backup" "$conf";systemctl restart paperead-sync-v2.service || true; }
trap rollback ERR
systemctl restart paperead-sync-v2.service
for i in $(seq 1 12); do if curl -fsS --max-time 3 http://127.0.0.1:8792/health >/dev/null 2>&1; then break;fi;sleep 1;done
curl -fsS --max-time 5 http://127.0.0.1:8792/health
echo "ICE announcement mode: $mode"
trap - ERR
