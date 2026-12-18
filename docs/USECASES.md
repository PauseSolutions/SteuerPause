# Anwendungsfälle (Use Cases) – Steuer-Pause HR Portal

Jeder Anwendungsfall nennt **wer** ihn nutzt, **was** passiert, den **Ablauf**, die **API-Aufrufe** (Details in [`API.md`](API.md)) und die **Screenshots**. Bilder: **iPhone-Größe** (`screenshots/ios/`, 390 × 844 pt, 2×) = Vorlage für die App; **Desktop** (`screenshots/`, 1440 px) = Web-Oberfläche. Rollen: **MA** = Mitarbeiter, **Chef** = Teamleitung. Alle Texte der Oberfläche sind Deutsch.

> Die Bilder werden aus einer Demo-Instanz erzeugt: `npm run build && CHROMIUM_PATH=… node docs/tools/screenshots.mjs` (siehe [`IOS.md`](IOS.md)).

## A. Anmeldung und Konto

### UC-01 Server wählen und anmelden (App – mehrere Server möglich)
- **Wer:** alle. **Ziel:** Die App funktioniert mit jeder Installation; der Benutzer gibt **Server-Adresse, Benutzername (E-Mail) und Passwort** ein.
- **Ablauf:** 1. Adresse eingeben (nur `https://…`). 2. App ruft `GET {Adresse}/api/app-info` auf – kommt `app: "steuer-pause"` zurück, zeigt sie „Server erkannt: <Firmenname>“, sonst „Unter dieser Adresse läuft kein Steuer-Pause-Server“. 3. Benutzername + Passwort → `POST /api/auth/token`. 4. Token (+ Adresse) in den Keychain; weiter zur Übersicht. Mehrere Konten/Server = mehrere gespeicherte Einträge.
- **Fehler:** `401` „E-Mail oder Passwort stimmt nicht“; `429` Sperre nach 5 Fehlversuchen (15 min).
- **API:** `GET /app-info`, `POST /auth/token`, `GET /auth/me`.
- **Bilder:** `ios/00-login-leer.png`, `ios/00b-login-server-erkannt.png`, `ios/00c-login-falsche-adresse.png`, `ios/00d-login-falsches-passwort.png` (Entwurf der nativen App), Web-Anmeldung `ios/01-anmeldung.png` / `01-anmeldung.png`.

### UC-02 Abmelden, Geräte verwalten
- **Wer:** alle. Abmelden = Token am Server ungültig machen; im Konto lassen sich einzelne Geräte oder „alle anderen“ beenden.
- **API:** `POST /auth/logout`, `GET /auth/sessions`, `DELETE /auth/sessions/{id}`, `DELETE /auth/sessions`.
- **Bilder:** `ios/30-konto.png`, `30-konto.png`, Menü `ios/11-menue.png`.

### UC-03 Passwort vergessen
- **Wer:** alle (ohne Anmeldung). Eingabe der E-Mail → neutrale Antwort; wenn die Adresse existiert, kommt ein Einmal-Link (1 h gültig) per E-Mail, der **im Browser** ein neues Passwort setzen lässt (Mindestlänge 10).
- **API:** `POST /auth/forgot`, `POST /auth/reset`. Der Link zeigt auf die Web-Oberfläche (`/passwort-zuruecksetzen?token=…`); die App öffnet dafür den Browser.

### UC-04 Eigenes Passwort ändern
- **Wer:** alle. Altes + neues Passwort; andere Geräte werden abgemeldet. **API:** `POST /auth/password`. **Bild:** `ios/30-konto.png`.

### UC-05 Darstellung (Hell / Dunkel / Automatisch)
- **Wer:** alle. Wahl pro Benutzer, **am Server gespeichert** (gilt auf allen Geräten). In der Web-Oberfläche sitzt der Umschalter in der Seitenleiste über der Benutzerkarte (mobil im Menü). Die App kann zusätzlich dem System folgen.
- **API:** `PUT /auth/theme` `{ theme: "light" | "dark" | "system" }`. **Bilder:** `ios/11-menue.png`, `ios/31-dunkelmodus-uebersicht.png`, `ios/38-dunkelmodus-board.png`.

