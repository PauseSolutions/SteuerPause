# Steuer-Pause Zeit – Zeiterfassung & Urlaubsverwaltung

<img src="web/public/logo.svg" alt="Steuer-Pause" width="220">

Eigenständige Web-App für die Steuer-Pause als Alternative zu Clockodo (ohne API-/Integrations-Themen). Design in den Markenfarben (Dunkelrot `#8A100F`), Logo als Vektorgrafik eingebunden.

## Funktionen

- **Benutzer & Rollen**: nur **Chef** (alles, inkl. Verwaltung und Genehmigungen) und **MA** · Bundesland (Standard: das der Firma, einzeln überschreibbar), Eintrittsdatum, Anfangssaldo je Benutzer
- **Sollzeit-Verlauf**: Wochenstunden mit Gültigkeitsbeginn (Vertragsänderungen wirken nur ab dem Datum)
- **Mandanten & Leistungen**: Jede Zeit wird einem **Mandanten (oder „Intern“) und einer Leistung** zugeordnet (Pflicht). „Intern“ hat eigene Kategorien (Schulung, Verwaltung …), jeder Mandant 5 Standard-Leistungen – später aus dem DATEV-Sync. Das Suchfeld lädt serverseitig nach (getestet mit 800 Testmandanten, Einstellungen → Mandanten). Keine Stundensätze, keine Umsatzauswertung.
- **Zeiterfassung**: Wochen-/Tages-/Listenansicht als Kalender – Zeiten per Ziehen anlegen, per Drag & Drop verschieben, am Rand die Dauer ändern. Beim Erfassen gibt man Arbeitszeit **und** Tätigkeiten in einem Dialog an (Mandant suchen, Leistung per Klick/Ziffer, optional mehrere Tätigkeiten mit Aufteilung der Zeit, „Zuletzt verwendet“-Schnellwahl). **Pause**: Beginn und Dauer angeben – die Zeit wird dann automatisch als **zwei Einträge** (vor/nach der Pause) erfasst. Feiertage, Urlaub und gesperrte Zeiträume sind im Kalender hinterlegt; der Chef kann Zeiten anderer Benutzer ansehen/bearbeiten
- **Impressum & Datenschutz**: erreichbar ohne Anmeldung unter `/impressum` und `/datenschutz` (Links auf der Anmeldeseite und im Menü); Betreiberangaben stehen zentral in `web/src/legal.ts`, die Texte in `web/src/pages/Legal.tsx`
- **Team (Teamleitung)**: Übersicht aller Mitarbeiter als Karten; ein Klick öffnet die **persönliche Seite** mit Stammdaten & Sollzeit-Verlauf, Urlaubskonto, Krank/AU-Status, Auffälligkeiten sowie Reitern für Zeiten (je Monat), Abwesenheiten (je Jahr, mit Eintragen/Stornieren) und Überstundenkonto
- **Nachträge durch den Chef**: Unter *Abwesenheiten* oben „Eintragen für“ einen Mitarbeiter wählen – Urlaub, Krank oder Sonstiges auch rückwirkend (z. B. für frühere Jahre). Wird sofort genehmigt; das Kontingent ist für den Chef nur ein Hinweis, keine Sperre
- **Krank während Urlaub**: Die Krankheitstage werden automatisch aus dem Urlaub herausgenommen (Urlaub wird gekürzt, geteilt oder ganz zurückgenommen) und dem Konto gutgeschrieben; der Mitarbeiter sieht vorab einen Hinweis und danach eine Meldung
- **Krankmeldung**: ohne Antrag und ohne Genehmigung – wer sich einträgt, ist „Krank gemeldet“ (für Kollegen im Teamkalender nur rot „abwesend“). Ab einer einstellbaren Dauer (Standard: länger als 3 Kalendertage; zusammenhängende Meldungen zählen als eine Krankheit) steht dort **„AU ausstehend“** (AU = ärztliche Arbeitsunfähigkeitsbescheinigung); die Teamleitung sieht das sofort (Hinweis im Menü, bei den Anträgen, „!“ im Teamkalender) und bestätigt den Eingang per Knopfdruck – danach steht dort **„AU bestätigt“**
- **Rollen & Menü**: Mitarbeiter sehen nur Übersicht, Zeiterfassung und Abwesenheiten. Der Chef hat zusätzlich **Teamleitung** (Anträge, Team mit Anlegen/Stammdaten/Löschen von Mitarbeitern, Kontrolle) und **Einstellungen** als einziger Administrations-Einstieg (Allgemein & Sperren, Office 365, Benachrichtigungen, Feiertage, Mandanten). Auf dem Handy öffnet ein Hamburger-Menü von rechts
- **Übersicht** (Startseite): Heute/Woche (bzw. **Monatskontingent**), Überstundenkonto, Resturlaub, **Teamkalender „wer ist wann da?“** für alle
- **Abwesenheiten**: Urlaub, Krank, Sonstiges (**Sonstiges braucht eine Begründung**), Zeitraum per Kalender wählen
- **Keine Doppelbuchung**: Zeiten einer Person dürfen sich nicht überschneiden (anschließend ist erlaubt) – serverseitig geprüft, im Kalender schon beim Ziehen verhindert
- **Sollzeit pro Woche oder pro Monat** (Monatskontingent), je mit Gültigkeitsbeginn; das Überstundenkonto rechnet beides korrekt (Eintrittsmonat anteilig, Abwesenheit mindert das Soll)
- **Mandanten**: aktiv · archiviert (nicht mehr buchbar, in Auswertungen „(archiviert)“); nur ohne gebuchte Zeiten löschbar
- **Office-365-Kalender** (Administration → Office 365): Genehmigte Abwesenheiten werden als **ganztägige Termine („Abwesend“)** in einen Shared-Kalender geschrieben (Microsoft Graph, App-Anmeldung). Urlaub = „Name – Urlaub“, Krank/Sonstiges neutral „Name – abwesend“ (keine Notizen/Begründungen); Krank sofort, Änderungen/Stornos werden nachgeführt, bei Ausfällen wiederholt, stündlicher + manueller Abgleich. Client-Secret verschlüsselt in der DB (`SECRETS_KEY`). Einrichtungsanleitung steht auf der Seite
- **E-Mail-Benachrichtigungen** (Einstellungen → Benachrichtigungen, über Microsoft Graph `Mail.Send`): neuer Antrag → Teamleitung, Entscheidung → Mitarbeiter (je an/aus), **Passwort vergessen** (Einmal-Link, immer an). Absender-Postfach und App-Adresse dort eintragen; Anleitung steht auf der Seite
- **Ein Speichern**: Pro Seite/Formular genau ein „Speichern“ (Mitarbeiter inkl. Sollzeit-Verlauf und Urlaubsansprüchen, Einstellungen) – serverseitig atomar (ganz oder gar nicht)
- **Hell/Dunkel/Automatisch**: Umschalter in der Kopfzeile, **pro Benutzer in der Datenbank** gespeichert (nicht im Cookie)
- **Deutsche Formate**: Datum `TT.MM.JJJJ` und 24-Stunden-Uhrzeit in allen Feldern – unabhängig von Browser-/Systemsprache
- **Nachvollziehbarkeit**: Jeder Zeiteintrag speichert, **wann und von wem** er erstellt und zuletzt geändert wurde (im Bearbeiten-Dialog, in der Listenansicht und als Tooltip sichtbar)
- **Einstellungen** (nur Chef) als eigener Bereich in der Seitenleiste: Mitarbeiter, Projekte, Feiertage, Allgemein & Sperren (inkl. Firmenname)
- **Rechte & Aufgaben-Boards**: Rollen und Zusatzrechte je Benutzer (Einstellungen → Rechte); Trello-artige Boards mit eigenen Spalten, Karten, Fristen und mehreren Verantwortlichen, privat oder öffentlich, Filter „Meine Aufgaben“
- **Übersicht**: Heute/Woche, Überstundenkonto, Resturlaub, Abwesende, nächste Feiertage
- **Urlaub & Abwesenheit**: Antrag per Monatskalender (Zeitraum aufziehen, Feiertage/bereits Eingetragenes sichtbar), Live-Zusammenfassung mit Resturlaub danach, Genehmigung/Ablehnung (mit Begründung), Storno, halbe Tage, Urlaubskonto je Jahr inkl. Resturlaub, Überschneidungsschutz, Teamkalender
  Urlaubsanspruch + Resturlaub je Jahr, Resturlaub-Prüfung, Überschneidungsschutz, Teamkalender
