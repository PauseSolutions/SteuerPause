#!/usr/bin/env bash
# Steuer-Pause HR Portal – LXC-Container auf Proxmox VE anlegen und die Anwendung darin installieren.
#
# AUSFÜHREN auf dem Proxmox-Host (als root), aus einem Checkout des Repos:
#     git clone <repo> /root/steuerpause && cd /root/steuerpause
#     bash deploy/proxmox/create-lxc.sh
#
# Alle Werte lassen sich per Umgebungsvariable vorgeben (dann keine Rückfragen), z. B.:
#     CTID=210 CT_HOSTNAME=steuerpause CT_IP=192.168.10.50/24 CT_GW=192.168.10.1 \
#     APP_URL=https://portal.example.de bash deploy/proxmox/create-lxc.sh
set -Eeuo pipefail
trap 'echo "FEHLER in Zeile $LINENO – Abbruch." >&2' ERR

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
[[ -f "$repo/package.json" && -d "$repo/server" ]] || { echo "Bitte aus einem Checkout des Repos starten (deploy/proxmox/create-lxc.sh)." >&2; exit 1; }
command -v pct >/dev/null || { echo "Dieses Skript muss auf dem Proxmox-Host laufen (pct nicht gefunden)." >&2; exit 1; }
[[ $EUID -eq 0 ]] || { echo "Bitte als root ausführen." >&2; exit 1; }

ask() { # ask VAR "Frage" default
  local var=$1 q=$2 def=$3
  if [[ -n "${!var:-}" ]]; then return; fi
  if [[ -t 0 && "${ASSUME_DEFAULTS:-0}" != 1 ]]; then read -rp "$q [$def]: " v || true; printf -v "$var" '%s' "${v:-$def}"; else printf -v "$var" '%s' "$def"; fi
}

nextid="$(pvesh get /cluster/nextid 2>/dev/null || echo 200)"
ask CTID "Container-ID" "$nextid"
ask CT_HOSTNAME "Hostname" "steuerpause"
ask CT_CORES "CPU-Kerne" "2"
ask CT_MEMORY "Arbeitsspeicher in MB (zum Bauen mind. 2048)" "2048"
ask CT_SWAP "Swap in MB" "1024"
ask CT_DISK "Festplatte in GB" "12"
ask CT_STORAGE "Speicher für das Container-Laufwerk" "local-lvm"
ask TEMPLATE_STORAGE "Speicher für Vorlagen" "local"
ask CT_BRIDGE "Netzwerk-Bridge" "vmbr0"
ask CT_IP "IP-Adresse (dhcp oder z. B. 192.168.10.50/24)" "dhcp"
CT_GW="${CT_GW:-}"
if [[ "$CT_IP" != dhcp ]]; then ask CT_GW "Gateway" ""; fi
CT_VLAN="${CT_VLAN:-}"
ask APP_URL "Öffentliche Adresse hinter dem Reverse Proxy (https://…, leer = später in den Einstellungen)" ""
ask ADMIN_EMAIL "E-Mail des ersten Admins" "admin@example.com"
ask TRUST_PROXY_HOPS "Anzahl Reverse Proxys vor der App (1 = ein Proxy)" "1"

pct status "$CTID" &>/dev/null && { echo "Container $CTID existiert schon. Zum Aktualisieren: bash deploy/proxmox/update-lxc.sh $CTID" >&2; exit 1; }

echo "→ Debian-12-Vorlage besorgen …"
pveam update >/dev/null
tpl="$(pveam list "$TEMPLATE_STORAGE" | awk '{print $1}' | grep -E 'debian-12-standard' | sort -V | tail -1 || true)"
if [[ -z "$tpl" ]]; then
  name="$(pveam available --section system | awk '{print $2}' | grep -E '^debian-12-standard' | sort -V | tail -1)"
  [[ -n "$name" ]] || { echo "Keine Debian-12-Vorlage gefunden." >&2; exit 1; }
  pveam download "$TEMPLATE_STORAGE" "$name"
  tpl="$TEMPLATE_STORAGE:vztmpl/$name"
fi

net="name=eth0,bridge=$CT_BRIDGE,firewall=1,ip=$CT_IP"
[[ -n "$CT_GW" ]] && net+=",gw=$CT_GW"
[[ -n "$CT_VLAN" ]] && net+=",tag=$CT_VLAN"

echo "→ Container $CTID anlegen (unprivilegiert) …"
pct create "$CTID" "$tpl" \
  --hostname "$CT_HOSTNAME" --cores "$CT_CORES" --memory "$CT_MEMORY" --swap "$CT_SWAP" \
  --rootfs "$CT_STORAGE:$CT_DISK" --net0 "$net" --unprivileged 1 --features nesting=1 \
  --onboot 1 --ostype debian --description "Steuer-Pause HR Portal" --tags steuerpause
pct start "$CTID"

echo "→ warte auf Netzwerk …"
for i in $(seq 1 60); do pct exec "$CTID" -- bash -c 'getent hosts deb.debian.org >/dev/null' 2>/dev/null && break; sleep 2; [[ $i -eq 60 ]] && { echo "Container hat kein Netzwerk/DNS (Bridge, IP, Gateway prüfen)." >&2; exit 1; }; done

echo "→ Quelltext übertragen …"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
tar -C "$repo" --anchored --exclude=./node_modules --exclude=./.git --exclude=./test-results --exclude='./*/node_modules' --exclude='./*/dist' --exclude=./server/data --exclude=./data -czf "$tmp/src.tgz" .
pct push "$CTID" "$tmp/src.tgz" /root/steuerpause-src.tgz
pct push "$CTID" "$here/install.sh" /root/steuerpause-install.sh --perms 755

echo "→ installieren (dauert einige Minuten: Pakete, PostgreSQL, Bauen) …"
pct exec "$CTID" -- env APP_URL="$APP_URL" ADMIN_EMAIL="$ADMIN_EMAIL" TRUST_PROXY_HOPS="$TRUST_PROXY_HOPS" bash /root/steuerpause-install.sh install

ip="$(pct exec "$CTID" -- hostname -I | awk '{print $1}')"
cat <<EOT

════════════════════════════════════════════════════════════════
 Steuer-Pause läuft im Container $CTID auf  http://$ip:3000
 Zugangsdaten und Schlüssel:  pct exec $CTID -- cat /root/steuerpause-zugang.txt
 (Datei notieren/in den Passwortmanager übernehmen, danach im Container löschen.)

 Nächster Schritt: Reverse Proxy auf  http://$ip:3000  zeigen lassen
 (Beispiele: deploy/proxmox/README.md). Aktualisieren: bash deploy/proxmox/update-lxc.sh $CTID
════════════════════════════════════════════════════════════════
EOT