## B. Übersicht

### UC-10 Tagesüberblick
- **Wer:** alle. **Zeigt:** Begrüßung mit Schnellknopf „Zeit erfassen“, **Heute** (Stunden), **Diese Woche** (Ist/Soll mit Fortschritt), **Überstundenkonto**, **Resturlaub**, **Teamkalender „Wer ist wann da?“** (Monat, Urlaub/krank/Feiertag/halbe Tage/„arbeitet nicht“, Spalte „Anwesend“), **Meine Zeiten prüfen** (Hinweise zum Arbeitszeitgesetz der letzten 30 Tage), **Heute abwesend**.
- **Anpassen:** „Ansicht anpassen“ – Kollegen im Teamkalender ordnen/ausblenden (pro Person gespeichert).
- **API:** `GET /time/entries`, `GET /reports/overtime`, `GET /absences/balance`, `GET /absences/team`, `GET /users/workdays`, `GET /holidays`, `GET /compliance`, `GET/PUT /auth/team-order`.
- **Bilder:** `ios/10-chef-uebersicht.png`, `ios/40-ma-uebersicht.png`, `10-chef-uebersicht.png`, `40-ma-uebersicht.png`.

## C. Zeiterfassung

### UC-20 Zeit erfassen
- **Wer:** alle (Chef auch für andere). **Ablauf:** „Erfassen“ oder im Kalender einen Bereich aufziehen/antippen → Dialog: Datum, Dauer **oder** Beginn/Ende, Pausen (eine oder mehrere: „um … für … Min.“), Projekt (optional), Beschreibung → Speichern. „Speichern & weiter“ legt direkt den nächsten Eintrag an.
- **API:** `POST /time/entries` (`startedAt`, `endedAt`, `projectId?`, `description?`, `breaks?`). Antwort enthält `warnings` (z. B. „Pause zu kurz“), die als Hinweis angezeigt werden.
- **Bilder:** `ios/13-zeit-dialog-neu.png`, `13-zeit-dialog-neu.png`.

### UC-21 Pausenpflicht (Arbeitszeitgesetz) mit Live-Prüfung
- **Regel:** mehr als 6 h am Stück ohne Pause ist **nicht speicherbar**; Pausen müssen ≥ 30 min (ab 9 h 45 min) betragen (Hinweis, speicherbar). Der Dialog zeigt die roten Hinweise sofort und sperrt „Speichern“. Der Server prüft dieselben Regeln (`422 break_required`).
- **Bilder:** `ios/13b-zeit-dialog-ohne-pause.png`, `13b-zeit-dialog-ohne-pause.png`. Regeln im Detail: [`APP.md`](APP.md) §4.2.

### UC-22 Eintrag ändern, verschieben, löschen
- **Ablauf:** Eintrag antippen → Dialog (Bearbeiten, Löschen mit Rückfrage). Am Desktop auch ziehen/Größe ändern (nur innerhalb desselben Tages). Der Dialog zeigt wann und von wem erstellt/geändert wurde.
- **API:** `PATCH /time/entries/{id}`, `DELETE /time/entries/{id}`. Gesperrte Zeiträume antworten `423`.
- **Bilder:** `ios/13c-zeit-dialog-bearbeiten.png`, `13c-zeit-dialog-bearbeiten.png`.

### UC-23 Tag / Woche / Liste und fixierte Summenleiste
- **Ansichten:** Tag (mobil Standard), Woche, Liste (mit Erstell-/Änderungsinfo). **Summenleiste** unten (immer sichtbar): **Gearbeitet** und **Pausen** (Lücken zwischen den Einträgen eines Tages) für die Woche/den Tag; in der Wochenansicht je Tag in den Spalten.
- **Hintergründe im Kalender:** Feiertage, Abwesenheiten, „arbeitet nicht“, gesperrte Tage. Anderer Benutzer wählbar (Chef).
- **API:** `GET /time/entries`, `GET /holidays`, `GET /absences/team`, `GET /users/{id}/schedules`.
- **Bilder:** `ios/12-zeiterfassung.png` (Tag), `ios/12b-zeiterfassung-woche.png`, `ios/12c-zeiterfassung-liste.png`, `ios/42-ma-zeiterfassung.png`, Desktop `12-zeiterfassung.png`, `12c-zeiterfassung-liste.png`, `42-ma-zeiterfassung.png`.

