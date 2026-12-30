# Steuer-Pause lokal auf Proxmox (LXC)

```
Internet / Büro-Netz ──► Reverse Proxy ──► LXC-Container "steuerpause"
                         (TLS, Domain)      ├─ Steuer-Pause (Node 22, Port 3000)
                                            └─ PostgreSQL 17 (nur localhost)
```

Alles läuft im eigenen Container: keine Cloud, keine Docker-Registry. Der Reverse Proxy (Nginx Proxy Manager, Caddy, Traefik, nginx …) steht davor und macht HTTPS.

## 1. Container anlegen und installieren
Ein Befehl auf dem **Proxmox-Host** als root (Internet nötig für Debian-Vorlage, PostgreSQL und npm). Bei privatem Repo fragt er nach einem GitHub-Token (nur Lesen, wird nicht gespeichert):

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/PauseSolutions/SteuerPause/main/deploy/proxmox/setup.sh)"
```
Aktualisieren genauso mit `UPDATE=<CTID>` davor. Manuell geht es auch:

```bash
git clone <repo-url> /root/steuerpause && cd /root/steuerpause
bash deploy/proxmox/create-lxc.sh
```
Das Skript fragt Container-ID, IP/DHCP, Speicher und die öffentliche Adresse ab (Vorgabewerte in Klammern; alles auch per Umgebungsvariable, z. B. `CTID=210 CT_IP=192.168.10.50/24 CT_GW=192.168.10.1 APP_URL=https://portal.example.de bash deploy/proxmox/create-lxc.sh`).
Es legt einen **unprivilegierten** Debian-12-Container an (Standard: 2 Kerne, 2 GB RAM + 1 GB Swap, 12 GB Platte; die 2 GB braucht nur das Bauen), installiert PostgreSQL 17 und Node 22, baut die Anwendung und startet sie als systemd-Dienst `steuerpause`.

Am Ende steht die Adresse `http://<Container-IP>:3000` da. Das generierte Admin-Start-Passwort und der `SECRETS_KEY`:
```bash
pct exec <CTID> -- cat /root/steuerpause-zugang.txt     # sichern, danach im Container löschen
```
Beim ersten Login muss das Passwort geändert werden.

## 2. Reverse Proxy einrichten
Der Proxy leitet auf `http://<Container-IP>:3000`. **Wichtig:**
- Den ursprünglichen `Host` (bzw. `X-Forwarded-Host`) **unverändert durchreichen** – die App lehnt schreibende Anfragen ab, deren `Origin` nicht zum Host passt (CSRF-Schutz). Schreibt der Proxy den Host auf die interne IP um, kommt beim Speichern „403 Anfrage von fremder Herkunft“.
- `X-Forwarded-For` setzen (Login-Begrenzung je Client-IP). In der App steht `TRUST_PROXY_HOPS=1` (genau ein Proxy davor). Mit zwei Proxys hintereinander `2` in `/etc/steuerpause/env` setzen und `systemctl restart steuerpause`.
- Große Uploads sind nicht nötig; Standardlimits reichen.

**Caddy**
```
portal.example.de {
    reverse_proxy 192.168.10.50:3000
}
```
**nginx**
```nginx
server {
    listen 443 ssl http2;
    server_name portal.example.de;
    # ssl_certificate … / ssl_certificate_key …
    location / {
        proxy_pass http://192.168.10.50:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
**Nginx Proxy Manager**: Proxy Host → Forward Hostname/IP = Container-IP, Port 3000, Scheme http, „Websockets Support“ egal, SSL-Reiter: Zertifikat + „Force SSL“ + „HTTP/2“. Keine eigenen Advanced-Einstellungen nötig.
**Traefik**: Router auf Host(`portal.example.de`), Service `http://192.168.10.50:3000`.

Danach in der App (als Admin) unter **Einstellungen → Benachrichtigungen** die App-Adresse `https://portal.example.de` eintragen – sie wird für Links in E-Mails (Passwort zurücksetzen, Aktivierung) verwendet.

**Netzwerk absichern (empfohlen):** Port 3000 des Containers nur vom Reverse Proxy erreichbar machen (Proxmox-Firewall am Container: Eingehend ACCEPT TCP 3000 von der Proxy-IP, sonst DROP). PostgreSQL lauscht ohnehin nur auf localhost.

Ausgehend braucht der Container (je nach Nutzung): `gesetze-im-internet.de` (Gebührentabellen), `graph.microsoft.com` und `login.microsoftonline.com` (Office 365 / E-Mail).

## 3. Betrieb
| Aufgabe | Befehl |
|---|---|
| Status / Logs | `pct exec <CTID> -- systemctl status steuerpause` · `pct exec <CTID> -- journalctl -u steuerpause -f` |
| Einstellungen | `/etc/steuerpause/env` im Container, danach `systemctl restart steuerpause` |
| Aktualisieren | Ein-Befehl-Installer mit `UPDATE=<CTID>` (siehe oben) oder auf dem Host: `cd /root/steuerpause && git pull && bash deploy/proxmox/update-lxc.sh <CTID>` – baut neben der laufenden Version, macht ein DB-Backup, wechselt um und **rollt automatisch zurück**, wenn die neue Version nicht startet |
| Backup jetzt | `pct exec <CTID> -- /usr/local/sbin/steuerpause-backup` |

