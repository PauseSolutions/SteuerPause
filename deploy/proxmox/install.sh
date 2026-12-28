#!/usr/bin/env bash
# Läuft IM Container (wird von create-lxc.sh / update-lxc.sh hineinkopiert und gestartet).
#   install.sh install   – Erstinstallation
#   install.sh update    – neue Version aus /root/steuerpause-src.tgz einspielen (mit Backup und Rückrollen)
set -Eeuo pipefail
trap 'echo "FEHLER in Zeile $LINENO." >&2' ERR
export DEBIAN_FRONTEND=noninteractive LC_ALL=C.UTF-8 LANG=C.UTF-8
MODE="${1:-install}"
APP=/opt/steuerpause
ENVF=/etc/steuerpause/env
SRC=/root/steuerpause-src.tgz
[[ -f "$SRC" ]] || { echo "$SRC fehlt." >&2; exit 1; }

build_into() { # build_into <Verzeichnis>
  local d=$1
  rm -rf "$d"; mkdir -p "$d"; tar -xzf "$SRC" -C "$d"
  cd "$d"
  export NODE_OPTIONS=--max-old-space-size=1536   # kleine Container: Speicher begrenzen
  npm ci --no-audit --no-fund
  npm run build
  npm prune --omit=dev --no-audit --no-fund
  chown -R steuerpause:steuerpause "$d"
}

health() { for _ in $(seq 1 40); do curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }

if [[ $MODE == install ]]; then
  echo "· Pakete …"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg openssl tzdata locales build-essential python3 >/dev/null
  timedatectl set-timezone Europe/Berlin 2>/dev/null || ln -sf /usr/share/zoneinfo/Europe/Berlin /etc/localtime

  echo "· PostgreSQL 17 …"
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list
  apt-get update -qq
  apt-get install -y -qq postgresql-17 >/dev/null
  systemctl enable --now postgresql

  echo "· Node.js 22 …"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null

  id steuerpause &>/dev/null || useradd --system --create-home --home-dir /var/lib/steuerpause --shell /usr/sbin/nologin steuerpause

  echo "· Datenbank und Zugangsdaten …"
  DBPW="$(openssl rand -hex 24)"; SECRETS_KEY="$(openssl rand -base64 48 | tr -d '\n')"; ADMINPW="$(openssl rand -base64 18 | tr -d '/+=\n' | cut -c1-20)"
  su postgres -c "psql -v ON_ERROR_STOP=1 -q" <<SQL
CREATE ROLE zeit LOGIN PASSWORD '$DBPW';
CREATE DATABASE zeit OWNER zeit ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8';
SQL
  install -d -m 750 -o root -g steuerpause /etc/steuerpause
  umask 077
  cat > "$ENVF" <<EOF
NODE_ENV=production
PORT=3000
HOST=0.0.0.0
APP_TIMEZONE=Europe/Berlin
DATABASE_URL=postgres://zeit:$DBPW@127.0.0.1:5432/zeit
SECRETS_KEY=$SECRETS_KEY
ADMIN_EMAIL=${ADMIN_EMAIL:-admin@example.com}
ADMIN_PASSWORD=$ADMINPW
ADMIN_STATE=NW
TRUST_PROXY_HOPS=${TRUST_PROXY_HOPS:-1}
LOG_LEVEL=info
EOF
  chown root:steuerpause "$ENVF"; chmod 640 "$ENVF"
  cat > /root/steuerpause-zugang.txt <<EOF
Steuer-Pause – Zugang (bitte sichern und diese Datei danach löschen)
Admin-E-Mail:    ${ADMIN_EMAIL:-admin@example.com}
Start-Passwort:  $ADMINPW   (muss beim ersten Login geändert werden)
SECRETS_KEY:     $SECRETS_KEY
  → ohne diesen Schlüssel sind gespeicherte Zugangsdaten (Office 365) nach einer Wiederherstellung unbrauchbar.
Alle Einstellungen: $ENVF
EOF
  chmod 600 /root/steuerpause-zugang.txt

  cat > /etc/systemd/system/steuerpause.service <<'EOF'
[Unit]
Description=Steuer-Pause HR Portal
After=network-online.target postgresql.service
Wants=network-online.target
Requires=postgresql.service

[Service]
User=steuerpause
Group=steuerpause
WorkingDirectory=/opt/steuerpause
EnvironmentFile=/etc/steuerpause/env
ExecStartPre=/usr/bin/node server/dist/seed.js
ExecStart=/usr/bin/node server/dist/index.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/steuerpause
ProtectKernelTunables=true
ProtectControlGroups=true

[Install]
WantedBy=multi-user.target
EOF

  # tägliches Datenbank-Backup (14 Tage), Wiederherstellung: siehe deploy/proxmox/README.md
  install -d -m 700 /var/backups/steuerpause
  cat > /usr/local/sbin/steuerpause-backup <<'EOF'
#!/bin/sh
set -e
f=/var/backups/steuerpause/zeit-$(date +%Y%m%d-%H%M%S).sql.gz
su postgres -c "pg_dump -d zeit" | gzip > "$f"
chmod 600 "$f"
find /var/backups/steuerpause -name 'zeit-*.sql.gz' -mtime +14 -delete
echo "$f"
EOF
  chmod 755 /usr/local/sbin/steuerpause-backup
  cat > /etc/systemd/system/steuerpause-backup.service <<'EOF'
[Unit]
Description=Steuer-Pause Datenbank-Backup
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/steuerpause-backup
EOF
  cat > /etc/systemd/system/steuerpause-backup.timer <<'EOF'
[Unit]
Description=Tägliches Backup der Steuer-Pause-Datenbank
[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
RandomizedDelaySec=10m
[Install]
WantedBy=timers.target
EOF

  echo "· Anwendung bauen (einige Minuten) …"
  build_into "$APP"
  systemctl daemon-reload
  systemctl enable --now steuerpause-backup.timer
  systemctl enable --now steuerpause
  if health; then echo "✔ Anwendung läuft."; else echo "✘ Start fehlgeschlagen:"; journalctl -u steuerpause -n 40 --no-pager; exit 1; fi
  [[ -n "${APP_URL:-}" ]] && echo "Hinweis: App-Adresse ${APP_URL} nach dem ersten Login unter Einstellungen → Benachrichtigungen eintragen (für Links in E-Mails)."
  exit 0
fi

# ---- Update ----
[[ -d $APP ]] || { echo "Keine Installation gefunden ($APP)." >&2; exit 1; }
echo "· neue Version bauen (alte läuft weiter) …"
build_into "$APP.next"
echo "· Backup …"
/usr/local/sbin/steuerpause-backup
systemctl stop steuerpause
rm -rf "$APP.prev"; mv "$APP" "$APP.prev"; mv "$APP.next" "$APP"
systemctl start steuerpause
if health; then
  echo "✔ Aktualisiert. Die vorige Version liegt unter $APP.prev (bei Bedarf löschen)."
else
  echo "✘ Neue Version startet nicht – rolle zurück." >&2
  journalctl -u steuerpause -n 30 --no-pager >&2 || true
  systemctl stop steuerpause; rm -rf "$APP.failed"; mv "$APP" "$APP.failed"; mv "$APP.prev" "$APP"
  systemctl start steuerpause; health && echo "Alte Version läuft wieder. Fehlgeschlagene Version: $APP.failed" >&2
  exit 1
fi