### UC-24 Gesperrte Zeiträume
- Der Chef sperrt in den Einstellungen Zeiträume (festes Datum oder „höchstens N Tage rückwirkend“). Gesperrte Tage sind nicht änderbar (Schloss, `423`); der Chef kann optional ausgenommen sein. Siehe UC-50.

## D. Abwesenheiten

### UC-30 Urlaub beantragen
- **Wer:** MA (Chef kann für andere eintragen). **Ablauf:** Seite „Abwesenheiten“ → Knopf **„Neue Abwesenheit“** (Dialog; derselbe Dialog öffnet für den Chef auf der Mitarbeiterseite, Reiter Abwesenheiten, über **„Eintragen“** – direkt für diese Person) → Zeitraum im Kalender wählen (Feiertage/bereits Eingetragenes sichtbar), Live-Zusammenfassung mit **Arbeitstagen** (nach persönlichem Arbeitszeitmodell, ohne Feiertage), Resturlaub-Prüfung, optional halber Tag und Notiz → „Urlaub beantragen“. Status **Offen** bis zur Entscheidung; die Teamleitung bekommt (wenn aktiv) eine E-Mail.
- **API:** `GET /absences/preview`, `GET /absences/balance`, `POST /absences`, `GET /absences`.
- **Seite:** oben kompaktes Urlaubskonto (Resturlaub, Genommen, Beantragt, Krank), darunter die **Tabelle aller Abwesenheiten** (Filter Alle/Urlaub/Krank/Sonstiges, Zeile aufklappen für Details). **Bilder:** `ios/14-abwesenheiten.png`, `ios/14b-abwesenheit-details.png`, `ios/14c-abwesenheit-neu.png`, `ios/41-ma-abwesenheiten.png`, `14-abwesenheiten.png`, `41-ma-abwesenheiten.png`, Teilzeit: `61-teilzeit-urlaub-vorschau.png`.

### UC-31 Krank melden
- Art „Krank“ wählen; wird sofort als „krank gemeldet“ geführt (nie „genehmigt“). Dauert die Krankmeldung länger als die eingestellte Zahl Kalendertage (Standard 3), wird die **AU** (ärztliche Bescheinigung) fällig → „AU ausstehend“. Krank während Urlaub wandelt Urlaubstage in Krankheit um (Urlaub wird gutgeschrieben).
- **Bilder:** `ios/15-abwesenheit-krank.png`, `15-abwesenheit-krank.png`.

### UC-32 AU bestätigen (Chef)
- In **Anträge** (Bereich „AU ausstehend“) bestätigt/entzieht die Teamleitung den Eingang der AU. **API:** `GET /absences/sick-notes`, `POST /absences/{id}/sick-note` `{ received }`. **Bild:** `ios/16-antraege.png`.

### UC-33 Stornieren / zurücknehmen
- MA können offene Anträge zurückziehen, genehmigte nicht; die Teamleitung kann Abwesenheiten zurücknehmen. **API:** `POST /absences/{id}/cancel`.

### UC-34 Teamkalender (wer ist da?)
- Siehe UC-10; Abwesenheiten anderer erscheinen ohne Details (Krankheit nur als „abwesend“ – nur Chef und Betroffene sehen „krank“).

## E. Teamleitung (Chef)

### UC-35 Anträge genehmigen oder ablehnen
- **Ablauf:** Liste offener Anträge (Person, Zeitraum, Tage, Notiz, Resturlaub) → Genehmigen / Ablehnen (mit Begründung) → Mitarbeiter wird per E-Mail informiert, Abwesenheit landet im Office-365-Kalender (wenn aktiv). Menü-Zähler zeigt offene Anträge + ausstehende AUs.
- **API:** `GET /absences?all=true&status=pending`, `POST /absences/{id}/decision` `{ approve, note? }`. **Bilder:** `ios/16-antraege.png`, `16-antraege.png`.