- **Überstundenkonto**: laufender Saldo ab Eintritt (inkl. Anfangssaldo), Soll nach Sollzeit-Verlauf, Feiertagen und Abwesenheit
- **Zeiträume sperren** (Einstellungen): „höchstens N Tage rückwirkend“ (Grenze wandert täglich mit; 0 = nur heute) und/oder festes Datum (z. B. abgerechnete Monate); optional darf der Chef trotzdem ändern. Gesperrt = nicht anlegen, ändern, löschen oder verschieben
- **Pausenpflicht (ArbZG)**: mehr als 6 h am Stück ohne Pause lässt sich nicht speichern; zu kurze Pausen (30 Min. ab 6 h, 45 Min. ab 9 h), mehr als 10 h/Tag und weniger als 11 h Ruhezeit werden als Hinweis gemeldet
- **Kontrolle (Chef)**: Überstunden/Minusstunden der letzten Monate, Resturlaub zum Jahresende, ausstehende AUs und Zeitverstöße aller Mitarbeiter; Mitarbeiter sehen ihre eigenen Hinweise auf der Übersicht
- **Feiertage nach Bundesland**: alle 16 Länder, berechnet (keine externe Abhängigkeit), inkl. betrieblicher freier Tage (Brückentage)

## Stack

| Bereich | Wahl |
|---|---|
| Server | Node.js 22, **Fastify 5**, TypeScript, Zod (Validierung) |
| Datenbank | **PostgreSQL** mit **Drizzle ORM** (SQL-Migrationen). Ohne `DATABASE_URL` läuft eingebettetes Postgres (**PGlite**) – kein Setup für Entwicklung/Tests |
| Frontend | **React 19**, Vite, TypeScript, TanStack Query, React Router, **FullCalendar** (Zeitkalender mit Drag & Drop), **react-day-picker** (Datums-/Zeitraum-Kalender), Lucide-Icons, Inter-Schrift; Hell-/Dunkelmodus automatisch |
| Auth | argon2id-Passwörter, serverseitige Sessions (httpOnly-Cookie), Rate-Limit am Login, Helmet |
| Tests | Vitest (Server: Feiertage, API, Urlaub, Krankschreibung, Teilzeit, Projekte, Berichte, Einstellungen, Vertragstests; Web: Komponenten und Hilfsfunktionen), Playwright (E2E im echten Browser) |
| Gemeinsame Typen | Paket `shared/` (Zod-Schemas): Server und Oberfläche nutzen dieselben API-Typen, Vertragstests prüfen die Antworten dagegen |

