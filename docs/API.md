# Steuer-Pause Zeit – API-Dokumentation

Diese Dokumentation beschreibt die REST-API der Anwendung „Steuer-Pause Zeit“ (Zeiterfassung, Abwesenheiten, Überstunden, Teamleitung) **vollständig**. Sie ist als Wissensgrundlage für die Entwicklung einer nativen iOS-App gedacht. Es gibt dazu eine maschinenlesbare Fassung (`openapi.yaml`, OpenAPI 3.0.3) und eine Beschreibung der Oberfläche samt Screenshots (`APP.md`).

> **Wichtig:** Die Web-Oberfläche und die App nutzen **dieselbe API**. Es gibt keine getrennte „Mobile-API“. Alles, was die Web-App kann, kann die App über die hier beschriebenen Endpunkte.

## 1. Grundlagen

| | |
|---|---|
| **Basis-URL** | `https://beta.steuer-pause.de/api` (lokal: `http://localhost:3000/api`) |
| **Format** | JSON (`Content-Type: application/json`), UTF-8; Ausnahme: CSV-Export |
| **Fehler** | Statuscode ≥ 400 mit Body `{ "error": "Text", "code": "maschinenlesbar" }` – der Text ist **deutsch und direkt anzeigbar**, der `code` ist stabil und für Fallunterscheidungen in der App gedacht (siehe Abschnitt 5) |
| **Zeitpunkte** | ISO-8601 in **UTC**, z. B. `2026-11-24T08:00:00.000Z`. Die App rechnet aus/in die **Ortszeit** (Europe/Berlin) um. |
| **Kalendertage** | `YYYY-MM-DD` ohne Uhrzeit (Urlaub, Feiertage, Eintritt …) – nie in UTC umrechnen |
| **Zeitzone der Firma** | `Europe/Berlin` (Server-Einstellung); „Tag“ eines Zeiteintrags = Tag seines Beginns in dieser Zeitzone |
| **IDs** | UUID v4 (Strings), Ausnahme: Sitzungs-ID (64 Hex-Zeichen) |
| **Zahlen** | Stunden als Dezimalzahl (`7.5`), Tage als Zahl (halbe Tage `0.5`) |
| **Paginierung** | keine – Listen sind klein; Zeiträume werden über `from`/`to` bzw. `year` eingegrenzt |
| **Versionierung** | keine; Änderungen sind abwärtskompatibel (neue Felder kommen hinzu). Unbekannte Felder ignorieren! |

## 2. Authentifizierung (sicher, benutzerbasiert)

Jeder Benutzer hat eine eigene Anmeldung (E-Mail + Passwort). Es gibt **zwei Rollen**: `ma` (Mitarbeiter) und `chef` (Teamleitung). Der Server prüft die Rolle bei **jedem** Aufruf – die App darf sich nie auf ausgeblendete Schaltflächen verlassen.

### Ablauf für die iOS-App