### UC-36 Team und Mitarbeiterseite
- **Team:** Karten aller Mitarbeiter (Rolle, Sollzeit, Resturlaub, Überstunden, Hinweise). **Mitarbeiterseite** mit Reitern **Überblick**, **Zeiten**, **Abwesenheiten**, **Überstunden** (Monatsverlauf), **Stammdaten**.
- **API:** `GET /overview/team`, `GET /users`, `GET /absences/balance?userId=`, `GET /reports/overtime?userId=`, `GET /compliance?userId=`.
- **Bilder:** `ios/17-team.png`, `ios/18-mitarbeiter-ueberblick.png`, `ios/19-mitarbeiter-zeiten.png`, `ios/20-mitarbeiter-abwesenheiten.png`, `ios/21-mitarbeiter-ueberstunden.png`, `ios/21b-mitarbeiter-stammdaten.png` (Desktop: gleiche Namen ohne `ios/`).

### UC-37 Mitarbeiter anlegen, bearbeiten, archivieren, löschen
- **Anlegen:** Name, E-Mail, Start-Passwort, Rolle, Bundesland, Eintrittsdatum, **Sollzeit** (Woche/Monat/keine), **Arbeitstage**, **Urlaubs-Wochentage**, Urlaubsanspruch je Jahr, Anfangssaldo Überstunden, Vertragsende – **ein Formular, ein Speichern**. **Archivieren** (wiederherstellbar, nicht mehr im Kalender), **Löschen** (endgültig, mit Rückfrage und Folgenbeschreibung).
- **Ohne Zeitbindung (Provision):** Schalter in den Stammdaten. Die Person erfasst weiter Zeiten, hat aber kein Soll und keine Überstunden; in Teamübersicht, Kontrolle, Mitarbeiterseite und eigener Übersicht erscheinen die Überstunden **ausgegraut mit Info-Symbol** („ohne Zeitbindung“-Etikett für die Teamleitung). Feld `timeBinding`.
- **API:** `POST /users`, `PATCH /users/{id}`, `PUT /users/{id}/schedules/{validFrom}`, `PUT /users/{id}/entitlements/{year}`, `DELETE /users/{id}`. **Bilder:** `ios/21c-team-neuer-mitarbeiter.png`, `ios/21b-mitarbeiter-stammdaten.png`, Teilzeit: `60-teilzeit-neuer-mitarbeiter.png`.

### UC-38 Kontrolle und Auffälligkeiten
- Unter **Kontrolle** gibt es die Reiter **Überblick** und **Auffälligkeiten**. Auf Mitarbeiter- und Kontrollseite zeigt die Kurzliste nur die ersten 5 Zeitverstöße samt „Alle n Auffälligkeiten ansehen“; die Detailseite (`/kontrolle/auffaelligkeiten`) gliedert alle nach **Monaten** (aufklappbar), filterbar nach Person, Zeitraum und Art.

### UC-38a Kontrolle (Überblick)
- Überstunden/Minusstunden der letzten Monate, Resturlaub zum Jahresende, ausstehende AUs, Zeitverstöße (Pausen, Ruhezeiten) aller Mitarbeiter. **API:** `GET /compliance`, `GET /reports/overtime`, `GET /overview/team`. **Bilder:** `ios/22-kontrolle.png`, `22-kontrolle.png`.

## F. Aufgaben-Boards (Trello-/Planka-Stil)

**Voraussetzung:** Recht „Aufgaben-Boards“ (UC-50b). Ohne Recht fehlt der Menüpunkt (`ios/40a-ma-menue-ohne-aufgaben.png`) und die API antwortet `403`.

