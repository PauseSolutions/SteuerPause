# iOS-App: Einstieg und Wegweiser

Alles, was für die Entwicklung der iOS-App (Xcode/SwiftUI) gebraucht wird, liegt in diesem Ordner `docs/`. Dieses Dokument ist der **Index** und beschreibt, was beim Backend für die App geklärt ist.

## 1. Wo liegt was?

| Frage | Datei / Ordner |
|---|---|
| Was kann die Anwendung, Schritt für Schritt? (alle Funktionen als **Use Cases** mit Ablauf, API-Aufrufen und Bildern) | [`USECASES.md`](USECASES.md) |
| Wie sieht jeder Bildschirm aus? (**iPhone-Screenshots** 390 × 844 pt, 2×) | [`screenshots/ios/`](screenshots/ios) |
| Wie sieht die Web-Oberfläche am Desktop aus? | [`screenshots/`](screenshots) (1440 px; Dunkelmodus: `31-…`, `38-…`) |
| Aufbau, Navigation, Fachregeln, **Design-System** (Farben, Typografie, Komponenten → SwiftUI), Datenmodell | [`APP.md`](APP.md) |
| **Jeder API-Endpunkt** mit Parametern, Regeln, Fehlern und echten Beispielen | [`API.md`](API.md) |
| Maschinenlesbar (Codegenerierung, z. B. Swift OpenAPI Generator) | [`openapi.yaml`](openapi.yaml) (OpenAPI 3.0.3, validiert) |
| Screenshots neu erzeugen (Demo-Instanz, alle Funktionen) | [`tools/screenshots.mjs`](tools/screenshots.mjs) |
| Clockodo-Abgleich (nur Server/n8n) | [`n8n/`](n8n) |

Die Dateinamen der Screenshots sind nummeriert nach Bereich: `0x` Anmeldung · `1x` Übersicht/Zeit/Abwesenheiten/Anträge · `17–22` Team/Kontrolle · `24–29` Einstellungen · `30` Konto · `32–38` Aufgaben · `4x` Mitarbeiter-Sicht · `9x` Rechtliches. Jeder Use Case in `USECASES.md` nennt seine Bilder.

## 2. Anmeldung für beliebige Server (Login-Bildschirm der App)

Die App ist nicht an eine Adresse gebunden. Der Login-Bildschirm hat **drei Felder: Server (URL), Benutzer (= E-Mail-Adresse), Passwort** (Entwurf: `screenshots/ios/00-login-leer.png`, `00b-…`, `00c-…`, `00d-…`).

1. **URL normalisieren:** Leerzeichen entfernen, Schema ergänzen (`https://`), keinen abschließenden `/`, den Pfad `/api` nicht mitschicken. Nur **HTTPS** zulassen (iOS App Transport Security; kein `NSAllowsArbitraryLoads` nötig). Test-Server ohne HTTPS gehen nur mit Ausnahme in der Info.plist.
2. **Server prüfen:** `GET {URL}/api/app-info` (öffentlich, ohne Anmeldung) →
   ```json
   { "app": "steuer-pause", "apiVersion": 1, "serverVersion": "0.1.0", "companyName": "Steuer-Pause" }
   ```
   `app` muss `"steuer-pause"` sein, sonst „Unter dieser Adresse läuft kein Steuer-Pause-Server“. `apiVersion` ist die Version des Vertrags; erhöht der Server sie (nicht abwärtskompatibel), zeigt eine ältere App „Bitte App aktualisieren“. `companyName` kann auf dem Login-Bildschirm angezeigt werden.
3. **Anmelden:** `POST {URL}/api/auth/token` mit `{ "email", "password", "deviceName" }` → `{ token, tokenType: "Bearer", expiresAt, user }`. `user` enthält u. a. `role` (`chef`/`ma`), `theme` und **`permissions`** (z. B. `["boards"]`).
4. **Speichern:** Token **und** Server-URL im Keychain (pro Konto). Mehrere Konten/Server sind möglich (ein Eintrag je URL + Benutzer; Kontowechsler im „Mehr“-Menü). Passwort nie speichern.
5. **Jeder weitere Aufruf:** `Authorization: Bearer <token>` an `{URL}/api/…`. `401` → Token löschen → Login. Token gilt 30 Tage und verlängert sich bei Nutzung.
6. **Abmelden:** `POST /api/auth/logout`, Keychain-Eintrag löschen.

