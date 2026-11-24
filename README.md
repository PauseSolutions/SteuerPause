# Pause Zeit – Zeiterfassung & Urlaubsverwaltung

Eigenständige Web-App als Alternative zu Clockodo (ohne API-/Integrations-Themen).

## Funktionen

- **Benutzer & Rollen**: Admin, Teamleitung, Mitarbeiter · Bundesland, Wochenstunden, Eintrittsdatum je Benutzer
- **Kunden & Projekte**: Archivieren, abrechenbar/nicht abrechenbar
- **Stundenpreise**: Satz je Kunde → überschreibbar je Projekt → überschreibbar je Mitarbeiter und Projekt.
  Jeder Zeiteintrag speichert den Satz zum Erfassungszeitpunkt (spätere Preisänderungen verändern alte Abrechnungen nicht).
- **Zeiterfassung**: Timer (max. einer je Benutzer), manuelles Nachtragen, Bearbeiten, Wochenansicht
- **Urlaub & Abwesenheit**: Antrag → Genehmigung/Ablehnung, Storno, halbe Tage, Krank/Sonstiges,
  Urlaubsanspruch + Resturlaub je Jahr, Resturlaub-Prüfung, Überschneidungsschutz, Teamkalender
- **Feiertage nach Bundesland**: alle 16 Länder, berechnet (keine externe Abhängigkeit), inkl. betrieblicher freier Tage (Brückentage)
- **Berichte**: Stunden/Umsatz nach Projekt, Kunde, Mitarbeiter, Tag · CSV-Export (Excel-tauglich) · Soll/Ist-Saldo je Monat

## Stack

| Bereich | Wahl |
|---|---|
| Server | Node.js 22, **Fastify 5**, TypeScript, Zod (Validierung) |
| Datenbank | **PostgreSQL** mit **Drizzle ORM** (SQL-Migrationen). Ohne `DATABASE_URL` läuft eingebettetes Postgres (**PGlite**) – kein Setup für Entwicklung/Tests |
| Frontend | **React 19**, Vite, TypeScript, TanStack Query, React Router |
| Auth | argon2id-Passwörter, serverseitige Sessions (httpOnly-Cookie), Rate-Limit am Login, Helmet |
| Tests | Vitest (Feiertage, API, Urlaub, Stundensätze, Berichte) |

## Starten (Entwicklung)

```bash
cd app
npm install
npm run db:seed        # legt Admin an: admin@example.com / admin-change-me-now  (DEMO=1 für Beispieldaten)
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
- Teamleitung genehmigt alle Anträge (keine Team-/Abteilungszuordnung).
- Kein E-Mail-Versand, kein Passwort-Reset per Mail (Admin setzt Passwörter zurück).
