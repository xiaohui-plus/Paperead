#!/bin/sh
# Legacy cgroup v1 only. Fail closed rather than running without resource caps.
set -eu
cg=$(awk -F: '$2=="memory" {print $3}' /proc/self/cgroup)
case "$cg" in
 /system.slice/paperead-pdf-worker.service|/system.slice/paperead-pdf-smoke-swap.service) ;;
 *) echo "unexpected cgroup"; exit 1 ;;
esac
root="/sys/fs/cgroup/memory$cg"
test -f "$root/memory.swappiness"
test -f "$root/memory.memsw.limit_in_bytes"
printf '1887436800\n' > "$root/memory.memsw.limit_in_bytes"
printf '60\n' > "$root/memory.swappiness"