1. **Anmelden:** `POST /api/auth/token` mit `{ email, password, deviceName }`. Antwort: `{ token, tokenType: "Bearer", expiresAt, user }` (`user` enthält auch `permissions`, z. B. `["boards"]`). Vorher kann die App mit `GET /api/app-info` (öffentlich) prüfen, ob unter der Adresse ein Steuer-Pause-Server läuft.
2. **Token im Keychain speichern** (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`; nicht in UserDefaults, nicht in Logs, nicht in iCloud-Backups).
3. **Jeden weiteren Aufruf** mit Header `Authorization: Bearer <token>` senden.
4. Das Token gilt **30 Tage** und **verlängert sich automatisch bei Nutzung** (höchstens einmal täglich). Wer die App 30 Tage nicht nutzt, muss sich neu anmelden.
5. **Antwort `401`** (nicht angemeldet / Token abgelaufen oder widerrufen) → Token löschen und zur Anmeldung wechseln.
6. **Abmelden:** `POST /api/auth/logout` (macht das Token sofort ungültig), danach Token aus dem Keychain löschen.
7. Biometrie (Face ID/Touch ID) ist **rein lokal**: Die App schützt damit den Zugriff auf das Keychain-Token – der Server weiß davon nichts.

```swift
// Anmeldung (URLSession)
struct LoginBody: Encodable { let email: String; let password: String; let deviceName: String }
struct LoginResult: Decodable { let token: String; let expiresAt: Date; let user: User }

var req = URLRequest(url: URL(string: "https://beta.steuer-pause.de/api/auth/token")!)
req.httpMethod = "POST"
req.setValue("application/json", forHTTPHeaderField: "Content-Type")
req.httpBody = try JSONEncoder().encode(LoginBody(email: email, password: pw, deviceName: UIDevice.current.name))
let (data, resp) = try await URLSession.shared.data(for: req)

// Danach jeder Aufruf
var r = URLRequest(url: URL(string: "https://beta.steuer-pause.de/api/time/entries?from=…&to=…")!)
r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
```

### Sicherheitsmerkmale des Servers

- **Passwörter:** nur als argon2id-Hash gespeichert, nie ausgegeben. Mindestlänge 10 Zeichen.
- **Token:** 256 Bit zufällig; in der Datenbank steht nur der **SHA-256-Hash** – ein Datenbank-Leck verrät keine nutzbaren Tokens. Widerrufbar (Abmelden, einzelne Geräte, „überall abmelden“, Passwortwechsel beendet andere Sitzungen, deaktivierte Benutzer werden sofort ausgesperrt).
- **Brute-Force-Schutz:** höchstens 10 Anmeldeversuche pro Minute und IP; nach 5 Fehlversuchen für dieselbe E-Mail-Adresse 15 Minuten Sperre (`429`). Gilt auch für unbekannte Adressen, sodass nicht erkennbar ist, ob eine Adresse existiert; die Laufzeit der Prüfung ist immer gleich.
- **Transport:** ausschließlich HTTPS (in Produktion). Die App muss **App Transport Security** nicht lockern.
- **Kein CSRF-Risiko** beim Bearer-Token (kein Cookie). Die Cookie-Anmeldung `POST /auth/login` ist nur für die Web-Oberfläche.
- **Rechte:** serverseitig pro Endpunkt und pro Datensatz geprüft (Mitarbeiter sehen nur eigene Daten; Chef alles). Details in Abschnitt 3.
- Sitzungen verwalten: `GET /auth/sessions`, `DELETE /auth/sessions/{id}`, `DELETE /auth/sessions`.

**Empfehlungen für die App:** kein Zertifikats-Pinning nötig (aber möglich); Passwort nie speichern (nur das Token); Token nie loggen; beim Abmelden Zwischenspeicher/Caches leeren; Bildschirmfoto-Vorschau im App-Switcher bei sensiblen Daten verbergen (Krankmeldungen, Konten).

## 3. Rollen und Sichtbarkeit

| Thema | Mitarbeiter (`ma`) | Chef (`chef`) |
|---|---|---|
| Eigene Zeiten, Abwesenheiten, Konten, Hinweise | ja | ja |
| Zeiten/Abwesenheiten **anderer** | nein | ja (`userId`-Parameter bzw. `all=true`) |
| Zeiten für andere erfassen | nein | ja (`userId` im Body) |
| Abwesenheit für andere eintragen (auch rückwirkend) | nein | ja – sofort genehmigt, Kontingent nur Hinweis |
| Urlaub beantragen | ja (wird `pending`) | ja |
| Krankmeldung eintragen | ja (sofort wirksam) | ja |
| Anträge genehmigen/ablehnen | nein | ja |
| Anträge/Krankmeldungen **stornieren** | **nein** | ja |
| AU bestätigen | nein | ja |
| Teamkalender | ja – Krankheit anderer nur als „abwesend“ (`type: "other"`) | ja – sieht „Krank“ |
| Stammdaten anderer, Teamübersicht, Kontrolle | nein | ja |
| Berichte | nur eigene | alle |
| Mandanten & Leistungen lesen | ja | ja; anlegen/ändern/löschen nur Chef |
| Einstellungen lesen | ja | ja; ändern nur Chef |
| Mitarbeiter, Sollzeit, Urlaubsanspruch ändern | nein | ja |
| Office-365-Anbindung | nein | ja |

## 4. Wichtige fachliche Regeln (kurz)

Ausführlich in `APP.md`. Für die API besonders relevant:

- **Arbeitszeit** besteht aus Einträgen mit Beginn und Ende. Keine Überschneidungen pro Person (`409`). Max. 24 h pro Eintrag.
- **Pausenpflicht (Arbeitszeitgesetz):** Mehr als 6 Stunden am Stück ohne Pause (Lücken unter 15 Minuten zählen nicht) → `422`, wird nicht gespeichert. Zu kurze Pause (30 Min. ab 6 h, 45 Min. ab 9 h), mehr als 10 h/Tag und weniger als 11 h Ruhezeit werden gespeichert und als `warnings`/in `/compliance` gemeldet.
- **Sperre:** Zeiten bis `effectiveLockedUntil` (aus `/settings`) sind gesperrt (`423` beim Ändern/Anlegen/Löschen; `locked: true` in der Liste).
- **Abwesenheiten:** `days` zählt die **Arbeitstage der Person** (Standard Mo–Fr; bei **Teilzeit** nur ihre Wochentage, z. B. Di–Fr – dann zählen 3 Urlaubswochen nur 12 statt 15 Tage), ohne gesetzliche Feiertage des Bundeslandes und betriebliche freie Tage. Urlaub von Mitarbeitern wird `pending`, Krankmeldungen und Einträge des Chefs sind sofort `approved`.
- **Krankmeldung** wird nie „genehmigt“: Anzeige „Krank gemeldet“; dauert sie länger als `sickNoteAfterDays` Kalendertage → „AU ausstehend“, nach Bestätigung durch den Chef → „AU bestätigt“. Berechnung der Anzeige siehe `sickNote` in der Abwesenheit.
- **Krank während Urlaub:** Urlaub wird um die Krankheitstage gekürzt/geteilt/storniert und gutgeschrieben (Antwortfeld `adjusted`).
- **Teilzeit (Arbeitstage):** Jeder Sollzeit-Eintrag hat `workdays` (`1` = Mo … `7` = So, Standard `12345`, z. B. `2345` = Di–Fr). Das Soll pro Tag ist Wochenstunden ÷ Anzahl der Arbeitstage; an freien Wochentagen gibt es kein Soll (Arbeit dort = Plusstunden). `GET /users/workdays` liefert die Wochentage aller Benutzer für Kalenderanzeigen (z. B. „arbeitet nicht“).
- **Bundesland:** Jeder Benutzer hat ein eigenes Bundesland oder `null` (= das der Firma, `companyState` in den Einstellungen). Maßgeblich ist `effectiveState`.

## 5. Statuscodes

| Code | Bedeutung | Typische Reaktion der App |
|---|---|---|
| `200` / `201` | Erfolg / angelegt | – |
| `400` | Ungültige Eingabe oder Regel verletzt (Text in `error`) | Meldung anzeigen |
| `401` | nicht angemeldet / Token ungültig | Token löschen → Anmeldung |
| `403` | keine Berechtigung (z. B. Mitarbeiter ruft Chef-Funktion) | Meldung anzeigen; Funktion gar nicht erst anbieten |
| `404` | nicht gefunden | Liste neu laden |
| `409` | Konflikt (Überschneidung, doppelter Name/E-Mail, bereits entschieden) | Meldung anzeigen |
| `422` | Pausenpflicht verletzt (mehr als 6 Std. am Stück ohne Pause) | Meldung anzeigen, Eingabe korrigieren lassen |
| `423` | Zeitraum gesperrt | Meldung anzeigen |
| `429` | zu viele Anmeldeversuche | Meldung anzeigen, später erneut |
| `500` | Serverfehler (`{ "error": "Interner Fehler" }`) | Erneut versuchen / Meldung |

**Fehlercodes (`code`)** – zusätzlich zum Statuscode, stabil und englisch:
`validation`, `bad_request`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `unprocessable`, `period_locked`, `rate_limited`, `internal`, `invalid_credentials`, `too_many_attempts`, `wrong_password`, `time_overlap`, `break_required`, `invalid_break`, `project_archived`, `absence_overlap`, `insufficient_vacation`, `no_workdays`, `reason_required`, `year_boundary`, `already_decided`, `already_cancelled`, `cancel_forbidden`, `sick_note_inactive`, `invalid_token`, `after_contract_end`, `empty_sync`, `email_taken`, `name_taken`, `self_demotion`, `last_schedule`, `m365_incomplete`, `customer_incomplete` (Kunde ohne Anschrift/E-Mail: keine Rechnung möglich). Neue Codes können hinzukommen; unbekannte Codes wie den Statuscode behandeln.

`break_required` (422) gilt beim Erfassen **und** Verschieben/Ändern: Über 6 Stunden am Stück ohne Pause oder eine zu kurze Gesamtpause (über 6 h: 30 Min., über 9 h: 45 Min.; Pausen zählen ab 15 Min. am Stück) werden nicht gespeichert.

Validierungsfehler (`400`) haben das Format `"feld: Meldung"`, z. B. `"startDate: Datum im Format JJJJ-MM-TT erwartet"`.

## 6. Hinweise zur Umsetzung in der App

- **Zeiten umrechnen:** Eine Woche in der Ortszeit (Mo 00:00 bis Mo 00:00) in UTC umrechnen und als `from`/`to` an `GET /time/entries` senden. Der Server ordnet Einträge dem Tag ihres Beginns in `Europe/Berlin` zu.
- **Pausen im Dialog:** Der Nutzer erfasst *einen* Zeitraum und beliebig viele Pausen (`breaks`). Der Server teilt in mehrere Einträge. Dieselbe Live-Prüfung wie die Web-App (siehe `APP.md`, Abschnitt „Zeit erfassen“) verhindert den `422`.
- **Cache:** Stammdaten (`/states`, `/settings`) können gecacht werden; Zeiten, Abwesenheiten und Konten nach jeder Änderung neu laden (die Web-App lädt nach jedem Speichern die betroffenen Listen neu).
- **Offline:** Der Server kennt keine Offline-Synchronisation. Schreibvorgänge nur online; Lesedaten dürfen kurz gecacht werden.
- **Menüs nach Rolle:** `user.role` aus der Anmeldung bestimmt, ob die Chef-Bereiche (Anträge, Team, Kontrolle, Berichte, Administration) angezeigt werden.
- **Rückfragen:** Löschen/Stornieren immer mit Bestätigung (die Web-App fragt so).


## Inhaltsverzeichnis der Endpunkte


**Authentifizierung & Sitzungen**

- `GET /health` – Erreichbarkeit prüfen
- `GET /app-info` – Server-Erkennung für die App (öffentlich): `{ app: "steuer-pause", apiVersion: 1, serverVersion, companyName }`; die App prüft damit die eingegebene Server-Adresse (siehe `IOS.md` §2)
- `POST /auth/token` – Anmelden (App)
- `POST /auth/login` – Anmelden (Browser, Cookie)
- `GET /auth/me` – Aktueller Benutzer
- `POST /auth/logout` – Abmelden
- `GET /auth/sessions` – Eigene Sitzungen (Geräte)
- `DELETE /auth/sessions` – Alle anderen Sitzungen beenden
- `DELETE /auth/sessions/{id}` – Eine Sitzung beenden
- `PUT /auth/theme` – Darstellung speichern
- `POST /auth/password` – Eigenes Passwort ändern
- `POST /time/sync` (Chef) – Fremdquelle spiegeln (z. B. Clockodo über n8n): `{ source, from, to, entries: [{ externalId, email, startedAt, endedAt, description }], confirmEmpty? }`. Legt Einträge an oder aktualisiert sie (Schlüssel `source:externalId`, wiederholbar ohne Doppelte); Einträge der Quelle im Fenster `[from, to)`, die in der Liste fehlen, werden gelöscht; manuelle Einträge bleiben. Personen werden über `email` zugeordnet. Gesperrte Tage werden übersprungen. Antwort: `{ created, updated, unchanged, deleted, skipped: [{ externalId, reason }], unknownUsers }`; leere Liste ohne `confirmEmpty` → `409 empty_sync`. Pausen-/Überschneidungsregeln gelten hier nicht. Siehe `docs/n8n/`
- `GET/PUT /auth/team-order` – eigene Ansicht des Teamkalenders: `{ ids: [Benutzer-ID …], hidden: [Benutzer-ID …] }` – Reihenfolge der Kollegen und die ausgeblendeten (pro angemeldeter Person gespeichert; nicht genannte folgen alphabetisch; leere Listen = alle, alphabetisch)
- `POST /auth/forgot` – Passwort vergessen (ohne Anmeldung): `{ email }` → immer `200` mit neutraler Meldung; bei bestehendem aktivem Konto geht eine E-Mail mit Einmal-Link (1 Stunde gültig, höchstens 1 pro Minute)
- `POST /auth/reset` – Neues Passwort mit dem Link-Token: `{ token, password }` (min. 10 Zeichen) → `200`; ungültig/abgelaufen/benutzt → `400` mit `code: invalid_token`; beendet alle Sitzungen der Person
- `GET/PUT /integrations/notifications` (Chef) – E-Mail-Benachrichtigungen: `notifyNewRequest`, `notifyDecision` (an/aus), `mailSender`, `appUrl`; `notifyPasswordReset` ist immer `true`. `POST /integrations/notifications/test` sendet eine Testnachricht an den angemeldeten Chef

**Zeiterfassung**

- `GET /time/entries` – Zeiteinträge eines Zeitraums
- `POST /time/entries` – Zeit erfassen
- `PATCH /time/entries/{id}` – Zeiteintrag ändern
- `DELETE /time/entries/{id}` – Zeiteintrag löschen

**Abwesenheiten**

- `GET /absences` – Abwesenheiten auflisten
- `POST /absences` – Abwesenheit beantragen / eintragen
- `GET /absences/preview` – Vorschau der Arbeitstage
- `GET /absences/balance` – Urlaubskonto
- `GET /absences/team` – Teamkalender
- `GET /absences/sick-notes` – Ausstehende AUs (Chef)
- `POST /absences/{id}/sick-note` – AU bestätigen / zurücknehmen (Chef)
- `POST /absences/{id}/decision` – Antrag genehmigen / ablehnen (Chef)
- `POST /absences/{id}/cancel` – Stornieren / zurücknehmen (Chef)

**Auswertungen & Kontrolle**

- `GET /reports/summary` – Stunden auswerten
- `GET /reports/csv` – CSV-Export
- `GET /reports/overtime` – Überstundenkonto
- `GET /compliance` – Zeitverstöße nach Arbeitszeitgesetz
- `GET /overview/team` – Teamübersicht (Chef)

**Benutzer, Sollzeit & Urlaubsanspruch**

- `GET /users` – Benutzer auflisten
- `GET /users/workdays` – Arbeitstage aller Benutzer
- `POST /users` – Mitarbeiter anlegen (Chef)
- `PATCH /users/{id}` – Mitarbeiter ändern – alles in einem Aufruf (Chef)
- `GET /users/{id}/schedules` – Sollzeit-Verlauf
- `PUT /users/{id}/schedules/{validFrom}` – Sollzeit setzen (Chef)
- **Status:** `active: false` = inaktiv (kann sich nicht anmelden, bleibt überall sichtbar und bearbeitbar). `archived: true` (`PATCH /users/{id}`) = archiviert: setzt zugleich `active: false`, die Person fehlt in `GET /overview/team`, `/users/workdays`, `/absences/team`, Sammellisten und Kontrollen, bleibt aber in `GET /users` (mit `archived: true`) und mit allen Daten erhalten; `archived: false` stellt wieder her (weiter inaktiv). Nicht für das eigene Konto
- **Urlaubs-Wochentage:** `vacationWeekdays` (Ziffern 1–7 oder `null` = wie `workdays`) bei `POST/PATCH /users`, in den `schedules` und bei `PUT /users/{id}/schedules/{validFrom}`; `GET /users`, `/users/{id}/schedules`, `/users/workdays` liefern es mit. Urlaub zählt auf diese Wochentage und mindert das Soll um Wochenstunden ÷ Anzahl; `GET /absences/preview` kennt `type` (`vacation` | `sick` | `other`, Standard `vacation`)
- **Vertragsende:** `employmentEnd` (`JJJJ-MM-TT` oder `null`) bei `POST/PATCH /users`; liefert `GET /users` und `GET /overview/team` nur für die Leitung. Überstundenkonto endet dort, `GET /absences/balance` rechnet im Austrittsjahr anteilig (`proratedFrom` = Jahresanspruch), danach 0; neue Abwesenheiten nach dem Ende → `400` mit `code: after_contract_end`
- **Keine Sollzeit:** `workdays: ""` (mit `weeklyHours: 0`) bei `POST/PATCH /users` bzw. `PUT /users/{id}/schedules/{validFrom}` = die Person arbeitet nie (kein Soll, kein Überstundenkonto, kein Urlaub). `workdaysLabel` lautet dann „keine"
- `DELETE /users/{id}` – Mitarbeiter endgültig löschen (Chef; samt Zeiten, Abwesenheiten, Sollzeiten, Ansprüchen; nicht sich selbst → `409`). Alternative: `PATCH` mit `active: false`
- `GET /users/{id}/entitlements` – Urlaubsansprüche je Jahr. Fehlende Jahre (bis zum laufenden Jahr) kommen automatisch fortgeschrieben mit `auto: true`: gleicher Anspruch wie im letzten gepflegten Jahr, `carryover` = Resturlaub des Vorjahres. Ein mit `PUT` oder `PATCH` gespeichertes Jahr überschreibt die Automatik. Dieselbe Regel gilt in `GET /absences/balance`
- `PUT /users/{id}/entitlements/{year}` – Urlaubsanspruch setzen (Chef)

**Mandanten, Feiertage & Einstellungen**

- `PUT /auth/day-templates` – eigene Standardzeiten je Wochentag (`{ templates: { "1": { start, end, breakAt, breakMin } | null, … } }`, 1 = Montag); `GET /auth/me` liefert `dayTemplates`. `GET/PUT /settings` enthält `defaultDay` (Standardtag der Firma, Chef); die Schnellwahl „Standardtag“ nimmt die eigene Zeit des Wochentags, sonst den Firmenstandard.
- `POST /invoicing/customers/from-client { clientId }` – Mandant als Kunde übernehmen (bzw. den verknüpften liefern); `GET /invoicing/customers/{id}/times?from=&to=` – bisher auf den verknüpften Mandanten gebuchte Zeiten (Summen je Leistung + Einträge) für die Rechnungsstellung; Kunden haben `clientId`.

- `GET /clients?q=&limit=&offset=` – Mandanten durchsuchen (Intern zuerst, Nachladen per `offset`, `hasMore`)
- `GET /clients/recent` – zuletzt vom Benutzer gebuchte Mandant/Leistung-Paare
- `GET /clients/{id}/services` – Leistungen (bei „Intern“: Kategorien) eines Mandanten
- `POST /clients`, `PATCH /clients/{id}`, `DELETE /clients/{id}` – Mandanten pflegen (Chef; neue Mandanten bekommen 5 Standard-Leistungen)
- `POST /clients/{id}/services`, `PATCH|DELETE /clients/{id}/services/{sid}` – Leistungen pflegen (Chef)
- `POST /clients/demo` (`count`, Standard 800) / `DELETE /clients/demo` – Testmandanten erzeugen/entfernen (Chef)
- `GET /states` – Bundesländer
- `GET /holidays` – Feiertage
- `POST /holidays/company` – Betrieblichen freien Tag anlegen (Chef): `{ date, name, half? }`; `half: true` = nur ein **halber Tag** frei (z. B. 24.12./31.12.): Soll 50 %, Urlaub an diesem Tag zählt 0,5 Tage; `GET /holidays` liefert `half`, `GET /absences/preview` zusätzlich `halfDays`
- `DELETE /holidays/company/{id}` – Betrieblichen freien Tag löschen (Chef)
- `GET /settings` – Einstellungen lesen
- `PUT /settings` – Einstellungen speichern (Chef)
- `GET /integrations/m365` – Office-365-Anbindung: Status (Chef)
- `PUT /integrations/m365` – Office-365-Anbindung speichern (Chef)
- `POST /integrations/m365/test` – Office-365-Verbindung testen (Chef)
- `POST /integrations/m365/sync` – Office-365-Abgleich starten (Chef)

---

## Authentifizierung & Sitzungen

Die App meldet sich mit `POST /auth/token` an und sendet das Token danach bei **jedem** Aufruf im Header `Authorization: Bearer <token>`.


### `GET /health` – Erreichbarkeit prüfen

**Zugriff:** öffentlich

Liefert `{ "ok": true }`, wenn der Server läuft. Zum Testen der Verbindung beim App-Start.





**Antwort:** `{ ok: true }`


**Beispiel** – `GET /api/health`


Antwort `200`:
```json
{
  "ok": true
}
```


### `POST /auth/token` – Anmelden (App)

**Zugriff:** öffentlich (Rate-Limit)

**Der Anmeldeweg für die App.** Prüft E-Mail und Passwort und liefert ein **Bearer-Token** (kein Cookie). Das Token ist 256 Bit lang und zufällig, wird serverseitig nur als SHA-256-Hash gespeichert, gilt 30 Tage und **verlängert sich bei Nutzung** (höchstens einmal pro Tag). Das Token ist in der Antwort nur einmal sichtbar und muss im **Keychain** abgelegt werden. Fehlversuche: max. 10 Anmeldeversuche/Minute je IP und nach 5 Fehlversuchen für dieselbe E-Mail-Adresse 15 Minuten Sperre (auch für unbekannte Adressen, damit man nicht erkennen kann, ob es eine Adresse gibt).




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `email` | string (E-Mail) | ja | Anmelde-E-Mail (Groß-/Kleinschreibung egal) |
| `password` | string | ja | Passwort |
| `deviceName` | string, max. 80 | nein | Anzeigename des Geräts, z. B. „iPhone von Lennart“ (erscheint in der Sitzungsliste) |


**Antwort:** `token` (Bearer-Token, nur hier sichtbar), `tokenType` = `"Bearer"`, `expiresAt` (ISO-8601), `user` (id, name, email, role, state, theme). Header `Cache-Control: no-store`.


**Fehler:** `400` E-Mail ungültig oder Passwort fehlt; `401` E-Mail oder Passwort falsch bzw. Benutzer deaktiviert; `429` zu viele Versuche (IP-Limit oder 5 Fehlversuche für diese E-Mail)


**Beispiel** – `POST /api/auth/token` (Anmeldung)


Request:
```json
{
  "email": "admin@example.com",
  "password": "••••••••••",
  "deviceName": "iPhone von Lennart"
}
```


Antwort `200`:
```json
{
  "token": "…",
  "tokenType": "Bearer",
  "expiresAt": "2026-12-24T18:43:35.685Z",
  "user": {
    "id": "ac84cd14-b880-4742-8ec9-c84833fc0612",
    "name": "Administrator",
    "email": "admin@example.com",
    "role": "chef",
    "state": "NW",
    "theme": "system"
  }
}
```


Fehlerbeispiel `401` (falsches Passwort):
```json
{
  "error": "E-Mail oder Passwort falsch"
}
```


Fehlerbeispiel `401` (Fehlversuche):
```json
{
  "error": "E-Mail oder Passwort falsch"
}
```


Fehlerbeispiel `429` (gesperrt nach 5 Fehlversuchen):
```json
{
  "error": "Rate limit exceeded, retry in 59 seconds"
}
```


### `POST /auth/login` – Anmelden (Browser, Cookie)

**Zugriff:** öffentlich (Rate-Limit)

Wie `/auth/token`, setzt aber das HttpOnly-Cookie `sid` (14 Tage) statt ein Token zurückzugeben. **Für die App nicht verwenden** – sie nutzt `/auth/token`. Nur für die Web-Oberfläche.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `email` | string | ja |  |
| `password` | string | ja |  |


**Antwort:** Der Benutzer (id, name, email, role, state, theme) und das Cookie.


**Fehler:** `401` falsche Zugangsdaten; `429` zu viele Versuche


### `GET /auth/me` – Aktueller Benutzer

**Zugriff:** angemeldet

Gibt den angemeldeten Benutzer zurück. `state` ist das **wirksame** Bundesland (eigenes oder das der Firma). Gut als Prüfung, ob das gespeicherte Token noch gültig ist (401 = neu anmelden).





**Antwort:** `id`, `name`, `email`, `role` (`chef` | `ma`), `state` (z. B. `NW`), `theme` (`system` | `light` | `dark`).


**Beispiel** – `GET /api/auth/me`


Antwort `200`:
```json
{
  "id": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "email": "eva@example.com",
  "name": "Eva Kollegin",
  "role": "ma",
  "state": "NW",
  "theme": "system"
}
```


### `POST /auth/logout` – Abmelden

**Zugriff:** angemeldet

Beendet die **aktuelle** Sitzung (das Token wird sofort ungültig). Die App löscht danach das Token aus dem Keychain.





**Antwort:** `{ ok: true }`


**Beispiel** – `POST /api/auth/logout`


Antwort `200`:
```json
{
  "ok": true
}
```


### `GET /auth/sessions` – Eigene Sitzungen (Geräte)

**Zugriff:** angemeldet

Listet alle eigenen Sitzungen (Browser und Apps). `current` markiert die Sitzung, mit der angefragt wurde. Das Token selbst wird nie ausgegeben. Die `id` ist der Hash und dient nur zum Beenden.





**Antwort:** Array von `{ id, kind ("web"|"app"), label, createdAt, expiresAt, current }`, neueste zuerst.


**Beispiel** – `GET /api/auth/sessions`


Antwort `200`:
```json
[
  {
    "id": "1c8936a6e4d48d6787e3a90ed0f6105f0a932b6b416c9df748a924a51cd66170",
    "kind": "app",
    "label": "iPhone von Eva",
    "createdAt": "2026-11-24T18:43:35.975Z",
    "expiresAt": "2026-12-24T18:43:35.975Z",
    "current": true
  }
]
```


### `DELETE /auth/sessions` – Alle anderen Sitzungen beenden

**Zugriff:** angemeldet

„Überall abmelden“: beendet alle Sitzungen außer der aktuellen.





**Antwort:** `{ ok: true }`


**Beispiel** – `DELETE /api/auth/sessions` (alle anderen Sitzungen beenden)


Antwort `200`:
```json
{
  "ok": true
}
```


### `DELETE /auth/sessions/{id}` – Eine Sitzung beenden

**Zugriff:** angemeldet

Beendet eine eigene Sitzung (z. B. ein verlorenes Gerät). Fremde Sitzungen sind nicht erreichbar.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | string (64 Hex-Zeichen) | ja | Sitzungs-ID aus der Liste |




**Antwort:** `{ ok: true }`


**Fehler:** `404` Sitzung nicht gefunden


### `PUT /auth/theme` – Darstellung speichern

**Zugriff:** angemeldet

Speichert die gewünschte Darstellung des Benutzers in der Datenbank (gilt auf allen Geräten).




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `theme` | `system` | `light` | `dark` | ja |  |


**Antwort:** `{ theme }`


**Beispiel** – `PUT /api/auth/theme`


Request:
```json
{
  "theme": "dark"
}
```


Antwort `200`:
```json
{
  "theme": "dark"
}
```


### `POST /auth/password` – Eigenes Passwort ändern

**Zugriff:** angemeldet

Ändert das eigene Passwort. **Alle anderen Sitzungen werden beendet**, die aktuelle bleibt bestehen.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `current` | string | ja | aktuelles Passwort |
| `next` | string, min. 10 Zeichen | ja | neues Passwort |


**Antwort:** `{ ok: true }`


**Fehler:** `400` aktuelles Passwort falsch / neues zu kurz


**Beispiel** – `POST /api/auth/password` (Passwort ändern)


Request:
```json
{
  "current": "••••••••••",
  "next": "••••••••••"
}
```


Antwort `200`:
```json
{
  "ok": true
}
```


---

## Zeiterfassung

Zeiteinträge sind **Beginn/Ende-Zeiträume** (kein Timer). Eine Pause ist die Lücke zwischen zwei Einträgen desselben Tages.


### `GET /time/entries` – Zeiteinträge eines Zeitraums

**Zugriff:** angemeldet (Chef: auch für andere)

Liefert die Zeiteinträge **mit Beginn im Zeitraum** `[from, to)`, neueste zuerst. Einträge ohne Ende (Altbestand) werden nicht geliefert. `locked` sagt, ob der Tag gesperrt ist (siehe Einstellungen/Sperren) – gesperrte Einträge dürfen nicht geändert oder gelöscht werden.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `from` | ISO-8601 Zeitpunkt | ja | Beginn des Zeitraums (inklusive), z. B. Montag 00:00 **Ortszeit** in UTC umgerechnet |
| `to` | ISO-8601 Zeitpunkt | ja | Ende des Zeitraums (exklusive) |
| `userId` | UUID | nein | nur Chef: Einträge dieser Person |



**Antwort:** Array von Einträgen: `id`, `userId`, `userName`, `clientId`, `clientName`, `clientNumber`, `clientKind`, `serviceId`, `serviceName` (bei importierten Altdaten `null`), `description`, `startedAt`, `endedAt`, `createdAt`, `createdByName`, `updatedAt`, `updatedByName`, `locked`.


**Fehler:** `403` userId einer anderen Person ohne Chef-Recht


**Beispiel** – `GET /api/time/entries?from=2026-11-16T00:00:00.000Z&to=2026-11-25T00:00:00.000Z` (Einträge eines Zeitraums)


Antwort `200`:
```json
[
  {
    "id": "2c1f2a41-9b9d-4897-9aac-080ba2a1a630",
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "userName": "Eva Kollegin",
    "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
    "projectName": "Jahresabschluss",
    "deletedProjectName": null,
    "description": "Bilanz Mandant Meier",
    "startedAt": "2026-11-23T12:30:00.000Z",
    "endedAt": "2026-11-23T16:30:00.000Z",
    "createdAt": "2026-11-24T18:43:35.992Z",
    "createdByName": "Eva Kollegin",
    "updatedAt": "2026-11-24T18:43:35.992Z",
    "updatedByName": "Eva Kollegin",
    "locked": false
  },
  {
    "id": "308032f3-a999-4aeb-a8f4-80a6d1e4b42c",
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "userName": "Eva Kollegin",
    "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
    "projectName": "Jahresabschluss",
    "deletedProjectName": null,
    "description": "Bilanz Mandant Meier",
    "startedAt": "2026-11-23T08:00:00.000Z",
    "endedAt": "2026-11-23T12:00:00.000Z",
    "createdAt": "2026-11-24T18:43:35.992Z",
    "createdByName": "Eva Kollegin",
    "updatedAt": "2026-11-24T18:43:35.992Z",
    "updatedByName": "Eva Kollegin",
    "locked": false
  }
]
```


### `POST /time/entries` – Zeit erfassen

**Zugriff:** angemeldet (Chef: auch für andere)

Legt einen Zeiteintrag an. **Pausen:** Mit `breaks` (oder dem alten Einzelpaar `breakAt` + `breakMinutes`) wird der Zeitraum in **n + 1 Einträge** geteilt – die Pause ist die Lücke dazwischen. Regeln: Ende nach Beginn, max. 24 h; **keine Überschneidung** mit anderen Zeiten derselben Person (409); der Tag darf nicht gesperrt sein (423); **mehr als 6 Stunden am Stück ohne Pause (Pausen unter 15 Minuten zählen nicht) werden abgelehnt (422)**. Weitere Verstöße (Pause kürzer als 30 Min. ab 6 h bzw. 45 Min. ab 9 h, mehr als 10 h/Tag) werden gespeichert, aber in `warnings` gemeldet – die App soll sie anzeigen. Zeiten sind ISO-8601 in UTC; die App rechnet aus der Ortszeit um.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `startedAt` | ISO-8601 | ja | Beginn |
| `endedAt` | ISO-8601 | ja | Ende (nach Beginn, max. 24 h) |
| `clientId` | UUID | ja* | Mandant (aktiv); `serviceId` muss zu ihm gehören |
| `serviceId` | UUID | ja* | Leistung des Mandanten |
| `activities` | Array | nein | statt `clientId`/`serviceId`/`description`: mehrere Tätigkeiten `{ clientId, serviceId, description, minutes }` (max. 12). Sie werden nacheinander auf die Netto-Arbeitszeit (ohne Pausen) verteilt; alle außer der letzten brauchen `minutes`, die letzte bekommt den Rest (sonst 422 `allocation_mismatch`). Jede Tätigkeit wird ein eigener Eintrag. |

`PATCH /time/entries/{id}` akzeptiert ebenfalls `activities` (mindestens 2, gleiche Regeln): Der erste Teil bleibt dieser Eintrag, die weiteren werden neu angelegt – so teilt man eine bestehende Zeit nachträglich auf mehrere Mandanten auf.
| `description` | string, max. 1000 | nein | Beschreibung |
| `breaks` | [{ at: ISO-8601, minutes: 1–600 }], max. 6 | nein | Pausen innerhalb von Beginn/Ende, aufsteigend ohne Überschneidung |
| `userId` | UUID | nein | nur Chef: für diese Person erfassen |


**Antwort:** `201`: der erste Eintrag plus `parts` (alle entstandenen Einträge) und `warnings` (Array von Texten).


**Fehler:** `400` Pause liegt nicht zwischen Beginn und Ende / Validierung; `403` für andere ohne Chef-Recht; `409` Überschneidung mit vorhandener Zeit; `422` über 6 Std. am Stück ohne Pause; `423` Zeitraum gesperrt


**Beispiel** – `POST /api/time/entries` (Eintrag mit Pause (wird in 2 Einträge geteilt))


Request:
```json
{
  "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
  "description": "Bilanz Mandant Meier",
  "startedAt": "2026-11-23T08:00:00.000Z",
  "endedAt": "2026-11-23T16:30:00.000Z",
  "breaks": [
    {
      "at": "2026-11-23T12:00:00.000Z",
      "minutes": 30
    }
  ]
}
```


Antwort `201`:
```json
{
  "id": "308032f3-a999-4aeb-a8f4-80a6d1e4b42c",
  "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
  "deletedProjectName": null,
  "description": "Bilanz Mandant Meier",
  "startedAt": "2026-11-23T08:00:00.000Z",
  "endedAt": "2026-11-23T12:00:00.000Z",
  "createdAt": "2026-11-24T18:43:35.992Z",
  "createdBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "updatedAt": "2026-11-24T18:43:35.992Z",
  "updatedBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "parts": [
    {
      "id": "308032f3-a999-4aeb-a8f4-80a6d1e4b42c",
      "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
      "deletedProjectName": null,
      "description": "Bilanz Mandant Meier",
      "startedAt": "2026-11-23T08:00:00.000Z",
      "endedAt": "2026-11-23T12:00:00.000Z",
      "createdAt": "2026-11-24T18:43:35.992Z",
      "createdBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "updatedAt": "2026-11-24T18:43:35.992Z",
      "updatedBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4"
    },
    {
      "id": "2c1f2a41-9b9d-4897-9aac-080ba2a1a630",
      "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
      "deletedProjectName": null,
      "description": "Bilanz Mandant Meier",
      "startedAt": "2026-11-23T12:30:00.000Z",
      "endedAt": "2026-11-23T16:30:00.000Z",
      "createdAt": "2026-11-24T18:43:35.992Z",
      "createdBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "updatedAt": "2026-11-24T18:43:35.992Z",
      "updatedBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4"
    }
  ],
  "warnings": []
}
```


Fehlerbeispiel `422` (Fehler: über 6 Std. ohne Pause):
```json
{
  "error": "Mehr als 6 Stunden am Stück ohne Pause (8:00 h) ist nicht zulässig. Bitte eine Pause eintragen – gesetzlich mindestens 30 Minuten (ab 9 Stunden Arbeitszeit 45 Minuten)."
}
```


Fehlerbeispiel `423` (Fehler: Zeitraum gesperrt (Rückwirkungsgrenze)):
```json
{
  "error": "Der Zeitraum bis 16.11.2026 ist gesperrt (Eintrag vom 25.10.2026)"
}
```


### `PATCH /time/entries/{id}` – Zeiteintrag ändern

**Zugriff:** angemeldet (nur eigene; Chef alle)

Ändert Beginn, Ende, Mandant/Leistung oder Beschreibung. Fehlende Felder bleiben unverändert. Mit `breaks` wird der Eintrag geteilt (der erste Teil behält die `id`, weitere werden neu angelegt). Gleiche Prüfungen wie beim Anlegen (Überschneidung, Sperre, Pausenpflicht). Der Kalender nutzt das auch für Drag-&-Drop (nur Beginn/Ende, **innerhalb desselben Tages**).


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja | Eintrag |



**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `startedAt` | ISO-8601 | nein |  |
| `endedAt` | ISO-8601 | nein |  |
| `clientId` + `serviceId` | UUID | nein | nur zusammen änderbar |
| `description` | string | nein |  |
| `breaks` | wie beim Anlegen | nein |  |


**Antwort:** Der geänderte Eintrag mit `parts` und `warnings`.


**Fehler:** `404` nicht gefunden; `403` fremder Eintrag; `409` Überschneidung; `422` über 6 Std. ohne Pause; `423` gesperrt


**Beispiel** – `PATCH /api/time/entries/308032f3-a999-4aeb-a8f4-80a6d1e4b42c` (Eintrag ändern)


Request:
```json
{
  "description": "Bilanz Mandant Meier – geändert"
}
```


Antwort `200`:
```json
{
  "id": "308032f3-a999-4aeb-a8f4-80a6d1e4b42c",
  "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
  "deletedProjectName": null,
  "description": "Bilanz Mandant Meier – geändert",
  "startedAt": "2026-11-23T08:00:00.000Z",
  "endedAt": "2026-11-23T12:00:00.000Z",
  "createdAt": "2026-11-24T18:43:35.992Z",
  "createdBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "updatedAt": "2026-11-24T18:43:36.079Z",
  "updatedBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "parts": [
    {
      "id": "308032f3-a999-4aeb-a8f4-80a6d1e4b42c",
      "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "clientId": "5de1acc3-d99d-4f32-a186-e77316921de3",
    "serviceId": "0a3c1b52-77f1-4a0e-9d3a-6a5b4e1f0c11",
      "deletedProjectName": null,
      "description": "Bilanz Mandant Meier – geändert",
      "startedAt": "2026-11-23T08:00:00.000Z",
      "endedAt": "2026-11-23T12:00:00.000Z",
      "createdAt": "2026-11-24T18:43:35.992Z",
      "createdBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "updatedAt": "2026-11-24T18:43:36.079Z",
      "updatedBy": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4"
    }
  ],
  "warnings": []
}
```


### `DELETE /time/entries/{id}` – Zeiteintrag löschen

**Zugriff:** angemeldet (nur eigene; Chef alle)

Löscht einen Eintrag (endgültig). Gesperrte Tage sind nicht löschbar.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja | Eintrag |




**Antwort:** `{ ok: true }`


**Fehler:** `404` nicht gefunden; `423` gesperrt


**Beispiel** – `DELETE /api/time/entries/44c14640-2b07-4afd-bfbe-109adb2af248`


Antwort `200`:
```json
{
  "ok": true
}
```


---

## Abwesenheiten

Urlaub, Krankheit und sonstige Abwesenheiten. Alle Datumsangaben sind Kalendertage (`YYYY-MM-DD`) ohne Uhrzeit.


### `GET /absences` – Abwesenheiten auflisten

**Zugriff:** angemeldet (Chef: auch alle)

Standardmäßig die **eigenen** Abwesenheiten. Chef kann mit `all=true` alle bzw. mit `userId` die einer Person abrufen. `sickNote` ist nur bei Krankmeldungen gefüllt und nur für Chef und die Person selbst sichtbar.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `year` | Zahl | nein | nur Abwesenheiten, die dieses Jahr berühren |
| `status` | `pending` | `approved` | `rejected` | `cancelled` | nein | Filter |
| `userId` | UUID | nein | nur Chef |
| `all` | `true`|`false` | nein | nur Chef: alle Personen |



**Antwort:** Array: `id`, `userId`, `userName`, `type` (`vacation` | `sick` | `other`), `startDate`, `endDate` (YYYY-MM-DD), `halfDay`, `days` (Arbeitstage, 0.5 bei halbem Tag), `status`, `note`, `decidedAt`, `decisionNote`, `createdAt`, `sickNote` (`null` oder `{ required, confirmed, confirmedAt, confirmedByName, periodStart, periodEnd, calendarDays, afterDays }`).


**Beispiel** – `GET /api/absences?year=2026` (Eigene Abwesenheiten)


Antwort `200`:
```json
[
  {
    "id": "af772eee-7021-4506-9bbb-0177047f2717",
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "userName": "Eva Kollegin",
    "type": "vacation",
    "startDate": "2026-12-14",
    "endDate": "2026-12-18",
    "halfDay": false,
    "days": 5,
    "status": "pending",
    "note": "Weihnachtsurlaub",
    "decidedAt": null,
    "decisionNote": null,
    "createdAt": "2026-11-24T18:43:36.108Z",
    "sickNote": null
  },
  {
    "id": "eee639ff-e227-41ea-8e88-6acea5ea2c09",
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "userName": "Eva Kollegin",
    "type": "other",
    "startDate": "2026-12-10",
    "endDate": "2026-12-10",
    "halfDay": false,
    "days": 1,
    "status": "pending",
    "note": "Umzug",
    "decidedAt": null,
    "decisionNote": null,
    "createdAt": "2026-11-24T18:43:36.121Z",
    "sickNote": null
  }
]
```


### `POST /absences` – Abwesenheit beantragen / eintragen

**Zugriff:** angemeldet (Chef: auch für andere)

Legt eine Abwesenheit an. **Urlaub** von Mitarbeitern wird `pending` (muss genehmigt werden), **Krankmeldungen** und **Einträge des Chefs für andere** sind sofort `approved`. `days` wird serverseitig gerechnet: nur die **Arbeitstage der Person** (bei Teilzeit z. B. nur Di–Fr; Standard Mo–Fr) ohne gesetzliche Feiertage des Bundeslandes und betriebliche freie Tage. Regeln: nicht über den Jahreswechsel; kein Überschneiden mit anderen Anträgen; Urlaub nur im Rahmen des Kontingents (für den Chef bei Einträgen für andere nur ein Hinweis); „Sonstiges“ braucht eine Begründung (`note`, min. 3 Zeichen); halber Tag nur bei eintägigen Anträgen. **Krank während Urlaub:** Die Krankheitstage werden aus geplantem Urlaub/Sonstigem herausgenommen (Urlaub wird gekürzt, geteilt oder storniert, die Tage werden gutgeschrieben) – das steht in `adjusted`.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `type` | `vacation` | `sick` | `other` | nein | Standard `vacation` |
| `startDate` | YYYY-MM-DD | ja |  |
| `endDate` | YYYY-MM-DD | ja | nicht vor Beginn, gleiches Jahr |
| `halfDay` | boolean | nein | halber Tag (nur eintägig) |
| `note` | string, max. 500 | nein | Notiz; bei `other` Pflicht |
| `userId` | UUID | nein | nur Chef: für diese Person |


**Antwort:** `201`: die Abwesenheit (Felder wie in der Liste, plus `decidedBy`, …) und `adjusted` (Array von `{ id, type, from, to, action ("cancelled"|"shortened"|"split"), freedDays }`, nur bei Krankmeldungen gefüllt).


**Fehler:** `400` Validierung / kein Arbeitstag im Zeitraum / Kontingent überschritten / Begründung fehlt / Jahreswechsel; `403` für andere ohne Chef-Recht; `409` Überschneidung mit bestehendem Antrag


**Beispiel** – `POST /api/absences` (Urlaub für Teilzeit-Mitarbeiterin (zählt nur Di–Fr))


Request:
```json
{
  "userId": "dec171f8-b6ee-4543-a8f7-bf44c22239bf",
  "type": "vacation",
  "startDate": "2026-12-07",
  "endDate": "2026-12-23"
}
```


Antwort `201`:
```json
{
  "id": "247c3015-ec19-4b79-8658-eee98394b7c9",
  "userId": "dec171f8-b6ee-4543-a8f7-bf44c22239bf",
  "type": "vacation",
  "startDate": "2026-12-07",
  "endDate": "2026-12-23",
  "halfDay": false,
  "days": 10,
  "status": "approved",
  "note": null,
  "decidedBy": "ac84cd14-b880-4742-8ec9-c84833fc0612",
  "decidedAt": "2026-11-24T18:43:35.873Z",
  "decisionNote": null,
  "sickNoteConfirmedAt": null,
  "sickNoteConfirmedBy": null,
  "createdAt": "2026-11-24T18:43:35.873Z",
  "adjusted": []
}
```


Fehlerbeispiel `400` (Fehler: Begründung fehlt):
```json
{
  "error": "Für „Sonstiges“ ist eine Begründung erforderlich."
}
```


### `GET /absences/preview` – Vorschau der Arbeitstage

**Zugriff:** angemeldet (Chef: auch für andere)

Rechnet live, wie viele Arbeitstage ein Zeitraum hat (ohne etwas zu speichern) – für die Live-Anzeige im Formular. `holidays` sind die im Zeitraum liegenden Feiertage, die **nicht** mitgezählt werden. `overlapDays` sind bereits geplante Urlaubs-/Abwesenheitstage in diesem Zeitraum (wichtig bei Krankmeldung: sie werden gutgeschrieben).



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `from` | YYYY-MM-DD | ja |  |
| `to` | YYYY-MM-DD | ja |  |
| `halfDay` | `true`|`false` | nein | Standard false |
| `userId` | UUID | nein | nur Chef |



**Antwort:** `{ days, calendarDays, holidays: [{ date, name }], endDate, overlapDays, workdays, workdaysLabel }`. `days` zählt nur die Arbeitstage der Person (Teilzeit!); `holidays` nur Feiertage, die auf einen Arbeitstag der Person fallen; `workdays`/`workdaysLabel` = ihre Arbeitstage am Beginn des Zeitraums.


**Beispiel** – `GET /api/absences/preview?from=2026-12-07&to=2026-12-23&halfDay=false&userId=dec171f8-b6ee-4543-a8f7-bf44c22239bf` (Vorschau Teilzeit (Di–Fr): 2,5 Wochen = 10 statt 13 Tage)


Antwort `200`:
```json
{
  "days": 10,
  "calendarDays": 17,
  "holidays": [],
  "endDate": "2026-12-23",
  "overlapDays": 0,
  "workdays": "2345",
  "workdaysLabel": "Di–Fr"
}
```


### `GET /absences/balance` – Urlaubskonto

**Zugriff:** angemeldet (Chef: auch für andere)

Urlaubskonto eines Jahres: Anspruch + Übertrag − genommene (genehmigt) − beantragte (offen) = verbleibend. Kann bei Nachträgen des Chefs negativ sein.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `year` | Zahl | ja |  |
| `userId` | UUID | nein | nur Chef |



**Antwort:** `{ year, entitlement, carryover, taken, pending, remaining }` (Tage, auch halbe).


**Beispiel** – `GET /api/absences/balance?year=2026` (Urlaubskonto)


Antwort `200`:
```json
{
  "year": 2026,
  "entitlement": 30,
  "carryover": 3,
  "taken": 5,
  "pending": 5,
  "remaining": 23
}
```


### `GET /absences/team` – Teamkalender

**Zugriff:** angemeldet

Alle offenen und genehmigten Abwesenheiten im Zeitraum – für den Kalender „Wer ist wann da?“. **Datenschutz:** Für Mitarbeiter erscheint die Krankheit anderer Personen als `type: "other"` (nur „abwesend“, ohne Grund und ohne `sickNote`). Chef und die betroffene Person selbst sehen `sick`.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `from` | YYYY-MM-DD | ja |  |
| `to` | YYYY-MM-DD | ja |  |



**Antwort:** Array: `id`, `userId`, `userName`, `startDate`, `endDate`, `halfDay`, `status` (`pending`|`approved`), `type`, `sickNote`.


**Beispiel** – `GET /api/absences/team?from=2026-11-01&to=2026-12-31` (Teamkalender (Sicht Mitarbeiter: Krank erscheint als „other“))


Antwort `200`:
```json
[
  {
    "id": "fbbcc044-d9d2-4378-a0ed-d3cf4f79f1dd",
    "userId": "244ea168-5da7-4161-88a3-b3f7051725f8",
    "userName": "Lisa Süd",
    "startDate": "2026-11-23",
    "endDate": "2026-11-27",
    "halfDay": false,
    "status": "approved",
    "type": "other",
    "sickNote": null
  },
  {
    "id": "872210c9-dd1a-4c2a-b342-12d79a0e95ef",
    "userId": "bad79829-1d7d-40ac-ab00-4c3b99c0c0e4",
    "userName": "Max Muster",
    "startDate": "2026-11-30",
    "endDate": "2026-12-02",
    "halfDay": false,
    "status": "pending",
    "type": "vacation",
    "sickNote": null
  }
]
```


### `GET /absences/sick-notes` – Ausstehende AUs (Chef)

**Zugriff:** Chef

Krankheitsphasen, für die laut Einstellung eine ärztliche Bescheinigung (AU) nötig ist, aber noch nicht als eingegangen bestätigt wurde. Zusammenhängende Meldungen (auch über Wochenenden/Feiertage) zählen als eine Phase.





**Antwort:** Array `{ absenceId, userId, userName, start, end, calendarDays, afterDays }`, neueste zuerst.


**Beispiel** – `GET /api/absences/sick-notes`


Antwort `200`:
```json
[
  {
    "absenceId": "fbbcc044-d9d2-4378-a0ed-d3cf4f79f1dd",
    "userId": "244ea168-5da7-4161-88a3-b3f7051725f8",
    "userName": "Lisa Süd",
    "start": "2026-11-23",
    "end": "2026-11-27",
    "calendarDays": 5,
    "afterDays": 3
  }
]
```


### `POST /absences/{id}/sick-note` – AU bestätigen / zurücknehmen (Chef)

**Zugriff:** Chef

Bestätigt (oder widerruft), dass die AU vorliegt. Gilt für die ganze Krankheitsphase. Danach zeigt der Status „AU bestätigt“.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja | eine Krankmeldung der Phase |



**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `received` | boolean | ja | `true` = AU liegt vor, `false` = zurücknehmen |


**Antwort:** `{ ok: true, absences: <Anzahl der betroffenen Meldungen> }`


**Fehler:** `404` Krankmeldung nicht gefunden; `409` Meldung nicht mehr aktiv


**Beispiel** – `POST /api/absences/fbbcc044-d9d2-4378-a0ed-d3cf4f79f1dd/sick-note` (AU bestätigen)


Request:
```json
{
  "received": true
}
```


Antwort `200`:
```json
{
  "ok": true,
  "absences": 1
}
```


### `POST /absences/{id}/decision` – Antrag genehmigen / ablehnen (Chef)

**Zugriff:** Chef

Entscheidet über einen offenen (`pending`) Antrag.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja | Antrag |



**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `approve` | boolean | ja |  |
| `note` | string, max. 500 | nein | Begründung/Antwort an den Mitarbeiter |


**Antwort:** Die aktualisierte Abwesenheit.


**Fehler:** `404` nicht gefunden; `409` bereits entschieden


**Beispiel** – `POST /api/absences/af772eee-7021-4506-9bbb-0177047f2717/decision` (Antrag genehmigen)


Request:
```json
{
  "approve": true,
  "note": "Viel Erholung!"
}
```


Antwort `200`:
```json
{
  "id": "af772eee-7021-4506-9bbb-0177047f2717",
  "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "type": "vacation",
  "startDate": "2026-12-14",
  "endDate": "2026-12-18",
  "halfDay": false,
  "days": 5,
  "status": "approved",
  "note": "Weihnachtsurlaub",
  "decidedBy": "ac84cd14-b880-4742-8ec9-c84833fc0612",
  "decidedAt": "2026-11-24T18:43:36.301Z",
  "decisionNote": "Viel Erholung!",
  "sickNoteConfirmedAt": null,
  "sickNoteConfirmedBy": null,
  "createdAt": "2026-11-24T18:43:36.108Z"
}
```


### `POST /absences/{id}/cancel` – Stornieren / zurücknehmen (Chef)

**Zugriff:** Chef

Storniert einen offenen **oder genehmigten** Antrag (auch Krankmeldungen). **Mitarbeiter dürfen das nicht** (403). Die Tage werden gutgeschrieben; ein Termin im Office-365-Kalender wird entfernt.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja | Antrag |




**Antwort:** Die Abwesenheit mit `status: "cancelled"`.


**Fehler:** `403` kein Chef; `404` nicht gefunden; `409` bereits storniert/abgelehnt


**Beispiel** – `POST /api/absences/af772eee-7021-4506-9bbb-0177047f2717/cancel` (Chef storniert)


Antwort `200`:
```json
{
  "id": "af772eee-7021-4506-9bbb-0177047f2717",
  "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "type": "vacation",
  "startDate": "2026-12-14",
  "endDate": "2026-12-18",
  "halfDay": false,
  "days": 5,
  "status": "cancelled",
  "note": "Weihnachtsurlaub",
  "decidedBy": "ac84cd14-b880-4742-8ec9-c84833fc0612",
  "decidedAt": "2026-11-24T18:43:36.301Z",
  "decisionNote": "Viel Erholung!",
  "sickNoteConfirmedAt": null,
  "sickNoteConfirmedBy": null,
  "createdAt": "2026-11-24T18:43:36.108Z"
}
```


Fehlerbeispiel `403` (Fehler: Mitarbeiter dürfen nicht stornieren):
```json
{
  "error": "Anträge kann nur der Chef stornieren"
}
```


---

## Auswertungen & Kontrolle

Stunden, Überstundenkonto und die Prüfung nach dem Arbeitszeitgesetz.


### `GET /reports/summary` – Stunden auswerten

**Zugriff:** angemeldet (Mitarbeiter: nur eigene)

Summiert Stunden eines Zeitraums, gruppiert nach `client` (Standard), `service`, `user` oder `day`. Archivierte Mandanten erscheinen mit „(archiviert)“, Einträge ohne Zuordnung als „Ohne Zuordnung“ / „Name (archiviert)“.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `from` | YYYY-MM-DD | ja |  |
| `to` | YYYY-MM-DD | ja | inklusive |
| `groupBy` | `project`|`user`|`day` | nein | Standard `project` |
| `userId` | UUID | nein | nur Chef |
| `clientId` | UUID | `none` | nein | Filter |
| `serviceId` | UUID | nein | Filter |



**Antwort:** `{ groups: [{ key, label, hours }], totals: { hours } }` (Stunden mit 2 Nachkommastellen).


**Beispiel** – `GET /api/reports/summary?from=2026-11-01&to=2026-11-30&groupBy=project`


Antwort `200`:
```json
{
  "groups": [
    {
      "key": "5de1acc3-d99d-4f32-a186-e77316921de3",
      "label": "Jahresabschluss",
      "hours": 24
    },
    {
      "key": "72d3f808-effa-45ec-ba90-e8b087de628b",
      "label": "Lohnbuchhaltung",
      "hours": 16
    }
  ],
  "totals": {
    "hours": 47.17
  }
}
```


### `GET /reports/csv` – CSV-Export

**Zugriff:** angemeldet (Mitarbeiter: nur eigene)

Alle Zeiteinträge des Zeitraums als CSV (Semikolon, UTF-8 mit BOM, deutsches Zahlenformat; Excel-tauglich). Header `Content-Disposition: attachment`. Spalten: Datum, Mitarbeiter, Mandant, Leistung, Beschreibung, Beginn, Ende, Stunden. In der App z. B. über das Share-Sheet teilen.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `from` | YYYY-MM-DD | ja |  |
| `to` | YYYY-MM-DD | ja |  |
| `userId` | UUID | nein | nur Chef |
| `clientId` | UUID | `none` | nein |  |
| `serviceId` | UUID | nein |  |



**Antwort:** `text/csv`


**Beispiel** – `GET /api/reports/csv?from=2026-11-01&to=2026-11-30`


Antwort `200`:
```json
Datum;Mitarbeiter;Mandant;Leistung;Beschreibung;Beginn;Ende;Stunden
2026-11-17;"Eva Kollegin";"Jahresabschluss";"Bilanz Mandant Meier";09:00;13:00;4,00
2026-11-17;"Eva Kollegin";"Jahresabschluss";"Bilanz Mandant Meier";13:30;17:30;4,00
2026-11-18;"Eva Kollegin";"Lohnbuchhaltung";"Lohnabrechnung";09:00;13:00;4,00
2026-11-18;"Eva Kollegin";"Lohnbuchhaltung";"Lohnabrechnung";13:30;17:30;4,00
2026-11-20;"
```


### `GET /reports/overtime` – Überstundenkonto

**Zugriff:** angemeldet (Chef: auch für andere)

Monat für Monat: Soll (nur an den Arbeitstagen der Person: Wochenstunden ÷ Anzahl der Arbeitstage pro Woche, ohne Feiertage und betriebliche freie Tage; bei Monatskontingent anteilig; Abwesenheit mindert das Soll – an freien Wochentagen gibt es kein Soll, **Arbeit dort zählt als Plusstunden**), Ist (erfasste Stunden), Saldo und laufender Kontostand inkl. Anfangssaldo. Der laufende Monat zählt bis heute.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `userId` | UUID | nein | nur Chef |
| `through` | YYYY-MM-DD | nein | bis zu diesem Tag (höchstens heute) |



**Antwort:** `{ userId, userName, openingHours, through, months: [{ month (YYYY-MM), workingDays, absenceDays, targetHours, actualHours, balanceHours, cumulativeHours }], balanceHours }`


**Beispiel** – `GET /api/reports/overtime` (Überstundenkonto)


Antwort `200`:
```json
{
  "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "userName": "Eva Kollegin",
  "openingHours": 0,
  "through": "2026-11-24",
  "months": [
    {
      "month": "2026-01",
      "workingDays": 20,
      "absenceDays": 0,
      "targetHours": 160,
      "actualHours": 0,
      "balanceHours": -160,
      "cumulativeHours": -160
    },
    {
      "month": "2026-02",
      "workingDays": 20,
      "absenceDays": 0,
      "targetHours": 160,
      "actualHours": 0,
      "balanceHours": -160,
      "cumulativeHours": -320
    }
  ],
  "balanceHours": -1560.83
}
```


### `GET /compliance` – Zeitverstöße nach Arbeitszeitgesetz

**Zugriff:** angemeldet (Mitarbeiter: nur eigene; Chef: alle)

Prüft die Zeiten nach dem Arbeitszeitgesetz: Pause (mehr als 6 h → 30 Min., mehr als 9 h → 45 Min.; Pausen ab 15 Min.), nicht über 6 h am Stück, höchstens 10 h/Tag, mindestens 11 h Ruhezeit zwischen zwei Tagen. Die Pause ergibt sich aus Lücken zwischen den Einträgen eines Tages.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `from` | YYYY-MM-DD | nein | Standard: heute − 90 Tage |
| `to` | YYYY-MM-DD | nein | Standard: heute |
| `userId` | UUID | nein | nur Chef |



**Antwort:** `{ from, to, issues: [{ userId, userName, date, code, message, workHours }] }`; `code` ∈ `no_break`, `break_short`, `long_stretch`, `max_hours`, `rest_short`.


**Fehler:** `403` userId einer anderen Person ohne Chef-Recht


**Beispiel** – `GET /api/compliance?from=2026-10-01&to=2026-11-30`


Antwort `200`:
```json
{
  "from": "2026-10-01",
  "to": "2026-11-30",
  "issues": [
    {
      "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
      "userName": "Eva Kollegin",
      "date": "2026-11-20",
      "code": "break_short",
      "message": "Pause zu kurz: 20 statt mindestens 30 Minuten bei 7:10 h Arbeitszeit",
      "workHours": 7.17
    }
  ]
}
```


### `GET /overview/team` – Teamübersicht (Chef)

**Zugriff:** Chef

Pro aktivem Mitarbeiter: Überstundenkonto (aktuell und letzte Monate), Urlaubskonto des laufenden Jahres, Zahl ausstehender AUs und der Zeitverstöße der letzten 90 Tage. Datengrundlage der Seiten „Team“ und „Kontrolle“.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `months` | 1–12 | nein | Anzahl Monate Verlauf, Standard 6 |



**Antwort:** `{ year, today, users: [{ id, name, role, overtime: { balanceHours, months: [{ month, balanceHours, cumulativeHours }] }, vacation: { year, entitlement, carryover, taken, pending, remaining }, sickNotesMissing, issueCount, issuesByCode }] }`


**Beispiel** – `GET /api/overview/team?months=3`


Antwort `200`:
```json
{
  "year": 2026,
  "today": "2026-11-24",
  "users": [
    {
      "id": "ac84cd14-b880-4742-8ec9-c84833fc0612",
      "name": "Administrator",
      "role": "chef",
      "overtime": {
        "balanceHours": -8,
        "months": [
          {
            "month": "2026-11",
            "balanceHours": -8,
            "cumulativeHours": -8
          }
        ]
      },
      "vacation": {
        "year": 2026,
        "entitlement": 30,
        "carryover": 0,
        "taken": 0,
        "pending": 0,
        "remaining": 30
      },
      "sickNotesMissing": 0,
      "issueCount": 0,
      "issuesByCode": {}
    },
    {
      "id": "dec171f8-b6ee-4543-a8f7-bf44c22239bf",
      "name": "Anna Teilzeit",
      "role": "ma",
      "overtime": {
        "balanceHours": -1448,
        "months": [
          {
            "month": "2026-09",
            "balanceHours": -144,
            "cumulativeHours": -1200
          },
          {
            "month": "2026-10",
            "balanceHours": -144,
            "cumulativeHours": -1344
          }
        ]
      },
      "vacation": {
        "year": 2026,
        "entitlement": 24,
        "carryover": 0,
        "taken": 10,
        "pending": 0,
        "remaining": 14
      },
      "sickNotesMissing": 0,
      "issueCount": 0,
      "issuesByCode": {}
    }
  ]
}
```


---

## Benutzer, Sollzeit & Urlaubsanspruch

Stammdaten der Mitarbeiter. Schreibende Endpunkte sind Chef-only.


### `GET /users` – Benutzer auflisten

**Zugriff:** angemeldet

Chef: alle Benutzer mit vollen Stammdaten. **Mitarbeiter** bekommen von Kollegen nur `id`, `name`, `active` (für den Teamkalender), von sich selbst die vollen Daten. `state` ist das **eigene** Bundesland (`null` = wie die Firma), `effectiveState` das tatsächlich geltende. `weeklyHours`/`monthlyHours`: aktuelle Sollzeit (genau eines von beiden gesetzt).





**Antwort:** Array `{ id, email, name, role, state, effectiveState, employmentStart, openingOvertimeHours, active, weeklyHours, monthlyHours, workdays, workdaysLabel }`. `workdays` = aktuelle Arbeitstage (z. B. `2345`), `workdaysLabel` = lesbar („Di–Fr“).


**Beispiel** – `GET /api/users` (Sicht Mitarbeiter: Kollegen nur mit Namen)


Antwort `200`:
```json
[
  {
    "id": "ac84cd14-b880-4742-8ec9-c84833fc0612",
    "name": "Administrator",
    "active": true
  },
  {
    "id": "dec171f8-b6ee-4543-a8f7-bf44c22239bf",
    "name": "Anna Teilzeit",
    "active": true
  }
]
```


Fehlerbeispiel `401` (Fehler: nicht angemeldet):
```json
{
  "error": "Nicht angemeldet"
}
```


### `GET /users/workdays` – Arbeitstage aller Benutzer

**Zugriff:** angemeldet

Die Arbeitstage (nur Wochentage, **keine Stunden**) aller aktiven Benutzer über die Zeit – für Anzeigen wie „arbeitet nicht (Teilzeit)“ im Teamkalender. Pro Benutzer eine Liste von Gültigkeitsständen: Es gilt der letzte Eintrag mit `validFrom` ≤ Datum (vor dem ersten gilt der erste). Wochentage als Ziffern `1` (Mo) … `7` (So).





**Antwort:** Array `{ userId, schedule: [{ validFrom, workdays }] }`


**Beispiel** – `GET /api/users/workdays` (Arbeitstage aller Benutzer (nur Wochentage))


Antwort `200`:
```json
[
  {
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "schedule": [
      {
        "validFrom": "2026-01-05",
        "workdays": "12345"
      }
    ]
  },
  {
    "userId": "bad79829-1d7d-40ac-ab00-4c3b99c0c0e4",
    "schedule": [
      {
        "validFrom": "2026-01-05",
        "workdays": "12345"
      }
    ]
  }
]
```


### `POST /users` – Mitarbeiter anlegen (Chef)

**Zugriff:** Chef

Legt einen Benutzer an inkl. erster Sollzeit (gültig ab Eintritt) und Urlaubsanspruch für das laufende Jahr.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `email` | string | ja | eindeutig |
| `name` | string | ja |  |
| `role` | `chef`|`ma` | ja |  |
| `state` | Bundesland-Kürzel | null | ja | `null` = wie die Firma |
| `employmentStart` | YYYY-MM-DD | ja | Start des Überstundenkontos |
| `password` | string, min. 10 | ja | Start-Passwort |
| `weeklyHours` | 0–80 | nein | Wochenstunden (Standard 40) – oder: |
| `monthlyHours` | 0–300 | nein | Monatsstunden (Monatskontingent); nicht beides |
| `workdays` | string aus Ziffern 1–7 | nein | **Arbeitstage (Teilzeit)** als ISO-Wochentage: `1` = Mo … `7` = So, z. B. `2345` = Di–Fr. Standard `12345` (Mo–Fr). Urlaub, Krankheit und Soll zählen nur an diesen Tagen. |
| `vacationDays` | 0–366 | nein | Urlaubstage laufendes Jahr, Standard 30 |
| `openingOvertimeHours` | Zahl | nein | Anfangssaldo, Standard 0 |
| `active` | boolean | nein | Standard true |


**Antwort:** `201`: der Benutzer.


**Fehler:** `400` Validierung; `409` E-Mail bereits vergeben


**Beispiel** – `POST /api/users` (Mitarbeiter anlegen)


Request:
```json
{
  "email": "eva@example.com",
  "name": "Eva Kollegin",
  "role": "ma",
  "state": null,
  "employmentStart": "2026-01-05",
  "weeklyHours": 40,
  "password": "••••••••••"
}
```


Antwort `201`:
```json
{
  "id": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "email": "eva@example.com",
  "name": "Eva Kollegin",
  "role": "ma",
  "state": null,
  "employmentStart": "2026-01-05",
  "openingOvertimeHours": 0,
  "active": true,
  "effectiveState": "NW",
  "weeklyHours": 40,
  "monthlyHours": null,
  "workdays": "12345",
  "workdaysLabel": "Mo–Fr"
}
```


Fehlerbeispiel `409` (E-Mail schon vergeben):
```json
{
  "error": "Diese E-Mail-Adresse ist bereits vergeben"
}
```


### `PATCH /users/{id}` – Mitarbeiter ändern – alles in einem Aufruf (Chef)

**Zugriff:** Chef

Ändert Stammdaten und optional **den kompletten Sollzeit-Verlauf** (`schedules` ersetzt die Liste) sowie Urlaubsansprüche je Jahr (`entitlements`) – alles in **einer Transaktion** (ganz oder gar nicht). Man kann sich nicht selbst deaktivieren oder herabstufen. Ein neues Passwort beendet die Sitzungen der Person.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja |  |



**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `email, name, role, state, employmentStart, openingOvertimeHours, active` | wie beim Anlegen | nein | alle optional |
| `password` | string, min. 10 | nein | neues Passwort |
| `schedules` | [{ validFrom, weeklyHours | monthlyHours, workdays? }] | nein | vollständiger Verlauf, min. 1 Eintrag, jedes Datum einmal; `workdays` (Standard `12345`) = Arbeitstage ab diesem Datum |
| `entitlements` | [{ year, days, carryover }] | nein | Ansprüche je Jahr (aktualisieren/ergänzen) |


**Antwort:** Der Benutzer.


**Fehler:** `400` Validierung / Selbstschutz; `404` nicht gefunden; `409` E-Mail vergeben


**Beispiel** – `PATCH /api/users/244ea168-5da7-4161-88a3-b3f7051725f8` (Alles in einem Aufruf speichern)


Request:
```json
{
  "name": "Lisa Süd",
  "state": null,
  "schedules": [
    {
      "validFrom": "2026-01-05",
      "weeklyHours": 30
    }
  ],
  "entitlements": [
    {
      "year": 2026,
      "days": 28,
      "carryover": 0
    }
  ]
}
```


Antwort `200`:
```json
{
  "id": "244ea168-5da7-4161-88a3-b3f7051725f8",
  "email": "lisa@example.com",
  "name": "Lisa Süd",
  "role": "ma",
  "state": null,
  "employmentStart": "2026-01-05",
  "openingOvertimeHours": 0,
  "active": true,
  "effectiveState": "NW",
  "weeklyHours": 30,
  "monthlyHours": null,
  "workdays": "12345",
  "workdaysLabel": "Mo–Fr"
}
```


### `GET /users/{id}/schedules` – Sollzeit-Verlauf

**Zugriff:** angemeldet (eigene; Chef alle)

Sollzeit mit Gültigkeitsbeginn, aufsteigend. Pro Eintrag genau eines von `weeklyHours`/`monthlyHours`; `workdays` = Arbeitstage ab diesem Datum (Teilzeit).


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja |  |




**Antwort:** Array `{ userId, validFrom, weeklyHours, monthlyHours, workdays }`


**Beispiel** – `GET /api/users/3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4/schedules`


Antwort `200`:
```json
[
  {
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "validFrom": "2026-01-05",
    "weeklyHours": 40,
    "monthlyHours": null,
    "workdays": "12345"
  },
  {
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "validFrom": "2026-07-01",
    "weeklyHours": 32,
    "monthlyHours": null,
    "workdays": "12345"
  }
]
```


### `PUT /users/{id}/schedules/{validFrom}` – Sollzeit setzen (Chef)

**Zugriff:** Chef

Legt die Sollzeit ab einem Datum an oder ersetzt sie (einzeln; in der Oberfläche wird meist `PATCH /users/{id}` genutzt).


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja |  |
| `validFrom` | YYYY-MM-DD | ja |  |



**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `weeklyHours` | 0–80 | nein | oder |
| `monthlyHours` | 0–300 | nein | genau eines von beiden |
| `workdays` | string aus Ziffern 1–7 | nein | Arbeitstage ab diesem Datum (Standard `12345`) |


**Antwort:** Der Eintrag. Die Tage bestehender Abwesenheiten werden neu gerechnet.


**Beispiel** – `PUT /api/users/3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4/schedules/2026-07-01` (Sollzeit ab Datum ändern)


Request:
```json
{
  "weeklyHours": 32
}
```


Antwort `200`:
```json
{
  "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
  "validFrom": "2026-07-01",
  "weeklyHours": 32,
  "monthlyHours": null,
  "workdays": "12345"
}
```


### `GET /users/{id}/entitlements` – Urlaubsansprüche je Jahr

**Zugriff:** angemeldet (eigene; Chef alle)

Ansprüche und Übertrag je Jahr.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja |  |




**Antwort:** Array `{ userId, year, days, carryover }`


**Beispiel** – `GET /api/users/3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4/entitlements`


Antwort `200`:
```json
[
  {
    "userId": "3bf4a3d9-72bf-4c1c-9364-84d10b02f0a4",
    "year": 2026,
    "days": 30,
    "carryover": 3
  }
]
```


### `PUT /users/{id}/entitlements/{year}` – Urlaubsanspruch setzen (Chef)

**Zugriff:** Chef

Setzt Anspruch und Übertrag eines Jahres.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja |  |
| `year` | 2000–2100 | ja |  |



**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `days` | 0–366 | ja | Urlaubstage |
| `carryover` | 0–366 | nein | Übertrag aus dem Vorjahr, Standard 0 |


**Antwort:** Der Eintrag.


**Beispiel** – `PUT /api/users/dec171f8-b6ee-4543-a8f7-bf44c22239bf/entitlements/2026` (Teilzeit: anteiliger Urlaubsanspruch)


Request:
```json
{
  "days": 24
}
```


Antwort `200`:
```json
{
  "userId": "dec171f8-b6ee-4543-a8f7-bf44c22239bf",
  "year": 2026,
  "days": 24,
  "carryover": 0
}
```


---

## Mandanten, Feiertage & Einstellungen

Stammdaten und firmenweite Einstellungen.


### Mandanten & Leistungen

Jede Zeit gehört zu **einem Mandanten und einer Leistung** (Pflicht beim Erfassen). „Intern“ ist ein besonderer Mandant (`kind: "internal"`, ohne Nummer), dessen Leistungen die internen Kategorien sind (Schulung, Verwaltung, Akquise, Team & Organisation, Ohne Kategorie). Jeder Mandant (`kind: "client"`, `number` = DATEV-Mandantennummer, eindeutig) hat Leistungen (Standard: Buchhaltung, Jahresabschluss, Lohn & Gehalt, Steuererklärungen, Beratung); später kommen beide aus dem DATEV-Sync (`source: "datev"`).

**`GET /clients`** (angemeldet) – Query `q` (Nummer oder Name, Teiltreffer), `limit` (Standard 30, max. 100), `offset`, `inactive=1` (auch archivierte). Antwort: `{ items: [{ id, kind, number, name, active, source, serviceCount }], total, hasMore }`. Jeder Mandant hat optional einen Betreuer (`ownerId`, `ownerName`); `mine: true` = gehört der angemeldeten Person, `mine=1` als Query zeigt nur eigene (plus Intern). Sortierung: Intern, eigene Mandanten, dann Treffergüte, dann Name. Gedacht für ein Suchfeld mit Nachladen (800+ Mandanten).

**`GET /clients/recent`** – bis zu 8 Kombinationen `{ clientId, serviceId, clientName, clientNumber, kind, serviceName, reason }`: zuerst die zuletzt gebuchten (`reason: "recent"`), mit wenig Verlauf aufgefüllt durch eigene Mandanten mit ihrer ersten Leistung (`reason: "own"`).

**`GET /clients/{id}/services`** – `[{ id, name, sort, active, entryCount }]`; Chef kann mit `?all=1` archivierte einschließen.

**Chef:** `POST /clients { name, number?, ownerId? }` (409 `name_taken` bei doppelter Nummer), `PATCH /clients/{id} { name?, number?, active?, ownerId? }`, `DELETE /clients/{id}` (409, wenn gebucht oder „Intern“ – dann archivieren), `POST /clients/{id}/services { name }`, `PATCH|DELETE /clients/{id}/services/{sid}`, `POST /clients/demo { count? }` (Testmandanten ab Nr. 10001, reihum den aktiven Kollegen als Betreuer zugeordnet), `DELETE /clients/demo` → `{ deleted, archived }`.

### `GET /states` – Bundesländer

**Zugriff:** angemeldet

Die 16 Bundesländer mit Kürzel (`BW`, `BY`, `BE`, `BB`, `HB`, `HH`, `HE`, `MV`, `NI`, `NW`, `RP`, `SL`, `SN`, `ST`, `SH`, `TH`).





**Antwort:** Array `{ code, name }`


**Beispiel** – `GET /api/states`


Antwort `200`:
```json
[
  {
    "code": "BW",
    "name": "Baden-Württemberg"
  },
  {
    "code": "BY",
    "name": "Bayern"
  }
]
```


### `GET /holidays` – Feiertage

**Zugriff:** angemeldet

Gesetzliche Feiertage eines Jahres für ein Bundesland (berechnet, ohne externe Quelle) plus betriebliche freie Tage (Brückentage, Betriebsferien). Ohne `state` gilt das wirksame Bundesland des Benutzers. Betriebliche Tage haben `kind: "company"` und eine `id`.



**Query-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `year` | 1990–2100 | ja |  |
| `state` | Kürzel | nein | Standard: eigenes wirksames Bundesland |



**Antwort:** Array `{ date, name, kind ("statutory"|"company"), id? }`, nach Datum sortiert.


**Beispiel** – `GET /api/holidays?year=2026` (Feiertage (Bundesland des Benutzers))


Antwort `200`:
```json
[
  {
    "date": "2026-01-01",
    "name": "Neujahr",
    "kind": "statutory"
  },
  {
    "date": "2026-04-03",
    "name": "Karfreitag",
    "kind": "statutory"
  }
]
```


### `POST /holidays/company` – Betrieblichen freien Tag anlegen (Chef)

**Zugriff:** Chef

Legt einen freien Tag für alle an (oder ändert den Namen). Die Tage bestehender Abwesenheiten werden neu gerechnet.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `date` | YYYY-MM-DD | ja |  |
| `name` | string, 1–120 | ja |  |


**Antwort:** `201`: `{ id, date, name }`


**Beispiel** – `POST /api/holidays/company`


Request:
```json
{
  "date": "2026-12-24",
  "name": "Heiligabend (Betriebsruhe)"
}
```


Antwort `201`:
```json
{
  "id": "ea890333-4bb0-42d5-af01-f9b713357782",
  "date": "2026-12-24",
  "name": "Heiligabend (Betriebsruhe)"
}
```


### `DELETE /holidays/company/{id}` – Betrieblichen freien Tag löschen (Chef)

**Zugriff:** Chef

Löscht den Tag; die Tage bestehender Abwesenheiten werden neu gerechnet.


**Pfad-Parameter**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `id` | UUID | ja |  |




**Antwort:** `{ ok: true }`


**Beispiel** – `DELETE /api/holidays/company/ccb5d6d3-c5df-4eb7-8da8-1e46486c2afd`


Antwort `200`:
```json
{
  "ok": true
}
```


### `GET /settings` – Einstellungen lesen

**Zugriff:** angemeldet

Firmenweite Einstellungen. Alle Benutzer dürfen sie lesen, weil die Oberfläche z. B. die Sperre anzeigt. `effectiveLockedUntil` ist das Datum, bis einschließlich dessen Zeiten gesperrt sind (Maximum aus `lockedUntil` und der Rückwirkungsgrenze `pastDaysLimit`); `null` = nichts gesperrt.





**Antwort:** `{ id, lockedUntil, pastDaysLimit, chefBypassLock, companyName, companyState, sickNoteAfterDays, effectiveLockedUntil }`


**Beispiel** – `GET /api/settings` (Einstellungen lesen (alle))


Antwort `200`:
```json
{
  "id": 1,
  "lockedUntil": null,
  "pastDaysLimit": null,
  "chefBypassLock": false,
  "companyName": "Steuer-Pause",
  "companyState": "NW",
  "sickNoteAfterDays": 3,
  "effectiveLockedUntil": null
}
```


### `PUT /settings` – Einstellungen speichern (Chef)

**Zugriff:** Chef

Alle Felder optional (nur gesendete werden geändert). Eine Änderung von `companyState` rechnet die Tage bestehender Abwesenheiten neu.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `companyName` | string, 1–120 | nein | Firmenname |
| `companyState` | Kürzel | nein | Bundesland der Firma = Standard für die Feiertage aller Mitarbeiter ohne eigenes |
| `lockedUntil` | YYYY-MM-DD | null | nein | Zeiten bis einschließlich diesem Tag sperren |
| `pastDaysLimit` | 0–3650 | null | nein | nur die letzten N Tage dürfen bearbeitet werden; `null` = unbegrenzt |
| `chefBypassLock` | boolean | nein | Chef darf trotz Sperre bearbeiten |
| `sickNoteAfterDays` | 1–30 | null | nein | AU nötig, wenn die Krankheit länger als so viele Kalendertage dauert; `null` = nie |


**Antwort:** Die Einstellungen (wie `GET`).


**Fehler:** `403` kein Chef


**Beispiel** – `PUT /api/settings` (Einstellungen speichern (Chef))


Request:
```json
{
  "companyName": "Pause Steuerberatungsgesellschaft mbH",
  "companyState": "BE",
  "pastDaysLimit": 7,
  "lockedUntil": null,
  "chefBypassLock": false,
  "sickNoteAfterDays": 3
}
```


Antwort `200`:
```json
{
  "id": 1,
  "lockedUntil": null,
  "pastDaysLimit": 7,
  "chefBypassLock": false,
  "companyName": "Pause Steuerberatungsgesellschaft mbH",
  "companyState": "BE",
  "sickNoteAfterDays": 3,
  "effectiveLockedUntil": "2026-11-16"
}
```


Fehlerbeispiel `403` (Fehler: kein Chef):
```json
{
  "error": "Keine Berechtigung"
}
```


### `GET /integrations/m365` – Office-365-Anbindung: Status (Chef)

**Zugriff:** Chef

Status der optionalen Kalender-Anbindung (Microsoft Graph). Das Client-Secret wird nie ausgeliefert (`hasSecret`). Genehmigte Abwesenheiten erscheinen als ganztägige Termine in einem gemeinsamen Kalender („Name – Urlaub“, sonst „Name – abwesend“).





**Antwort:** `{ enabled, tenantId, clientId, hasSecret, mailbox, lastSyncAt, lastError, eventCount }`


**Beispiel** – `GET /api/integrations/m365`


Antwort `200`:
```json
{
  "enabled": false,
  "tenantId": "",
  "clientId": "",
  "hasSecret": false,
  "mailbox": "",
  "lastSyncAt": null,
  "lastError": null,
  "eventCount": 0
}
```


### `PUT /integrations/m365` – Office-365-Anbindung speichern (Chef)

**Zugriff:** Chef

Speichert die Zugangsdaten (Secret verschlüsselt, AES-256-GCM). Leeres/fehlendes `clientSecret` behält das vorhandene.




**Request-Body (JSON)**

| Name | Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `enabled` | boolean | ja |  |
| `tenantId` | string | ja | Verzeichnis-ID |
| `clientId` | string | ja | Anwendungs-ID |
| `clientSecret` | string | nein | nur bei Änderung |
| `mailbox` | E-Mail | ja | Postfach des Shared-Kalenders |


**Antwort:** Status (wie `GET`).


**Fehler:** `400` Pflichtfelder fehlen


### `POST /integrations/m365/test` – Office-365-Verbindung testen (Chef)

**Zugriff:** Chef

Prüft Anmeldung und Zugriff auf den Kalender.





**Antwort:** `{ ok, message?, calendarName? }`


**Beispiel** – `POST /api/integrations/m365/test` (Verbindung testen (noch nicht eingerichtet))


Antwort `200`:
```json
{
  "ok": false,
  "message": "Bitte zuerst alle Felder ausfüllen, die Anbindung aktivieren und speichern."
}
```


### `POST /integrations/m365/sync` – Office-365-Abgleich starten (Chef)

**Zugriff:** Chef

Gleicht alle Abwesenheiten mit dem Kalender ab (läuft zusätzlich stündlich automatisch).





**Antwort:** `{ created, updated, deleted, unchanged, failed, error, status }`


**Fehler:** `400` Anbindung nicht aktiv


## Rechte und Aufgaben-Boards

Jeder Benutzer hat eine **Rolle** (`chef` / `ma`). Zusätzlich gibt es **Rechte** je Benutzer (aktuell `boards` = Aufgaben-Boards); die Rolle `chef` hat standardmäßig alle Rechte; ein Chef kann sich Rechte aber auch abschalten (sobald eine Auswahl gespeichert ist, gilt sie). `GET /auth/me` liefert die wirksamen Rechte in `permissions`. Ohne das Recht antworten alle `/boards`-Endpunkte mit `403`.

### `GET /permissions` – Rechte aller Benutzer (Chef)

Antwort: `{ permissions: [{ key, label, description }], users: [{ id, name, email, role, active, permissions, effective }] }` (`permissions` = zusätzlich vergebene, `effective` = wirksame Rechte).

### `PUT /users/{id}/permissions` – Rechte eines Benutzers setzen (Chef)

Body: `{ permissions: ["boards"] }` (vollständige Liste). Unbekannte Schlüssel → `400`. Antwort: `{ id, role, permissions, effective }`. Die Rolle ändert man weiter mit `PATCH /users/{id}` (`role`).

### Boards

**Zugriff:** Benutzer mit dem Recht `boards`. Ein Board ist **privat** (nur Besitzer und eingeladene Mitarbeiter; für alle anderen `404`, auch für Chefs) oder **öffentlich** (alle mit dem Recht dürfen Spalten und Karten bearbeiten). Name, Sichtbarkeit, Mitarbeiter und Löschen darf nur der **Besitzer**. Verantwortliche einer Karte müssen Zugriff auf das Board haben.

| Endpunkt | Zweck |
|---|---|
| `GET /boards` | Boards, die ich sehen darf: `[{ id, name, description, visibility, ownerId, ownerName, role: owner/member/public, cardCount, openCount, memberCount, updatedAt }]` |
| `GET /boards/my-tasks` | Offene Karten, für die ich verantwortlich bin (nach Frist) |
| `GET /boards/people` | Personen, die ich einladen kann |
| `POST /boards` | Anlegen `{ name, description?, visibility? }` (privat; Spalten „To do“, „In Arbeit“, „Erledigt“) |
| `GET /boards/{id}` | Komplettes Board: `{ board, members, people, columns, cards }` (Karten mit `assigneeIds`) |
| `PATCH /boards/{id}` | Besitzer: `{ name?, description?, visibility? }` |
| `PUT /boards/{id}/members` | Besitzer: `{ userIds }` – Mitarbeiter am privaten Board |
| `DELETE /boards/{id}` | Besitzer: Board samt Karten löschen |
| `POST /boards/{id}/columns` | Spalte `{ name }` |
| `PUT /boards/{id}/columns/order` | Reihenfolge `{ ids }` |
| `PATCH` / `DELETE /boards/{id}/columns/{columnId}` | Umbenennen / löschen – die Karten der Spalte werden **nicht** gelöscht, sondern haben danach `columnId: null` („Ohne Zuordnung“) |
| `POST /boards/{id}/cards` | Karte `{ columnId?, title, description?, dueDate?, color?, assigneeIds? }` – ohne `columnId` (oder `null`) landet sie **„Ohne Zuordnung“** |
| `PATCH` / `DELETE /boards/{id}/cards/{cardId}` | Ändern (auch `done`) / löschen |
| `POST /boards/{id}/cards/{cardId}/move` | Verschieben `{ columnId, index }` – `columnId: null` = „Ohne Zuordnung“ |

Karten-Farben: `red`, `amber`, `green`, `blue`, `violet` (oder `null`).


## API-Schlüssel (Teamleitung)

Für Automatisierungen (n8n, Skripte) gibt es **API-Schlüssel** statt Passwort. Ein Schlüssel beginnt mit `spk_` und wird wie ein Token gesendet: `Authorization: Bearer spk_…`. Er handelt **als die Person, die ihn erstellt hat** (Teamleitung, voller Zugriff); ist diese Person nicht mehr aktiv oder keine Teamleitung, funktioniert er nicht mehr. Der Schlüssel wird nur als SHA-256-Hash gespeichert und **nur beim Anlegen im Klartext** gezeigt.

| Endpunkt | Zweck |
|---|---|
| `GET /api-keys` | Alle Schlüssel (jede Teamleitung sieht alle): `[{ id, name, prefix, createdAt, lastUsedAt, createdBy, createdByName }]` – nie der Schlüssel selbst |
| `POST /api-keys` | `{ name }` → `201 { …, key }` (Klartext **einmalig**) |
| `DELETE /api-keys/{id}` | Widerrufen (jede Teamleitung); wirkt sofort |

Die Verwaltung der Schlüssel ist **nur mit einer Anmeldung** möglich, nicht mit einem Schlüssel (`403`). Web: *Einstellungen → API-Schlüssel*.


## Arbeitsvertrag ohne Zeitbindung (Provision)

Personen mit Provisions-Vertrag haben **`timeBinding: false`** (Standard `true`). Sie erfassen weiterhin Zeiten (gesetzliche bzw. interne Pflicht; Pausen- und Höchstarbeitszeit-Prüfung gilt weiter), es gibt aber **kein Soll und keine Überstunden**. Das Merkmal steht in `GET /users`, `POST/PATCH /users/{id}` (`timeBinding`), `GET /auth/me` und Token-Login (`timeBinding`), `GET /overview/team` (je Benutzer) und `GET /reports/overtime` (`timeBinding`). Clients zeigen Überstunden bei `timeBinding: false` **ausgegraut mit Info-Symbol** statt Zahlen (Text: „Arbeitsvertrag ohne Zeitbindung (z. B. Provision) …“); die Zahlen im Bericht sind dann nicht aussagekräftig.

## Rechnungen (Recht `invoices`)

Alle Endpunkte unter `/api/invoicing/…` erfordern das Recht **Rechnungen** (Einstellungen → Rechte). Einstellungen speichern und Vorschau sind nur für Chefs.

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/invoicing/readiness` | `{ready, missing[]}` – ob die Pflichtangaben für Rechnungen in den Einstellungen vollständig sind (sonst sind `POST /invoicing/invoices` und `/duplicate` mit 400 gesperrt) |
| GET/PUT | `/invoicing/settings` | Firmendaten, Bank, Nummernmuster, Standardwerte, Design (Zähler bleiben serverseitig) |
| POST | `/invoicing/preview-pdf` | PDF-Vorschau mit `{design?, settings?}` |
| GET/POST/PATCH/DELETE | `/invoicing/customers[/:id]` | Kunden (Nummer K-1001 …; Löschen → 409, wenn Rechnungen existieren) |
| GET/POST/PATCH/DELETE | `/invoicing/services[/:id]` | Leistungen: `fixed`, `hourly`, `stbvv` (Tabelle A/B/C, Zehntel von/bis/Standard, Gegenstandswert-Bezeichnung, Mindestwert) |
| GET | `/invoicing/standard-services` | Standardkatalog nach StBVV (Steuererklärungen, Buchführung, Lohn, Jahresabschluss, Auslagen, Vorlagen wie BWA) |
| POST | `/invoicing/services/import-standard` | `{keys?}` in die eigenen Leistungen übernehmen (idempotent) |
| GET | `/invoicing/stbvv/fee?table=A&value=50000&tenth=3` | Gebühr in Cent (volle Gebühr 10/10 × Zehntel) |

