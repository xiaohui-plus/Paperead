#!/usr/bin/env bash
# For the owner to run interactively over SSH. No credential is accepted as an argument.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo 'Please run as root.' >&2; exit 1; }
path=/etc/paperead/feedback-relay.env
[ ! -e "$path" ] || { echo 'An active token file already exists. Rotate it deliberately using the server administrator procedure.' >&2; exit 2; }
[ -f /etc/systemd/system/paperead-feedback-relay.service ] || { echo 'The relay service has not been installed.' >&2; exit 2; }
printf 'Paste a NEW dedicated Gitee credential (input hidden): ' >/dev/tty
IFS= read -rs secret </dev/tty
printf '\n' >/dev/tty
if [[ ! "$secret" =~ ^[A-Za-z0-9_-]{16,200}$ ]]; then echo 'Invalid credential length or format.' >&2; unset secret; exit 3; fi
# Validate the new identity without creating an Issue or printing any upstream response.
if ! printf '%s' "$secret" | /usr/local/bin/node --input-type=module -e '
import { readFileSync } from "node:fs";
const secret=readFileSync(0,"utf8");
try { const u=new URL("https://gitee.com/api/v5/user"); u.searchParams.set("access_token",secret); const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000)}); if(r.status!==200) process.exit(1); const v=await r.json(); if(!v.login)process.exit(1); } catch { process.exit(1); }
'; then echo 'Gitee credential verification failed; credential was not saved.' >&2; unset secret; exit 4; fi
umask 077
tmp=$(mktemp /etc/paperead/.feedback-relay.XXXXXX)
trap 'rm -f -- "$tmp"; unset secret' EXIT
printf 'PAPEREAD_FEEDBACK_RELAY_TOKEN=%s\n' "$secret" >"$tmp"
unset secret
chmod 0600 "$tmp"
mv -- "$tmp" "$path"
systemctl restart paperead-feedback-relay.service
for _ in $(seq 1 20); do
 if curl --noproxy '*' -fsS --max-time 3 http://127.0.0.1:8791/api/paperead/feedback/status | python3.11 -c 'import json,sys; assert json.load(sys.stdin).get("issue_configured") is True' 2>/dev/null; then echo 'Gitee credential configured; SMTP also required. No test Issue was submitted.';exit 0;fi
 sleep 1
done
echo 'Credential saved root-only, but the relay failed to report ready. Inspect service status without printing its environment.' >&2
exit 5