### UC-40 Boards und „Meine Aufgaben“
- **Startseite Aufgaben:** oben **Meine Aufgaben** (alle offenen Karten, bei denen ich verantwortlich bin, nach Frist), darunter **Meine Boards** und **Mit mir geteilt & öffentlich** als Kacheln (Name, Sichtbarkeit, offen/gesamt, Mitarbeiterzahl, Besitzer). **Neues Board** = privat, nur für den Ersteller.
- **API:** `GET /boards`, `GET /boards/my-tasks`, `POST /boards`. **Bilder:** `ios/32-aufgaben-boards.png`, `ios/43-ma-aufgaben.png`, `32-aufgaben-boards.png`.

### UC-41 Spalten und Karten frei verwalten
- **Spalten** selbst anlegen, umbenennen (Doppelklick/Menü), verschieben (Ziehen oder Menü „nach links/rechts“), löschen (mit Rückfrage; die Karten werden nicht gelöscht, sondern wandern nach „Ohne Zuordnung“). Ganz links steht immer der gestrichelte Bereich **„Ohne Zuordnung“** für Karten ohne Spalte (`columnId: null`) – Ziel für neue Aufgaben aus der Liste, auch per Drag & Drop erreichbar. **Karten** per „Karte hinzufügen“ (Titel, Enter), Details im Karten-Dialog: Titel, Spalte, **Frist**, **formatierte Beschreibung** (Fett, Kursiv, Unterstrichen, Durchgestrichen, Überschrift, Listen, Zitat, Code, Link), **Farbe**, **Verantwortliche**, **erledigt**, Löschen. Karten per **Drag & Drop** zwischen Spalten; der Haken auf der Karte markiert sie als erledigt. Fristen: rot = überfällig, gelb = bald.
- **API:** `GET /boards/{id}`, `POST /boards/{id}/columns`, `PUT …/columns/order`, `PATCH|DELETE …/columns/{columnId}`, `POST …/cards`, `PATCH|DELETE …/cards/{cardId}`, `POST …/cards/{cardId}/move` `{ columnId, index }`.
- **Bilder:** `ios/33-board.png`, `ios/35-karte.png`, `33-board.png`, `35-karte.png`. Beschreibung wird als **HTML** gespeichert (nur Absatz, Überschrift 2/3, fett/kursiv/unterstrichen/durchgestrichen, Listen, Zitat, Code, Link) – in der App z. B. mit `AttributedString(html:)` oder einem kleinen Editor darstellen.

### UC-42 Mehrere Verantwortliche
- Pro Karte **beliebig viele** Personen; auf der Karte erscheinen ihre **runden Initialen-Symbole** (Farbe je Person stabil aus der ID). Auswählbar sind nur Personen mit Zugriff auf das Board. **Bild:** `ios/35-karte.png`.

### UC-43 Filter und Listenansicht
- **Filter:** Schnellknöpfe „Nur meine Aufgaben“, „Überfällig“, „Erledigte ausblenden“ + Filterfeld (Suche, Person, Frist); wird pro Board gemerkt; Spaltenzähler zeigen „n/m“. **Listenansicht:** Umschalter „Board | Liste“, Tabelle mit **Sortierung** nach Karte, Spalte, Verantwortlich, Frist, Status (Klick auf die Spaltenüberschrift, nochmal = umgekehrt; mobil als Karten mit Auswahl „Sortieren“); Filter gelten auch hier. **Wie im Board bedienbar:** oben **neue Aufgabe anlegen** (landet „Ohne Zuordnung“), Haken = erledigt, Titel öffnet die Karte, die **Spalte** (und Verantwortliche, Frist …) stellt man im Detail nach Klick auf die Karte ein; mobil zeigt die Liste kompakt nur Haken, Titel und Frist.
- **Bilder:** `ios/37-board-filter-meine.png`, `ios/34-board-liste.png`, `34-board-liste.png`.