## Dokumentation für die iOS-App
API, OpenAPI-Datei, Seitenbeschreibungen und Screenshots: [`docs/`](docs/README.md).

## Starten (Entwicklung)

```bash
npm install
npm run db:seed        # legt den ersten Chef an: admin@example.com / admin-change-me-now  (DEMO=1 für Beispieldaten)
npm run dev            # API :3000, Web :5173
```

E2E-Tests (Browser): `npm run build && npm run test:e2e` (benötigt Playwright-Chromium: `npx playwright install chromium`) · Tests: `npm test` · Typen: `npm run typecheck` · Lint: `npm run lint` · alles zusammen (wie die CI): `npm run check`

**Alle Daten löschen und neu anfangen** (legt nur den ersten Chef neu an):

```bash
npm run db:reset                      # eingebettete Entwicklungs-Datenbank
RESET_CONFIRM=ja npm run db:reset     # echtes PostgreSQL (DATABASE_URL) – löscht ALLES
```

## Produktion

```bash
docker compose up -d db                                   # oder eigenes PostgreSQL
export DATABASE_URL=postgres://zeit:zeit@localhost:5432/zeit NODE_ENV=production
ADMIN_EMAIL=du@firma.de ADMIN_PASSWORD='…' npm run db:seed
npm run build && npm start                                # Fastify liefert auch das gebaute Frontend aus
```

