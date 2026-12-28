# Sicherheitsprüfung (Dezember 2026)

Geprüft wurden alle 154 API-Routen, jeweils anonym, als Mitarbeiter und als Chef, dazu gezielte Angriffsversuche. Die Tests stehen als Regression in `server/test/security*.test.ts`.

## Ergebnis
- Alle Routen außer `/health`, `/app-info`, Login, Passwort-vergessen und -zurücksetzen verlangen eine Anmeldung (401). Chef-Routen liefern Mitarbeitern 403.
- Zugriff auf fremde Daten (Zeiten, Überstunden, Urlaub, Arbeitszeitmodelle, Sitzungen, Berichte) ist gesperrt. Berichte filtern für Mitarbeiter immer auf die eigene Person.
- Rolle, Rechte, API-Schlüssel und Einstellungen lassen sich als Mitarbeiter nicht ändern; zusätzliche Felder („role“) werden ignoriert.
- SQL-Injection: alle Abfragen laufen parametrisiert (Drizzle). Dateinamen in Downloads sind bereinigt, CSV-Export entschärft Formeln, Mails escapen Eingaben.
- Passwörter: Argon2, Sitzungs-Tokens und Reset-Links nur als SHA-256 gespeichert, Links einmalig und befristet; „Passwort vergessen“ verrät nicht, ob eine Adresse existiert.

## Behoben
| Befund | Maßnahme |
|---|---|
| Login-Begrenzung (10/Minute/IP) ließ sich mit gefälschtem `X-Forwarded-For` umgehen (Passwort-Spraying über viele Konten) | Es zählt nur noch der Proxy-Eintrag. `TRUST_PROXY_HOPS` (Standard 1 = Coolify/Traefik; bei zusätzlichem Cloudflare 2) |
| `POST /auth/password` ohne Begrenzung (Raten des aktuellen Passworts mit gestohlener Sitzung) | gleiche Begrenzung wie Login |
| Schreibende Anfragen mit fremdem `Origin` | In Produktion abgelehnt (403), zusätzlich zu SameSite=Lax. Abschaltbar mit `ORIGIN_CHECK=off` |
| `PUT /settings` mit leerem Body → 500 | liefert die unveränderten Einstellungen |

## Bekannt / bewusst
- `npm audit`: `crypto-js` (über `@signpdf` → `pdfkit` 0.12) ist als kritisch gemeldet, betrifft aber nur die PDF-Verschlüsselung von pdfkit, die hier nicht genutzt wird. Kein Fix verfügbar.
- Die Sperre nach 5 Fehlversuchen gilt pro E-Mail-Adresse (15 Minuten, im Arbeitsspeicher). Ein Angreifer kann damit ein Konto kurz sperren, aber nicht übernehmen.
- Standard-Zugang `admin@example.com` gilt nur lokal; in Produktion verlangt der Seed `ADMIN_PASSWORD` und erzwingt die Änderung beim ersten Login.