Fehlermeldungen des Servers (`{ "error": "…", "code": "…" }`) sind deutsch und für Benutzer gedacht – 1:1 anzeigen. Weitere Sicherheits- und Statuscode-Regeln: [`API.md`](API.md) §2 und §5.

## 3. Was das Backend für die App schon bietet (Stand heute)

| Thema | Stand |
|---|---|
| Token-Anmeldung (Bearer), Abmelden, Geräteverwaltung | vorhanden (`/auth/token`, `/auth/logout`, `/auth/sessions`) |
| Server-Erkennung für beliebige URLs | vorhanden (`GET /api/app-info`) |
| Rechte/Rollen in Login und `/auth/me` | vorhanden (`role`, `permissions`) |
| Alle Funktionen der Web-Oberfläche per API | vorhanden – Web und App nutzen **dieselben** Endpunkte; Rechte werden **serverseitig** geprüft |
| Zeiterfassung, Abwesenheiten, Team, Kontrolle, Einstellungen, Aufgaben-Boards | vorhanden, siehe `USECASES.md` |
| CORS | nicht nötig (native App) |
| Zeitzone | Server rechnet in `Europe/Berlin`; Zeitstempel als UTC-ISO-8601 mit Millisekunden senden/empfangen |
| Live-Aktualisierung | per Abfrage (Polling); die Web-Boards laden z. B. alle 10 s neu. Kein WebSocket/Push |
| Push-Benachrichtigungen (APNs) | **nicht vorhanden** – wäre eine Erweiterung (Geräte-Token speichern, Server sendet bei Antrag/Entscheidung/Zuweisung) |
| Universal Links (Karte per Link öffnen) | Web-Adresse existiert (`/aufgaben/{board}/{karte}`); für App-Öffnung wird auf dem Server noch `/.well-known/apple-app-site-association` benötigt – sagt Bescheid, wenn die App-ID (Team-ID + Bundle-ID) feststeht |
| Datei-Uploads (z. B. AU-Foto, Karten-Anhänge) | nicht vorhanden |

## 4. Empfohlene Reihenfolge in Xcode

1. Login (URL → Prüfung → Token) und Keychain; Session-Handling bei `401`.
2. Übersicht, Zeiterfassung (Tag/Woche/Liste, Dialog mit Pausen-Live-Prüfung, Summenleiste), Abwesenheiten – das ist der Alltag aller Mitarbeiter.
3. Aufgaben (nur wenn `permissions` `"boards"` enthält).
4. Teamleitung: Anträge, Team/Mitarbeiterseite, Kontrolle, Einstellungen.
5. Feinschliff: Dunkelmodus (System/Server-Wert), Face-ID-Sperre (lokal), Barrierefreiheit, App-Switcher-Schutz für sensible Seiten.

Fachlogik **nicht nachbauen**, sondern vom Server lesen (`preview`, `sickNote`, `locked`, `warnings`, `/compliance`). Nur die Pausen-Live-Prüfung im Erfassungs-Dialog wird lokal wiederholt (Regeln: [`APP.md`](APP.md) §4.2).

## 5. Screenshots neu erzeugen

```bash
npm install && npm run build
CHROMIUM_PATH=/pfad/zu/chromium node docs/tools/screenshots.mjs      # alles (ca. 15–20 min)
ONLY=33-,35- CHROMIUM_PATH=… node docs/tools/screenshots.mjs          # nur einzelne Bilder
```
Das Skript startet eine frische Demo-Instanz (eigene temporäre Datenbank, Port 4180), legt Team, Zeiten, Abwesenheiten, Feiertage, Projekte und Boards über die API an und fotografiert jeden Bildschirm als iPhone (390 × 844, 2×) und als Desktop (1440 px). Es werden keine echten Daten verwendet.