### UC-44 Privat, Mitarbeiter einladen, öffentlich
- **Privat** (Standard): nur Besitzer und eingeladene Mitarbeiter; für alle anderen existiert das Board nicht (`404`, auch für Chefs). **Öffentlich:** alle mit dem Recht dürfen bearbeiten. **Nur der Besitzer** ändert Name, Beschreibung, Sichtbarkeit, Mitarbeiter und löscht das Board; Mitarbeiter sehen die Liste der Beteiligten.
- **API:** `PATCH /boards/{id}`, `PUT /boards/{id}/members` `{ userIds }`, `GET /boards/people`, `DELETE /boards/{id}`. **Bild:** `ios/36-board-teilen.png`.

### UC-45 Karte per Link teilen
- Jede Karte hat eine Adresse `…/aufgaben/<Board-ID>/<Karte-ID>`; im Karten-Dialog kopiert „Link kopieren“ sie. Wer das Board sehen darf, bekommt die Karte direkt geöffnet; sonst erscheint „Board nicht gefunden“, bei gelöschter Karte ein Hinweis. In der App: Universal Link bzw. eigenes URL-Schema auf `/aufgaben/{board}/{karte}` abbilden und `GET /boards/{board}` laden.

## G. Einstellungen (Chef)

Ein Menüpunkt, sieben Reiter (neu: API-Schlüssel) (`/einstellungen/…`).

### UC-50 Allgemein und Sperren
- Firmenname, Bundesland der Firma (Standard für Feiertage), Sperren (Datum / N Tage rückwirkend, Chef ausgenommen?), AU-Schwelle in Tagen. **API:** `GET/PUT /settings`. **Bilder:** `ios/24-einstellungen-allgemein.png`.

### UC-50b Rechte (Rolle + Zusatzrechte)
- Je Benutzer: **Rolle** (Chef/MA) und der Schalter **Aufgaben-Boards**. Das gilt auch für Chefs (ohne gespeicherte Auswahl haben sie alles; danach gilt die Auswahl).
- **API:** `GET /permissions`, `PUT /users/{id}/permissions` `{ permissions: ["boards"] }`, Rolle via `PATCH /users/{id}`. `GET /auth/me` und der Token-Login liefern die wirksamen Rechte in `permissions` – die App blendet „Aufgaben“ nur ein, wenn `permissions` `"boards"` enthält. **Bild:** `ios/25-einstellungen-rechte.png`, `25-einstellungen-rechte.png`.

### UC-51 Office 365 (Kalender)
- Abwesenheiten automatisch in einen Office-365-Kalender schreiben (App-Registrierung, Test, Abgleich). **API:** `GET/PUT /integrations/m365`, `POST …/test`, `POST …/sync`. **Bild:** `ios/26-einstellungen-office365.png`. In der App nicht nötig.

### UC-52 Benachrichtigungen
- E-Mail bei neuem Antrag und bei Entscheidung an/aus, Absender, Testversand; „Passwort vergessen“ ist immer an. **API:** `GET/PUT /integrations/notifications`. **Bild:** `ios/27-einstellungen-benachrichtigungen.png`.

### UC-53 Feiertage
- Gesetzliche Feiertage je Bundesland (berechnet) + **betriebliche freie Tage** (auch halbe Tage, z. B. 24.12./31.12.). **API:** `GET /states`, `GET /holidays?year=&state=`, `POST /holidays/company`, `DELETE /holidays/company/{id}`. **Bild:** `ios/28-einstellungen-feiertage.png`.

### UC-54 Projekte
- Mandanten und Leistungen für die Zeiterfassung pflegen (anlegen, umbenennen, archivieren, löschen; „Intern“ mit eigenen Kategorien; 5 Standard-Leistungen je Mandant; Testmandanten erzeugen). Bei jeder Zeit wählt man Mandant + Leistung, optional mehrere Tätigkeiten in einer Arbeitszeit. **API:** `GET /clients`, `GET /clients/recent`, `GET /clients/{id}/services`, `POST/PATCH/DELETE /clients…` (Chef).

