#!/usr/bin/env bash
# Steuer-Pause: Ein-Befehl-Installer für Proxmox (auf dem Proxmox-Host als root).
#
#   Installieren:   bash -c "$(curl -fsSL https://raw.githubusercontent.com/PauseSolutions/SteuerPause/main/deploy/proxmox/setup.sh)"
#   Aktualisieren:  UPDATE=210 bash -c "$(curl -fsSL …/setup.sh)"        (210 = Container-ID)
#
# Ist das Repo privat, wird nach einem GitHub-Token (nur Lesen) gefragt; alternativ GH_TOKEN=… vorgeben.
# Das Token wird nirgends gespeichert.
set -Eeuo pipefail
REPO="${REPO:-PauseSolutions/SteuerPause}"; BRANCH="${BRANCH:-main}"; DEST="${DEST:-/root/steuerpause}"
[[ $EUID -eq 0 ]] || { echo "Bitte als root auf dem Proxmox-Host ausführen." >&2; exit 1; }
command -v pct >/dev/null || { echo "pct nicht gefunden – das muss auf dem Proxmox-Host laufen, nicht in einem Container." >&2; exit 1; }
command -v curl >/dev/null || apt-get install -y -qq curl >/dev/null

fetch() { # fetch [token]
  local auth=(); [[ -n "${1:-}" ]] && auth=(-H "Authorization: Bearer $1")
  curl -fsSL "${auth[@]}" -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/tarball/$BRANCH" -o /tmp/steuerpause.tgz
}
echo "→ Quelltext von GitHub laden …"
if ! fetch "${GH_TOKEN:-}" 2>/dev/null; then
  if [[ -z "${GH_TOKEN:-}" ]]; then
    echo "Das Repository ist nicht öffentlich. GitHub-Token mit Lesezugriff auf $REPO eingeben (Eingabe bleibt unsichtbar):"
    read -rsp "Token: " GH_TOKEN </dev/tty; echo
  fi
  fetch "$GH_TOKEN" || { echo "Download fehlgeschlagen (Token/Rechte prüfen)." >&2; exit 1; }
fi
unset GH_TOKEN
rm -rf "$DEST"; mkdir -p "$DEST"; tar -xzf /tmp/steuerpause.tgz -C "$DEST" --strip-components=1; rm -f /tmp/steuerpause.tgz

cd "$DEST"
if [[ -n "${UPDATE:-}" ]]; then exec bash deploy/proxmox/update-lxc.sh "$UPDATE"; fi
exec bash deploy/proxmox/create-lxc.sh