Gebührenrahmen werden intern immer in **Zehnteln** gespeichert (`tenthFrom`, `tenthTo`, `tenthDefault`, `stbvv.tenth`). Das Feld `rateBase` (10 oder 20; bei Positionen `stbvv.base`) gibt an, wie die Verordnung den Bruch nennt: § 27 Abs. 1 StBVV z. B. „1/20 bis 12/20“ (= 0,5 bis 6 Zehntel, Mittelsatz 6,5/20). Anzeige, PDF und E-Rechnungs-XML verwenden diesen Nenner.
| GET | `/invoicing/stbvv/tables` | Gültige Gebührentabellen A, B, C (`custom`: aktualisiert, sonst eingebaut) |
| POST | `/invoicing/stbvv/check` | Chef: lädt bei jedem Aufruf das offizielle XML (`xml.zip` von gesetze-im-internet.de), liest Anlagen 1–3 und Gebührenparagrafen aus und vergleicht; 502, wenn die Quelle nicht erreichbar ist (`tableDiffs`, `paragraphsChanged`, `expect`) |
| POST | `/invoicing/stbvv/apply` | Chef: `{expect}` – übernimmt die geprüfte Fassung (409, wenn sie sich inzwischen geändert hat) |
| POST | `/invoicing/stbvv/reload` | Chef: gespeicherte Tabellen verwerfen und frisch von gesetze-im-internet.de laden (ohne Vergleich; bei Fehler bleibt alles unverändert) |
| POST | `/invoicing/stbvv/reset` | Chef: zurück auf die eingebauten Tabellen |
| GET | `/invoicing/summary` | Kennzahlen (offen, überfällig, bezahlt) |
| GET | `/invoicing/invoices?status&payment&q&customerId&year` | Liste. Zwei getrennte Filter: **Bearbeitung** `status=draft\|review\|approved` (Entwurf → Zur Freigabe → Freigegeben; „versendet“ ist nur ein Zeitstempel `sentAt`, kein Schritt; weiter möglich: `sent`, `storno`) und **Zahlung** `payment=open\|overdue\|paid\|cancelled` (Kundenseite; `cancelled` enthält stornierte Rechnungen und die Stornorechnungen selbst). Ältere Werte (`status=open\|paid\|overdue\|cancelled`) funktionieren weiter. |
| DELETE | `/invoicing/services` | Chef: **alle** Leistungen löschen (`{deleted}`); bestehende Rechnungen bleiben unverändert |
| GET | `/invoicing/templates` | Rechnungsvorlagen (Name, Texte, Positionen) |
| POST/PATCH/DELETE | `/invoicing/templates[/:id]` | Chef: Vorlage anlegen, ändern, löschen |
| POST | `/invoicing/templates/from-invoice/:id` | Chef: `{name, description?}` Vorlage aus einer vorhandenen Rechnung |
| POST | `/invoicing/invoices` | neuer Entwurf mit Standardwerten, optional `templateId` (Texte und Positionen der Vorlage; Felder u. a. `discountPct` oder `discountCents` für den Gesamtrabatt) |
| GET/PUT/DELETE | `/invoicing/invoices/:id` | lesen; ändern und löschen nur im Entwurf |
| POST | `/invoicing/invoices/:id/submit` | `{note?}` Entwurf → „Zur Freigabe“ (`review`); prüft Pflichtangaben, benachrichtigt Freigeber per Mail |
| POST | `/invoicing/invoices/:id/withdraw` | Abgeber zieht die Rechnung zurück in den Entwurf |
| POST | `/invoicing/invoices/:id/return` | Recht `invoices_approve`: `{comment}` (Pflicht) zurück an den Ersteller |
| POST | `/invoicing/invoices/:id/comments` | `{text}` Kommentar im Verlauf |
| POST | `/invoicing/invoices/:id/finalize` | **Freigeben** (Recht `invoices_approve`): lückenlose Nummer, Absender-Schnappschuss, unveränderbar; bei Vier-Augen-Prinzip nicht für die eigene Rechnung |
| GET | `/invoicing/invoices/:id/mail-draft` | Recht `invoices_send`: Vorschlag für Empfänger, Betreff, Text |
| POST | `/invoicing/invoices/:id/send` | Recht `invoices_send`: `{to, cc[], subject, body, attachXml}` Versand per Office 365 mit ZUGFeRD-PDF (+ XRechnung); 400, wenn Mail nicht eingerichtet |
| POST | `/invoicing/invoices/:id/mark-sent` | Recht `invoices_send`: als versendet markieren (Versand außerhalb) |
| POST | `/invoicing/invoices/:id/paid` | Recht `invoices_send`: `{paid, paidAt?}` – Zahlungseingang von Hand buchen (`paidAt` JJJJ-MM-TT, Standard heute; nicht in der Zukunft und nicht vor dem Rechnungsdatum, sonst 422); erneut mit anderem Datum ändert es, `paid:false` nimmt die Zahlung zurück. Das Datum steht im Verlauf. |
| POST | `/invoicing/invoices/:id/duplicate` | als Entwurf kopieren |
| GET | `/invoicing/readiness` | Vollständigkeit der Einstellungen |

