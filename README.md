# Pause Zeit – Zeiterfassung & Urlaubsverwaltung

Eigenständige Web-App als Alternative zu Clockodo (ohne API-/Integrations-Themen).

## Funktionen

- **Benutzer & Rollen**: nur **Chef** (alles, inkl. Verwaltung und Genehmigungen) und **MA** · Bundesland, Eintrittsdatum, Anfangssaldo je Benutzer
- **Sollzeit-Verlauf**: Wochenstunden mit Gültigkeitsbeginn (Vertragsänderungen wirken nur ab dem Datum)
- **Kunden & Projekte**: Archivieren, abrechenbar/nicht abrechenbar
- **Stundenpreise**: Satz je Kunde → überschreibbar je Projekt → überschreibbar je Mitarbeiter und Projekt.
  Jeder Zeiteintrag speichert den Satz zum Erfassungszeitpunkt (spätere Preisänderungen verändern alte Abrechnungen nicht).
- **Zeiterfassung**: Wochen-/Tages-/Listenansicht als Kalender – Zeiten per Ziehen anlegen, per Drag & Drop verschieben, am Rand die Dauer ändern. Pro Eintrag **Kunde/Projekt, Beschreibung, Pause** (wird von der Dauer abgezogen). Feiertage, Urlaub und gesperrte Zeiträume sind im Kalender hinterlegt; der Chef kann Zeiten anderer Benutzer ansehen/bearbeiten
- **Nachvollziehbarkeit**: Jeder Zeiteintrag speichert, **wann und von wem** er erstellt und zuletzt geändert wurde (im Bearbeiten-Dialog, in der Listenansicht und als Tooltip sichtbar)
- **Einstellungen** (nur Chef) als eigener Bereich in der Seitenleiste: Mitarbeiter, Kunden & Projekte, Feiertage, Allgemein & Sperren
- **Übersicht**: Heute/Woche, Überstundenkonto, Resturlaub, Abwesende, nächste Feiertage
- **Urlaub & Abwesenheit**: Antrag → Genehmigung/Ablehnung, Storno, halbe Tage, Krank/Sonstiges,
  Urlaubsanspruch + Resturlaub je Jahr, Resturlaub-Prüfung, Überschneidungsschutz, Teamkalender
- **Überstundenkonto**: laufender Saldo ab Eintritt (inkl. Anfangssaldo), Soll nach Sollzeit-Verlauf, Feiertagen und Abwesenheit
- **Zeiträume sperren** (Einstellungen): „höchstens N Tage rückwirkend“ (Grenze wandert täglich mit; 0 = nur heute) und/oder festes Datum (z. B. abgerechnete Monate); optional darf der Chef trotzdem ändern. Gesperrt = nicht anlegen, ändern, löschen oder verschieben
- **Feiertage nach Bundesland**: alle 16 Länder, berechnet (keine externe Abhängigkeit), inkl. betrieblicher freier Tage (Brückentage)
- **Berichte**: Stunden (netto, ohne Pause)/Umsatz nach Projekt, Kunde, Mitarbeiter, Tag · CSV-Export (Excel-tauglich)

## Stack

| Bereich | Wahl |
|---|---|
| Server | Node.js 22, **Fastify 5**, TypeScript, Zod (Validierung) |
| Datenbank | **PostgreSQL** mit **Drizzle ORM** (SQL-Migrationen). Ohne `DATABASE_URL` läuft eingebettetes Postgres (**PGlite**) – kein Setup für Entwicklung/Tests |
| Frontend | **React 19**, Vite, TypeScript, TanStack Query, React Router, **FullCalendar** (Zeitkalender mit Drag & Drop), Lucide-Icons, Inter-Schrift; Hell-/Dunkelmodus automatisch |
| Auth | argon2id-Passwörter, serverseitige Sessions (httpOnly-Cookie), Rate-Limit am Login, Helmet |
| Tests | Vitest (Feiertage, API, Urlaub, Stundensätze, Berichte) |

## Starten (Entwicklung)

```bash
cd app
npm install
npm run db:seed        # legt den ersten Chef an: admin@example.com / admin-change-me-now  (DEMO=1 für Beispieldaten)
npm run dev            # API :3000, Web :5173
```

Tests: `npm test` · Typen: `npm run typecheck`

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
