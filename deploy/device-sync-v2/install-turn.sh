#!/usr/bin/env bash
set -euo pipefail
# Independent coturn service. Does not edit existing nginx/feedback/service files.
src="$(cd "$(dirname "$0")" && pwd)"
conf=/etc/paperead/coturn.conf
secret=/etc/paperead/turn-secret
unit=/etc/systemd/system/paperead-turn.service
test -x /usr/bin/turnserver
! systemctl is-active --quiet coturn.service
! ss -ltn | grep -q ':3478 '
! ss -lun | grep -q ':3478 '
test ! -e "$conf"; test ! -e "$unit"; test ! -e "$secret"
getent passwd paperead-turn >/dev/null || useradd --system --no-create-home --shell /sbin/nologin paperead-turn
install -d -m 0755 /etc/paperead
umask 077
python3 - <<'PY'
from pathlib import Path
import secrets, subprocess, socket, ipaddress, os
public=socket.gethostbyname("paperead.cn")
route=subprocess.check_output(["ip","-4","route","show","default"]).decode().split()
private=route[route.index("src")+1]
assert ipaddress.ip_address(public).is_global and ipaddress.ip_address(private).is_private, "Unexpected public/private address mapping"
key=secrets.token_hex(32)
p=Path("/etc/paperead/turn-secret")
with p.open("x") as f: f.write(key+"\n")
conf="""listening-port=3478
listening-ip={private}
relay-ip={private}
external-ip={public}/{private}
realm=paperead.cn
server-name=paperead.cn
use-auth-secret
static-auth-secret={key}
fingerprint
stale-nonce=600
no-cli
no-tls
no-dtls
no-tcp-relay
no-multicast-peers
no-rfc5780
no-software-attribute
no-loopback-peers
min-port=49160
max-port=49191
user-quota=2
total-quota=16
max-bps=300000
bps-capacity=1000000
max-allocate-lifetime=600
channel-lifetime=300
permission-lifetime=300
log-file=stdout
simple-log
pidfile=/run/paperead-turn/turn.pid
relay-threads=1
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=224.0.0.0-255.255.255.255
""".format(private=private,public=public,key=key)
with Path("/etc/paperead/coturn.conf").open("x") as f:f.write(conf)
PY
chown root:paperead-turn "$conf"
chmod 0640 "$conf"
chmod 0600 "$secret"
install -m 0644 "$src/paperead-turn.service" "$unit"
systemctl daemon-reload
if ! systemctl enable --now paperead-turn.service; then systemctl disable --now paperead-turn.service || true; exit 1; fi
sleep 2
if ! systemctl is-active --quiet paperead-turn.service; then systemctl disable --now paperead-turn.service || true;exit 1; fi
ss -lun | grep -q ':3478 '
ss -ltn | grep -q ':3478 '
echo "Coturn running, authenticated allocations only. External reachability needs validation."