Ablauf: `draft` → `review` → `open` → `paid` (oder `cancelled`). Jede Rechnung hat einen Verlauf (`events`: created, submitted, withdrawn, returned, approved, sent, marked_sent, paid, reopened, cancelled, comment). Rechte: `invoices` (erstellen), `invoices_approve` (freigeben, zurückgeben, stornieren), `invoices_send` (versenden, bezahlt buchen); die beiden letzten schließen `invoices` ein. Jede Rechnung liefert `can` mit den aktuell erlaubten Aktionen.
| POST | `/invoicing/invoices/:id/cancel` | Recht `invoices_approve`: `{note?}` **Stornorechnung** erzeugen (`kind: 'storno'`, eigene Nummer aus demselben Kreis, negative Beträge, Bezug `cancelsId`, PDF + E-Rechnung als Gutschrift TypeCode 381 mit Verweis auf die Originalrechnung); das Original wird `cancelled` |
| GET | `/invoicing/invoices/:id/verify` | Prüft das archivierte PDF: Prüfsumme (SHA-256), Signatur, Verkettung → `{ok, problems[], sha256, signature}` |
| GET | `/invoicing/verify-all` | Chef: prüft alle archivierten Dokumente, liefert `problems` und den Kettenwert `headChain` |
| POST | `/invoicing/verify-upload` | `{fileBase64}` erkennt, ob eine PDF-Datei unverändert aus dem Archiv stammt (`match`) und prüft die Signatur |
| GET | `/invoicing/signing` | Chef: Signatur-Zertifikat (Antragsteller, Aussteller, Ablauf, selbstsigniert?) |
| POST | `/invoicing/signing/generate` | Chef: eigenes (selbstsigniertes) Zertifikat erzeugen |
| POST | `/invoicing/signing/upload` | Chef: `{p12Base64, password}` eigenes Zertifikat (PKCS#12) einsetzen; das Passwort wird verschlüsselt gespeichert |
| DELETE | `/invoicing/signing` | Chef: Zertifikat entfernen |
| GET | `/invoicing/invoices/:id/pdf` | Rechnung als PDF; abgeschlossene Rechnungen als **ZUGFeRD/Factur-X** (PDF/A-3 mit eingebettetem `factur-x.xml`, EN 16931) |
| GET | `/invoicing/invoices/:id/xrechnung` | **XRechnung** 3.0 (CII-XML) der abgeschlossenen Rechnung; 409, wenn sie beim Abschließen nicht erzeugt werden konnte (z. B. E-Mail des Kunden fehlt) |

Gebühren nach StBVV werden serverseitig neu berechnet (außer bei `priceOverride`). Tabellen: Anlagen 1–3 StBVV, Fassung BGBl. 2025 I Nr. 105 (Quelle: gesetze-im-internet.de/stbgebv). Nicht enthalten: Tabelle D (Landwirtschaft, § 39).

### E-Rechnung (ZUGFeRD/XRechnung)

Beim Abschließen erzeugt der Server aus den unveränderbaren Rechnungsdaten zwei CII-Dateien nach EN 16931 und speichert sie unveränderlich in der Datenbank (`invoices.xml_zugferd`, `invoices.xml_xrechnung`). Das ZUGFeRD-XML steckt im PDF (PDF/A-3b, eingebettete Liberation-Schriften aus `server/assets/fonts`), die XRechnung gibt es als eigene Datei. Pflichtangaben (Einstellungen → Rechnungen): Firmenname, Anschrift, Land, USt-IdNr. oder Steuernummer, Ansprechperson, E-Mail, Telefon, gültige IBAN; beim Kunden Name, Anschrift und Land. Der Gesamtrabatt wird als Nachlass je Steuersatz abgebildet. Geprüft wird mit dem Mustang-Validator (siehe `docs/tools/validate-einvoice.md`). Die Frist 2025–2028 und die Aufbewahrung (8 Jahre) bleiben Sache des Betriebs.

### Dokumentensicherheit

Beim Freigeben (und bei Stornorechnungen) wird das fertige PDF (ZUGFeRD, PDF/A-3) **einmal erzeugt und archiviert** (`invoice_pdfs`). Jeder Abruf liefert genau diese Bytes. Gespeichert werden außerdem `pdfSha256` (SHA-256 des PDFs) und `pdfChainHash` = SHA-256(`vorheriger Kettenwert | Rechnungsnummer | pdfSha256`), sodass das nachträgliche Ersetzen, Entfernen oder Einfügen eines Dokuments auffällt. Mit hinterlegtem Zertifikat wird das PDF zusätzlich **digital signiert** (PKCS#7, SHA-256, unsichtbare Signatur, PDF/A-3 bleibt gültig); jede Änderung macht die Signatur ungültig. Selbstsignierte Zertifikate schützen vor Veränderung, sind aber keiner Zertifizierungsstelle bekannt; für ein von PDF-Programmen als vertrauenswürdig angezeigtes Siegel ist ein Zertifikat einer Zertifizierungsstelle nötig. Ältere Rechnungen ohne Archiv werden beim ersten PDF-Abruf nachträglich archiviert.

### Import der Standardleistungen: Gebührenrahmen aus dem Gesetzes-XML
`POST /invoicing/services/import-standard` liest bei StBVV-Leistungen den Gebührenrahmen (von/bis, Nenner /10 oder /20, z. B. „1/20 bis 12/20“) beim Import aus dem offiziellen XML (gesetze-im-internet.de). Antwort: `{ imported, fromXml, stbvv, xmlReachable }`. Ist das XML nicht erreichbar oder eine Stelle nicht eindeutig, gelten die eingebauten Werte (`xmlReachable: false` bzw. `fromXml < stbvv`).

### Mahnwesen
Zu offenen Rechnungen (Status „offen“, keine Storno-/bezahlte Rechnung) gibt es bis zu zwei Mahnungen. Recht „Rechnungen: versenden“.
- `GET /invoicing/invoices/:id/reminders` → `{ reminders[], overdueDays, next }` (`next` = vorgeschlagene nächste Mahnung, `null` wenn keine mehr möglich)
- `POST /invoicing/invoices/:id/reminders` `{ issueDate?, dueDate?, feeCents?, interestCents?, note? }` → 201; 409 wenn schon 1. und 2. Mahnung existieren oder die Rechnung nicht offen ist; 422 wenn die Frist nicht nach dem Mahndatum liegt
- `GET /invoicing/invoices/:id/reminders/:level/pdf` (level 1|2), `POST …/:level/send` `{ to?, subject?, body? }` (Mail mit PDF)
Die Rechnungsansicht enthält `reminders[]` und `can.remind`; der Verlauf bekommt die Ereignisse `reminder` und `reminder_sent`.

### Dokumentenablage (DMS, nur Chef)
Festgeschriebene Dokumente (freigegebene Rechnungen, Stornorechnungen, Mahnungen) werden automatisch abgelegt, nach Mandant (Kunde der Rechnung) und Jahr geordnet. Es gibt bewusst kein Hochladen, Ändern oder Löschen; Datenbank-Trigger (`dms_immutable`) sperren jede Änderung der PDF-Tabellen. Einmal erzeugte PDFs werden nie neu gerendert, nur Entwürfe als Vorschau.
- `GET /dms/documents` → Liste mit Kunde, Jahr, Prüfsumme (SHA-256), Größe
- `GET /dms/documents/:type/:id/download` (`type` = `invoice` | `reminder`) → PDF als Anhang, vorher Prüfsummen-Kontrolle
- `GET /dms/verify` → prüft alle Dokumente gegen ihre Prüfsumme
Speicherort: PostgreSQL (Volume der Datenbank), nicht der Container – ein Neuaufbau des Servers verliert nichts. Für Ausfallsicherheit des Datenbank-Volumes in Coolify regelmäßige Datenbank-Backups (S3) einrichten.
`GET /dms/documents/:type/:id/download?inline=1` liefert das PDF zur Ansicht im Browser (statt als Download). Storno- und Mahnungs-PDFs tragen unten die SHA-256-Prüfsumme der Originalrechnung; die eigene Prüfsumme eines PDFs steht in der Dokumentenablage (ein PDF kann seine eigene Prüfsumme nicht enthalten).

### Aktivierung und Passwort durch die Teamleitung
- `POST /users` – `password` ist jetzt optional. Mit `sendActivation: true` (ohne Passwort) wird das Konto mit unbekanntem Zufallspasswort angelegt und die Person erhält eine Aktivierungs-E-Mail; ohne beides 400. Ohne eingerichteten E-Mail-Versand 400.
- `POST /users/:id/activation` (Chef) – sendet (erneut) die Aktivierungs-E-Mail an ein **aktives** Konto (409 bei inaktiv/archiviert). Der Link (7 Tage, einmalig) führt auf `/passwort-zuruecksetzen`; frühere offene Links werden ungültig.
- `PATCH /users/:id` mit `password` durch eine andere Person: alle Sitzungen enden, `mustChangePassword` wird gesetzt (die Person ändert es nach der Anmeldung selbst) und die Person erhält eine Hinweis-E-Mail **ohne** Passwort. Beim eigenen Konto passiert das nicht.
