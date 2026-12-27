#!/usr/bin/env bash
set -euo pipefail
[ "$(id -u)" -eq 0 ]
path=/etc/paperead/feedback-mail.env
[ ! -e "$path" ] || { echo 'Existing SMTP configuration; deliberate rotation required.'; exit 2; }
recipient_file=/etc/paperead/feedback-recipient
[ -f "$recipient_file" ]
IFS= read -r recipient <"$recipient_file"
printf 'QQ sender address (Enter = configured recipient): ' >/dev/tty
IFS= read -r sender </dev/tty
sender=${sender:-$recipient}
[[ "$sender" =~ ^[A-Za-z0-9_.+-]+@qq\.com$ ]] || { echo 'A QQ sender address is required.'; exit 3; }
printf 'Paste QQ SMTP authorization code (hidden): ' >/dev/tty
IFS= read -rs secret </dev/tty
printf '\n' >/dev/tty
[[ "$secret" =~ ^[A-Za-z0-9]{8,128}$ ]] || { unset secret; echo 'Invalid authorization-code format.'; exit 3; }
# Verify authenticated SMTP connection only; do not send a test email.
if ! printf '%s\n%s\n' "$sender" "$secret" | /usr/bin/python3.11 -c 'import sys,smtplib,ssl
sender,secret=sys.stdin.read().splitlines()
try:
    with smtplib.SMTP_SSL("smtp.qq.com",465,timeout=15,context=ssl.create_default_context()) as c:
        c.login(sender,secret)
except Exception: sys.exit(1)
'; then unset secret; echo 'SMTP authentication failed or port unavailable; nothing saved.'; exit 4; fi
umask 077
tmp=$(mktemp /etc/paperead/.feedback-mail.XXXXXX)
trap 'rm -f -- "$tmp"; unset secret' EXIT
printf 'PAPEREAD_FEEDBACK_SMTP_USER=%s\nPAPEREAD_FEEDBACK_SMTP_PASSWORD=%s\nPAPEREAD_FEEDBACK_MAIL_TO=%s\n' "$sender" "$secret" "$recipient" >"$tmp"
unset secret
chmod 0600 "$tmp"
mv -- "$tmp" "$path"
systemctl restart paperead-feedback-relay.service
for _ in $(seq 1 20); do
 if curl --noproxy '*' -fsS --max-time 3 http://127.0.0.1:8791/api/paperead/feedback/status | python3.11 -c 'import json,sys; assert json.load(sys.stdin).get("mail_configured") is True' 2>/dev/null; then echo 'SMTP configured. No test email has been sent.'; exit 0;fi
 sleep 1
done
echo 'SMTP configuration saved but service not ready.' >&2
exit 5
