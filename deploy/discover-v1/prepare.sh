#!/usr/bin/env bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
app=/opt/paperead-discover-v1
state=/var/lib/paperead-discover-v1
test -x "$app/venv/bin/python"
if systemctl is-active --quiet paperead-discover-v1; then
  echo "Discovery service already running; use reviewed update process" >&2
  exit 1
fi
! ss -ltn | grep -q ':8793 '
install -d -m 0755 "$app/app"
cp -a "$src/app/." "$app/app/"
install -d -m 0700 "$state/notes"
if ! test -s "$state/notes/catalog.json"; then
  install -m 0600 "$src/catalog.json" "$state/notes/catalog.json"
fi
install -m 0644 "$src/paperead-discover-v1.service" /etc/systemd/system/paperead-discover-v1.service
systemctl daemon-reload
systemctl enable --now paperead-discover-v1
for i in $(seq 1 20); do
  if curl -fsS --max-time 2 http://127.0.0.1:8793/health; then exit 0; fi
  sleep 1
done
systemctl status paperead-discover-v1 --no-pager
exit 1