Hinter einem Reverse-Proxy mit HTTPS betreiben (Cookie ist in Produktion `secure`).
Migrationen werden beim Start automatisch ausgeführt; nach Schema-Änderungen `npm run db:generate`.

## Bekannte Grenzen

- Nur lokal regionale Feiertage (z. B. Mariä Himmelfahrt in Teilen Bayerns) fehlen → als betrieblicher freier Tag eintragen.
- Arbeitswoche fix Mo–Fr; Anträge dürfen nicht über den Jahreswechsel gehen.
- Jeder Chef genehmigt alle Anträge (bewusst keine Teams); ein Chef darf auch eigene Anträge genehmigen.
- Das Überstundenkonto zählt den laufenden Monat nur bis heute; Zeiten vor dem Eintrittsdatum zählen nicht.
- Kein E-Mail-Versand, kein Passwort-Reset per Mail (der Chef setzt Passwörter zurück).

## Betrieb mit Docker / Coolify

Der Container enthält Frontend und Server (ein Prozess, Port 3000). Beim Start laufen die Datenbank-Migrationen automatisch, und beim allerersten Start wird der Admin angelegt.

**Variante A – Docker Compose (einfachste, App + PostgreSQL in einem Stack)**
1. In Coolify: *New Resource → Docker Compose*, GitHub-Repo wählen, Branch angeben, **Base Directory `/`**, Compose-Datei **`/docker-compose.prod.yml`**.
2. Unter *Environment Variables* setzen: `POSTGRES_PASSWORD` (nur Buchstaben/Ziffern, `openssl rand -hex 24`), `SECRETS_KEY` (`openssl rand -base64 48`), `ADMIN_PASSWORD` (Start-Passwort). Optional: `ADMIN_EMAIL`, `ADMIN_STATE` (Bundesland der Firma, z. B. `NW`), `APP_TIMEZONE`.
3. Beim Service `app` die **Domain** eintragen (z. B. `https://zeit.example.de:3000` – der Port gibt den Container-Port an). HTTPS holt Coolify automatisch.
4. Deploy. Anmelden mit `ADMIN_EMAIL` / `ADMIN_PASSWORD`, dann das Passwort in der App ändern.

**Variante B – nur die App (Dockerfile) + Coolify-PostgreSQL**
Neue Ressource *Dockerfile*, Base Directory `/`, Port `3000`; eine PostgreSQL-Datenbank in Coolify anlegen und deren interne URL als `DATABASE_URL` setzen; dazu `SECRETS_KEY`, `ADMIN_PASSWORD`.

**Wichtig**
- Die Daten liegen in der PostgreSQL (Volume `dbdata`). Aktiviere in Coolify die automatischen **Backups** der Datenbank.
- Ohne `DATABASE_URL` läuft eine eingebettete Datenbank unter `/data/pglite` – dann ein Volume auf `/data` legen (nur für kleine Tests empfohlen).
- **Logs laufen nicht voll:** Die App schreibt nur auf die Standardausgabe (keine Log-Dateien). `docker-compose.prod.yml` lässt Docker die Logs rotieren: App höchstens 3 × 10 MB, Datenbank 2 × 10 MB, zusammen maximal 50 MB. Mit `LOG_LEVEL=warn` (oder `error`) wird die App leiser, da dann nicht mehr jede Anfrage protokolliert wird. Bei Variante B (nur Dockerfile) in Coolify unter *Advanced → Custom Docker Options* `--log-opt max-size=10m --log-opt max-file=3` setzen.
- Das Login-Cookie ist in Produktion „secure“: die App muss über **HTTPS** erreichbar sein (Coolify erledigt das mit der Domain).
- `SECRETS_KEY` nach dem ersten Start nicht mehr ändern, sonst lässt sich das gespeicherte Office-365-Secret nicht mehr entschlüsseln.
- Updates: neuen Stand pushen, in Coolify *Redeploy* – Migrationen laufen beim Start.


## Betrieb auf Proxmox (LXC)
Lokaler Betrieb ohne Docker/Cloud, mit Reverse Proxy davor: siehe [deploy/proxmox/README.md](deploy/proxmox/README.md) (`bash deploy/proxmox/create-lxc.sh` auf dem Proxmox-Host).