**Backups:** Täglich 02:30 Uhr nach `/var/backups/steuerpause/` (14 Tage, nur Datenbank). Zusätzlich den ganzen Container über Proxmox sichern (Datacenter → Backup, Modus „Snapshot“) – das enthält auch `/etc/steuerpause/env` mit dem `SECRETS_KEY` und die archivierten Rechnungs-PDFs (liegen in der Datenbank). Ein Backup ohne `SECRETS_KEY` kann die gespeicherten Office-365-Zugangsdaten nicht mehr entschlüsseln.

**Wiederherstellen** (neuer leerer Container, gleiche Version installiert):
```bash
systemctl stop steuerpause
su postgres -c "dropdb zeit && createdb -O zeit -T template0 -E UTF8 --lc-collate=C.UTF-8 --lc-ctype=C.UTF-8 zeit"
gunzip -c zeit-YYYYMMDD-HHMMSS.sql.gz | su postgres -c "psql -d zeit"
# SECRETS_KEY in /etc/steuerpause/env auf den alten Wert setzen
systemctl start steuerpause
```

## Daten von einer anderen Installation übernehmen (z. B. beta.steuer-pause.de)

In der **alten** Installation unter *Einstellungen → Export / Import* die Bereiche wählen und „Export herunterladen“ klicken
(Personen, Zugänge, Stammdaten, Office 365). Enthält die Datei Zugänge oder Office 365, wird sie mit einem selbst gewählten Passwort verschlüsselt –
**dieses Passwort gut aufbewahren**, es wird nirgends gespeichert.

In der **neuen** Installation (als Administrator) unter *Einstellungen → Export / Import* die Datei wählen, Passwort eingeben, Bereiche auswählen,
„Vorschau“ ansehen und dann „Jetzt importieren“. Der Import ist alles-oder-nichts (bei einem Fehler bleibt die Datenbank unverändert).

- *Vorhandenes behalten* ergänzt nur Fehlendes; *ersetzen* überschreibt Einträge mit gleicher E-Mail / Mandantennummer / gleichem Namen.
- **Personen** ohne den Bereich *Zugänge* bekommen kein Passwort und müssen über „Passwort vergessen“ / Aktivierungs-Mail freigeschaltet werden.
- **Office 365**: Zugangsdaten werden übernommen, der Kalenderabgleich bleibt **aus** (sonst gäbe es doppelte Termine, solange die alte Installation noch läuft) – unter *Office 365* testen und einschalten.
- Nicht enthalten: Zeiteinträge, Abwesenheiten, Rechnungen, Aufgaben-Boards. Für ein vollständiges Abbild die Datenbank sichern und zurückspielen (siehe Backup oben).

## DATEV anbinden

*Einstellungen → DATEV*: Adresse von DATEVconnect (z. B. `http://datev-server:58454/datev/api`), Benutzer und Passwort eintragen, „Verbindung testen“ zeigt Anzahl, erkanntes Zuständigen-Feld und die Rohdaten; Der Abgleich läuft stündlich automatisch; „Jetzt abgleichen“ startet ihn sofort. Betreuer und Zugriff kommen aus den Zuständigkeiten in DATEV (siehe unten). Dort steht auch der Mitarbeiter-Abgleich (welche DATEV-Mitarbeiter haben keinen Benutzer).

### Mandanten und Zugriff: alles aus DATEV

Ist die DATEV-Anbindung aktiv, sind Mandanten im Portal **nur lesbar**: Nummer, Name, Status, Betreuer und Zugriff kommen ausschließlich aus DATEV (stündlicher Abgleich, oder „Jetzt abgleichen“). Anlegen, Ändern, Löschen und Testdaten sind dann gesperrt – das gilt auch per API. Nur die Leistungen je Mandant (Zeiterfassung) pflegst du weiter hier.

Wer in DATEV für einen Mandanten zuständig ist (`/master-data/v1/clients/{id}/responsibilities`, Pfad unter *DATEV → Erweitert* änderbar), ist sein Betreuer und darf ihn sehen. Mit aktiver DATEV-Anbindung müssen Mitarbeiter (die Teamleitung sieht alle) dafür mit einem DATEV-Mitarbeiter verknüpft sein (*DATEV → Mitarbeiter-Abgleich*) – **wer nicht verknüpft ist, sieht gar keine Mandanten** (auch nicht „Intern“) und kann keine Zeiten buchen. Verknüpfte Mitarbeiter sehen **alle** Mandanten, die eigenen (in DATEV zuständig) stehen zuerst. Welche Mandanten eine Rolle (Chef / MA) **nicht** sehen darf, steht unter *Einstellungen → Rechte → Gesperrte Mandanten je Rolle*: dort kann man keine Zeit buchen, keine Rechnung erstellen und keine vorhandene Rechnung (auch Dokumente und Mahnungen) ansehen. DATEVconnect liefert nur die Zuständigkeit je Mandant, keine Mandantenberechtigungen. „Verbindung testen“ prüft eine Stichprobe von 40 Mandanten und zeigt, ob DATEV Zuständigkeiten liefert. Vor dem Aktivieren der Anbindung prüfen, dass der Test Zuständige findet und alle Kollegen verknüpft sind – sonst sehen Mitarbeiter keine Mandanten.
