#!/usr/bin/env bash
# Aktualisiert die Anwendung im LXC-Container mit dem Stand dieses Checkouts (auf dem Proxmox-Host ausführen).
#   cd /root/steuerpause && git pull && bash deploy/proxmox/update-lxc.sh 210
# Vorher wird ein Datenbank-Backup erstellt; ist die neue Version nach dem Start nicht erreichbar, wird automatisch zurückgerollt.
set -Eeuo pipefail
CTID="${1:?Aufruf: update-lxc.sh <Container-ID>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; repo="$(cd "$here/../.." && pwd)"
pct status "$CTID" | grep -q running || { echo "Container $CTID läuft nicht." >&2; exit 1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
tar -C "$repo" --anchored --exclude=./node_modules --exclude=./.git --exclude=./test-results --exclude='./*/node_modules' --exclude='./*/dist' --exclude=./server/data --exclude=./data -czf "$tmp/src.tgz" .
pct push "$CTID" "$tmp/src.tgz" /root/steuerpause-src.tgz
pct push "$CTID" "$here/install.sh" /root/steuerpause-install.sh --perms 755
pct exec "$CTID" -- bash /root/steuerpause-install.sh update