### UC-55 API-Schlüssel (Chef)
- **Wer:** Teamleitung. **Ziel:** Automatisierungen (n8n, Skripte) bedienen das Portal, ohne dass jemand sein Passwort weitergibt. **Ablauf:** *Einstellungen → API-Schlüssel* → Name eingeben → „Schlüssel erstellen“ → der vollständige Schlüssel (`spk_…`) erscheint **einmalig** zum Kopieren. In der Liste sieht **jede Teamleitung alle Schlüssel** (Name, Anfang des Schlüssels, Ersteller, Erstellt am, Zuletzt benutzt) und kann sie **widerrufen**. Verwendung: `Authorization: Bearer spk_…`. Der Schlüssel handelt als sein Ersteller; Schlüssel verwalten geht nur mit Anmeldung.
- **API:** `GET/POST /api-keys`, `DELETE /api-keys/{id}`.

### UC-62 Adressen merken sich die Ansicht
- Wo man ist, steht in der **Adresse** – Neuladen landet an derselben Stelle, und Links lassen sich verschicken. Beispiele: `/team/<id>?reiter=zeiten&monat=2026-09` (Reiter `ueberblick`, `zeiten`, `abwesenheiten`, `ueberstunden`, `stammdaten`; Monat; Jahr `jahr=2025`), `/zeit?ansicht=tag&datum=2026-09-14&person=<id>` (Ansicht `woche`, `tag`, `liste`; ohne `datum` = heute), `/abwesenheiten?jahr=2025&for=<id>&art=krank`, `/start?monat=2026-09`, `/kontrolle?tage=30`, `/aufgaben/<Board>?ansicht=liste` sowie `/aufgaben/<Board>/<Karte>`. Standardwerte werden weggelassen. In der App sind das die Navigationsziele (Deep Links).

## H. Sonstiges

### UC-60 Rechtliches
- Impressum und Datenschutz, öffentlich ohne Anmeldung (Web: `/impressum`, `/datenschutz`). **Bilder:** `ios/90-impressum.png`, `ios/91-datenschutz.png`.

### UC-61 Zugriff verweigert (MA öffnet Chef-Bereich)
- Chef-Seiten sind für MA nicht erreichbar (Weiterleitung zur Übersicht; API `403`). **Bild:** `ios/45-ma-kein-zugriff-umgeleitet.png`.

### UC-70 Clockodo-Abgleich (nur Server/n8n, nicht in der App)
- Ein n8n-Workflow spiegelt Zeiten aus Clockodo in das Portal (`POST /time/sync`). Doku und Workflow: [`n8n/`](n8n/).

### UC-80 Rechnung schreiben (Recht „Rechnungen“)
Rechnungen → Neue Rechnung → Kunde wählen (oder neu anlegen) → Leistungen aus dem Katalog hinzufügen (bei StBVV-Leistungen Gegenstandswert und Zehntelsatz, z. B. 3/10, die Gebühr wird berechnet) → Speichern → Abschließen (vergibt die Nummer, danach unveränderbar) → PDF ansehen → später „Als bezahlt markieren“.

### UC-81 Rechnungsdesign und Firmendaten
Einstellungen → Rechnungen: Firmendaten, USt-IdNr., Bank, Nummernmuster und der Design-Generator (Farbe, Schrift, Logo, Kopf-/Fußzeile, Tabellenstil) mit Live-PDF-Vorschau.

### UC-82 Gebührenverordnung aktualisieren
Einstellungen → Rechnungen → „Gebührenverordnung (StBVV)“ → „Auf Änderungen prüfen“. Das Portal vergleicht die Tabellen A–C und den Wortlaut der Gebührenparagrafen mit gesetze-im-internet.de. Bei Änderungen werden die Unterschiede angezeigt; „Übernehmen“ gilt ab sofort für neue Rechnungen (abgeschlossene bleiben unverändert). Geänderter Wortlaut wird nur gemeldet – die Standard-Leistungen müssen dann von Hand abgeglichen werden.

### UC-83 Gesamtrabatt auf eine Rechnung
Im Rechnungsentwurf unter den Positionen „Gesamtrabatt“ eintragen, wahlweise in % oder als Betrag in €. Auf der Rechnung erscheinen Zwischensumme und Gesamtrabatt; der Rabatt wird bei mehreren Steuersätzen anteilig verteilt, die Umsatzsteuer wird auf den rabattierten Betrag berechnet.

### UC-84 E-Rechnung ausstellen
Voraussetzung: Einstellungen → Rechnungen vollständig (sonst ist „Neue Rechnung“ gesperrt und nennt die fehlenden Angaben). Beim Abschließen entstehen die Rechnungsnummer, das ZUGFeRD-PDF (PDF/A-3 mit eingebetteten Daten) und die XRechnung (XML). Behörden brauchen die Leitweg-ID beim Kunden; für die XRechnung zusätzlich die E-Mail-Adresse des Kunden.

### UC-85 Rechnung zur Freigabe abgeben und freigeben
Mitarbeiter mit dem Recht „Rechnungen: erstellen“ legen Entwürfe an und geben sie mit „Zur Freigabe abgeben“ ab (optional mit Hinweis). Freigeber (Recht „freigeben“) erhalten eine Mail und prüfen: „Freigeben“ vergibt die Rechnungsnummer, oder „Mit Kommentar zurückgeben“ schickt sie mit Pflichtkommentar zurück an den Ersteller (Kennzeichen „Überarbeiten“). Der Ersteller kann eine abgegebene Rechnung zurückziehen. Alles steht im Verlauf der Rechnung, Kommentare sind jederzeit möglich. Einstellungen → Rechnungen → „Freigabe und Versand“: Vier-Augen-Prinzip (niemand gibt die eigene Rechnung frei) und Mail-Vorlagen.

### UC-86 Rechnung versenden
Mit dem Recht „versenden“: „Per E-Mail senden“ öffnet Empfänger, Kopie, Betreff und Text (aus der Vorlage); angehängt wird das ZUGFeRD-PDF, optional die XRechnung. Ohne eingerichtete Office-365-Mail: „Als versendet markieren“. Rechte vergibt der Chef unter Einstellungen → Rechte (Rechnungen: erstellen / freigeben / versenden).

### UC-87 Standard-Rechnung aus Vorlage
Der Chef legt unter Einstellungen → Rechnungsvorlagen Standard-Rechnungen an (z. B. „BWA“, „Jahresabschluss“) mit Titel, Texten und festen Positionen wie einer Pauschale; alternativ über „Als Vorlage speichern“ in einer vorhandenen Rechnung. Bei „Neue Rechnung“ wählt man leer, eine Vorlage oder „Frühere Rechnung kopieren“. Leistungen verwaltet nur der Chef unter Einstellungen → Leistungen; dort löscht „Alle Leistungen löschen“ den ganzen Katalog (mit Bestätigung).

### UC-88 Stornorechnung
„Stornieren“ bei einer offenen Rechnung (Recht „freigeben“) erzeugt eine **Stornorechnung**: eigene Nummer aus demselben Nummernkreis, negative Beträge, Hinweis „Storno zu Rechnung … vom …“ und optionaler Grund. Das PDF ist wie jede Rechnung archiviert und signiert, die E-Rechnung (ZUGFeRD und XRechnung) wird als Gutschrift (TypeCode 381) mit Verweis auf die Originalrechnung erzeugt. Die Originalrechnung bleibt unverändert und verweist auf die Stornorechnung. Die Stornorechnung lässt sich wie eine Rechnung per E-Mail versenden.

### UC-89 Dokumente gegen Veränderung schützen und prüfen
Jede freigegebene Rechnung wird als PDF archiviert (SHA-256-Prüfsumme, Verkettung). Unter Einstellungen → Rechnungen → „Dokumentensicherheit“ legt der Chef ein Signatur-Zertifikat an (eigenes erzeugen oder .p12 hochladen); danach werden neue PDFs digital signiert. In jeder Rechnung zeigt „Dokument prüfen“, ob das Archiv-PDF unverändert ist; „Alle archivierten Dokumente prüfen“ prüft alles, und „PDF-Datei prüfen“ erkennt, ob eine Datei unverändert aus dem Portal stammt.
