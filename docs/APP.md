# Steuer-Pause Zeit – Beschreibung der Anwendung (Wissensgrundlage für die iOS-App)

Dieses Dokument beschreibt, **was die Web-App kann, wie sie aufgebaut ist und wie sie aussieht** – Seite für Seite, mit Screenshots (`docs/screenshots/`), den zugehörigen API-Aufrufen (siehe `API.md`, maschinenlesbar `openapi.yaml`) und allen fachlichen Regeln. Ziel: Die native iOS-App soll **fachlich identisch** funktionieren und sich **visuell wie dieselbe Marke** anfühlen.

## 1. Worum es geht

„Steuer-Pause Zeit“ ist die **interne** Zeiterfassungs- und Abwesenheits-App der Pause Steuerberatungsgesellschaft mbH (Alternative zu Clockodo). Sie ersetzt Stechuhr, Urlaubsliste und Krankmeldungs-Zettel:

- **Zeiten erfassen** (Beginn/Ende + Pausen, optional Projekt) in einem Kalender mit Drag & Drop.
- **Abwesenheiten:** Urlaub beantragen, Krankmeldung, Sonstiges – mit Genehmigung, Urlaubskonto, Feiertagen je Bundesland.
- **Überstundenkonto** mit Sollzeit-Verlauf.
- **Teamleitung:** Anträge bearbeiten, ärztliche Bescheinigungen (AU) bestätigen, Mitarbeiter-Seiten (inkl. Anlegen, Stammdaten, Archivieren, Löschen), Kontrolle (Überstunden, Resturlaub, Verstöße gegen das Arbeitszeitgesetz), Einstellungen (Sperren, Office 365, Benachrichtigungen u. a.).
- **Keine Kunden, keine Stundensätze, keine Abrechnung** – Projekte sind optional.
- Optional: Abgleich der Abwesenheiten mit einem gemeinsamen **Office-365-Kalender**.
- Sprache: **Deutsch** (de-DE), Datumsformat `TT.MM.JJJJ`, Zeiten 24-Stunden, Zahlen mit Komma (`7,50`).

### Rollen
- **`ma` (Mitarbeiter):** sieht nur sich selbst; im Teamkalender die Abwesenheiten der Kollegen (Krankheit nur als „abwesend“).
- **`chef` (Teamleitung):** alles; zusätzlich die Bereiche *Teamleitung* und *Administration*. Die Oberfläche nennt die Rolle „Chef“; Texte für Mitarbeiter sprechen von „deinen Vorgesetzten“.

Rechte-Matrix: siehe `API.md`, Abschnitt 3.

## 2. Aufbau / Navigation

Desktop: feste **Seitenleiste** links (256 px) mit Logo, Hauptmenü, Teamleitung, Administration, Benutzerkarte (Name, Rolle, Abmelden) und kleinem Fuß „Impressum · Datenschutz“. Oben ein **Seitenkopf** mit Titel, Untertitel und Firmenname; der Hell/Dunkel/Automatisch-Umschalter sitzt in der Seitenleiste über der Benutzerkarte. Auf dem Handy zeigt der Kopf links das Logo-Zeichen (Tipp = Übersicht), den Titel und rechts den Hamburger.
Mobil (< ca. 900 px): Seitenleiste wird zum **Hamburger-Menü von rechts** (Schublade mit dunkler Überblendung), Schließen per X, Esc oder Tippen daneben.

| Bereich | Menüpunkt | Route | Wer | Zweck |
|---|---|---|---|---|
| Haupt | Übersicht | `/start` | alle | Startseite: Kennzahlen, Teamkalender, Hinweise |
| | Zeiterfassung | `/zeit` | alle | Wochenkalender, Zeiten erfassen/ändern |
| | Abwesenheiten | `/abwesenheiten` | alle | Urlaubskonto, Urlaub/Krank/Sonstiges eintragen, eigene Liste |
| | Aufgaben | `/aufgaben`, `/aufgaben/:board`, `/aufgaben/:board/:karte` | mit Recht „Aufgaben-Boards“ | Trello-artige Boards, Karten, Verantwortliche (siehe `USECASES.md` UC-40 ff.) |
| Teamleitung | Anträge | `/genehmigungen` | Chef | offene Anträge, AU ausstehend, Zurücknehmen genehmigter Abwesenheiten (Zähler-Badge im Menü) |
| | Team | `/team`, `/team/:id` | Chef | alle Mitarbeiter, **Neuer Mitarbeiter** anlegen; persönliche Mitarbeiterseite mit Reitern Überblick, Zeiten, Abwesenheiten, Überstunden, **Stammdaten** (alles bearbeiten, Mitarbeiter löschen) |
| | Kontrolle | `/kontrolle` | Chef | Überstunden, Resturlaub, Hinweise, Verstöße |
| Administration | Einstellungen | `/einstellungen/…` | Chef | genau ein Menüpunkt mit sieben Reitern (zusätzlich *API-Schlüssel* `/api`) (neu: *Rechte* `/rechte` – Rolle und Zusatzrechte je Benutzer): *Allgemein & Sperren* (`/allgemein`: Firma, Bundesland, Sperren, AU-Schwelle), *Office 365* (`/office365`), *Benachrichtigungen* (`/benachrichtigungen`: E-Mail an/aus), *Feiertage* (`/feiertage`), *Projekte* (`/projekte`) |
| Benutzer | Mein Konto | `/konto` | alle | Passwort ändern |
| Rechtliches | Impressum, Datenschutz | `/impressum`, `/datenschutz` | öffentlich (ohne Login) | – |

Mitarbeiter sehen die ersten drei Punkte und – wenn die Teamleitung ihnen das Recht gegeben hat – **Aufgaben**. Die **Startseite ist immer die Übersicht**; Klick auf das Logo führt dorthin.

## 3. Screens im Detail

> Die Screenshots zeigen Demo-Daten (heute = 24.11.2026). Desktop-Aufnahmen sind 1440 px breit, mobile 390 px (iPhone).

### 3.1 Anmeldung  (`01-anmeldung.png`, mobil `ios/01-anmeldung.png`)
![Anmeldung](screenshots/01-anmeldung.png)
Zweigeteilt: links dunkelroter Willkommensbereich mit Logo und drei Vorteilen, rechts das Formular „Willkommen zurück“ mit **E-Mail** und **Passwort**, Button **Anmelden**; Fehler rot unter dem Button („E-Mail oder Passwort falsch“). Unten „Impressum · Datenschutz“. Mobil: nur das Formular mit Logo darüber.
**API:** `POST /auth/token` (App) – `POST /auth/login` (Web). Nach Erfolg → Übersicht. In der App zusätzlich optional Face-ID-Sperre.

### 3.2 Übersicht  (`10-chef-uebersicht.png`, `40-ma-uebersicht.png`, mobil `ios/10-chef-uebersicht.png`)
![Übersicht Chef](screenshots/10-chef-uebersicht.png)
- **Begrüßung** („Guten Morgen/Tag/Abend, Eva!“) mit „Heute 8:15 h erfasst · diese Woche 16:15 von 32 h“ und Button **Zeit erfassen**.
- **Vier Kacheln:** *Heute* (Stunden), *Diese Woche · Soll* (Stunden + Fortschrittsbalken), *Überstundenkonto* (rot bei Minus, grün bei Plus), *Resturlaub <Jahr>* (Tage).
- **Team: wer ist wann da?** – Monatstabelle, eine Zeile pro Kollege, eine Spalte pro Tag. Farben: Urlaub **grün**, beantragt **grün schraffiert**, krank/abwesend **rot** (Mitarbeiter sehen für Kollegen nur „abwesend“), Feiertag **gelb**, Wochenende grau, **freier Wochentag (Teilzeit) grau schraffiert**, heute roter Rahmen. Chef sieht zusätzlich ein rotes **„!“** bei „AU ausstehend“. Monat blättern mit Pfeilen.
- **Meine Zeiten prüfen:** Hinweise zu den letzten 30 Tagen nach Arbeitszeitgesetz (oder „Keine Auffälligkeiten“).
- **Heute abwesend:** Wer heute fehlt (Badge „Urlaub“ grün / „Abwesend“ rot; Chef sieht „Krank“).
- **Teamkalender „wer ist wann da?“** (groß, mit Buchstaben U/K/A/F in den Feldern und einer Zeile „Anwesend“ mit der Personenzahl je Tag) sowie *Meine Zeiten prüfen* und *Heute abwesend*.

![Übersicht Mitarbeiter](screenshots/40-ma-uebersicht.png)
**API:** `GET /time/entries` (Woche/Tag), `GET /reports/overtime`, `GET /absences/balance`, `GET /absences/team`, `GET /absences?year=`, `GET /compliance`, `GET /holidays`, Chef: `GET /absences?all=true&status=pending`, `GET /absences/sick-notes`.

### 3.3 Zeiterfassung  (`12-zeiterfassung.png`, `12c-zeiterfassung-liste.png`, `42-ma-zeiterfassung.png`, mobil `ios/12-zeiterfassung.png`)
![Zeiterfassung](screenshots/12-zeiterfassung.png)
Kern der App. **Wochenkalender** (Montag–Sonntag, 30-Minuten-Raster, Einrasten auf 15 Minuten, Startposition 07:30) mit Ansichten **Woche | Tag | Liste**.
- **Werkzeugleiste:** *Heute*, Datumswähler, Pfeile, Titel „November 2026 / KW 48“, **Σ-Summe** der Woche (rote Pille), (Chef) Auswahl **Mitarbeiter**, Ansichtswahl, Button **Erfassen**.
- **Tageskopf:** Wochentag, Datum (heute rot hinterlegt) und die **Tagessumme** („8:00 h“ oder „–“).
- **Einträge** sind farbige Blöcke (Farbe je Projekt; ohne Projekt neutral) mit Projektname/Beschreibung und Dauer. Eine **Pause ist die Lücke** zwischen zwei Blöcken desselben Tages.
- **Interaktion:** Auf leere Fläche ziehen/tippen → Dialog „Zeit erfassen“ (Zeitraum vorbelegt). Block antippen → Dialog „Eintrag bearbeiten“. **Verschieben** und **Größe ändern** per Ziehen – **nur innerhalb desselben Tages** (kein Springen auf einen anderen Tag), nie über andere Einträge (keine Überschneidung), nie in gesperrte Tage. Mobil: Langdruck (350 ms) statt sofortigem Ziehen.
- **Sperre:** Gesperrte Tage sind **schraffiert**; über dem Kalender ein gelber Hinweis „Zeiten bis einschließlich 16.11.2026 sind gesperrt und können nicht mehr geändert werden.“ Gesperrte Einträge zeigen ein Schloss und lassen sich nicht bearbeiten.
- **Liste:** Wochenliste mit denselben Einträgen.

**API:** `GET /time/entries?from&to[&userId]`, `POST /time/entries`, `PATCH /time/entries/{id}`, `DELETE /time/entries/{id}`, `GET /settings` (Sperre), `GET /holidays`, `GET /projects`, `GET /absences/team` (Hintergrund-Markierungen Feiertag/Abwesenheit).

#### Dialog „Zeit erfassen / Eintrag bearbeiten“  (`12-…`, `13-…`, `12b-…`)
![Dialog mit Fehler](screenshots/13b-zeit-dialog-ohne-pause.png)
Oben ein **dunkelroter Bereich** mit den Zeitfeldern, darunter weiße Felder:
- **Datum**, **Dauer** (H:MM, rechnet das Ende aus – oder umgekehrt), **Beginn**, **Ende** (24-h).
- **Pause (ab 6 Std. Pflicht):** Zeilen „um [Uhrzeit] für [n] Min.“, Button **+ Weitere Pause** (bis 5), X zum Entfernen.
- **Live-Prüfung** (siehe 4.2) als Kacheln im roten Bereich: **rote Fehler-Kachel** („07:15–22:45: 15:30 Std. am Stück ohne Pause – höchstens 6 Stunden sind erlaubt …“) sperrt **Speichern**; **helle Hinweis-Kachel** („Mehr als 10 Stunden …“) nicht. Darunter „Wird als 3 Einträge erfasst: 07:00–12:00 und 12:30–17:00 und 17:30–22:00“.
- **Projekt (optional)** (Standard „Kein Projekt“; archivierte nicht auswählbar), **Beschreibung** (0/1000).
- Beim Bearbeiten: Block „Erstellt von … am …“, „Zuletzt geändert von … am …“.
- Fußzeile: **Löschen** (nur Bearbeiten, mit Rückfrage), Haken **Weitere erstellen** (nur Neu), **Abbrechen**, **Speichern**.
![Zwei Pausen](screenshots/13c-zeit-dialog-bearbeiten.png)
Nach dem Speichern zeigt ein Toast ggf. „Hinweis: Pause zu kurz: 20 statt mindestens 30 Minuten …“ (aus `warnings`).

### 3.4 Abwesenheiten  (`14-abwesenheiten.png`, `14b-abwesenheit-details.png`, `14c-abwesenheit-neu.png`, `15-abwesenheit-krank.png`, `41-ma-abwesenheiten.png`, mobil `ios/14-abwesenheiten.png`)
![Abwesenheiten](screenshots/14-abwesenheiten.png)
Die Seite zeigt zuerst, **was schon da ist** – das Beantragen ist ein Dialog.
- **Kopfzeile:** „Meine Abwesenheiten <Jahr>“, (Chef) Auswahl der Person, Jahres-Pfeile und der Knopf **„Neue Abwesenheit“**.
- **Kompaktes Urlaubskonto** (vier kleine Kacheln): **Resturlaub** („27 von 30 Tagen“ mit schlankem Balken, Übertrag, ggf. „anteilig bis Vertragsende“), **Genommen**, **Beantragt (offen)**, **Krank <Jahr>** (Tage). Hinweis, wenn kein Anspruch hinterlegt ist; roter Hinweis, wenn eine **AU** aussteht.
- **Tabelle aller Abwesenheiten** (Urlaub, Krank, Sonstiges gemeinsam; neueste zuerst): Spalten **Art** (Symbol), **Zeitraum**, **Tage**, **Status** (Offen/Genehmigt/Abgelehnt/Storniert, „Krank gemeldet“, „AU ausstehend“/„AU bestätigt“), **Notiz**; Filter **Alle | Urlaub | Krank | Sonstiges** mit Anzahl. **Zeile antippen = aufklappen** (Notiz, Antwort der Teamleitung, AU-Hinweis; Chef: AU bestätigen, Stornieren/Zurücknehmen). Mobil bleibt es eine kompakte Tabelle (Art, Zeitraum, Tage, Status).
- **„Neue Abwesenheit“** (großer Dialog, mobil Vollbild; Chef: **„Eintragen für“** – Nachträge für andere, auch rückwirkend):
  - **Art:** drei große Chips **Urlaub | Krank | Sonstiges**.
  - **Bereichs-Kalender** (1 oder 2 Monate): erster Tipp = Beginn, zweiter = Ende; Feiertage gelb, bereits Eingetragenes grün; **beim Öffnen ist kein Tag vorausgewählt**.
  - **Von/Bis** (Texteingabe `TT.MM.JJJJ` + Kalenderpopup), Schalter **Nur ein halber Tag** (nur eintägig), **Notiz** (bei Sonstiges **Pflicht „Begründung“**).
  - **Zusammenfassung:** „4 Arbeitstage“ + Zeitraum; Hinweise: Wochenenden/Feiertage zählen nicht (mit Namen), „Resturlaub danach“, zu wenig Kontingent (rot, sperrt – für Chef bei Einträgen für andere nur Warnung), Jahreswechsel (rot), bei Krank: Info „Du bist damit krank gemeldet …“, AU-Hinweis ab Schwelle, Hinweis „Du hast in diesem Zeitraum Urlaub – wird gutgeschrieben“; Chef rückwirkend: „Nachtrag für die Vergangenheit“.
  - **Button:** „Urlaub beantragen“ / „Krankmeldung eintragen“ / „Beantragen“ / „Eintragen“; danach schließt der Dialog und die Liste zeigt den neuen Eintrag.
- Nach Krankmeldung während Urlaub erscheint ein Toast, wie der Urlaub angepasst wurde.
![Krank gewählt](screenshots/15-abwesenheit-krank.png)
**API:** `GET /absences/balance`, `GET /absences?year=`, `GET /absences/preview` (live bei jeder Änderung von Von/Bis/halb), `GET /holidays`, `GET /absences?year=&userId=` (grüne Markierung), `POST /absences`, Chef: `POST /absences/{id}/cancel`, `POST /absences/{id}/sick-note`, `GET /users`, `GET /settings` (`sickNoteAfterDays`).

### 3.5 Anträge (Chef)  (`16-antraege.png`)
![Anträge](screenshots/16-antraege.png)
Karten in dieser Reihenfolge: **AU ausstehend (n)** (je Person: Zeitraum, Kalendertage, „AU nötig ab dem 4. Krankheitstag“, Button **AU bestätigen**) · **Offene Anträge** (Person, Art, Zeitraum, Tage, Resturlaub, Notiz; Buttons **Genehmigen** und **Ablehnen** → Textfeld „Begründung“) · **Genehmigt – bevorstehend** (Button **Zurücknehmen** mit Rückfrage; Tage werden gutgeschrieben) · **Zuletzt entschieden** (letzte 8). Das Menü-Badge zeigt offene Anträge + ausstehende AUs.
**API:** `GET /absences?all=true&status=pending|approved|rejected`, `GET /absences/sick-notes`, `POST /absences/{id}/decision`, `POST /absences/{id}/cancel`, `POST /absences/{id}/sick-note`, `GET /absences/balance?userId=`.

### 3.6 Team und Mitarbeiterseite (Chef)  (`17-…` bis `21-…`)
![Team](screenshots/17-team.png)
**Team:** Karten-Raster (Avatar mit Initialen, Name, Sollzeit, Rolle, Überstunden, Resturlaub, Status „in Ordnung / AU ausstehend / n Zeithinweise“). Tippen öffnet die Mitarbeiterseite. **API:** `GET /overview/team`, `GET /users`.

![Mitarbeiterseite](screenshots/18-mitarbeiter-ueberblick.png)
**Mitarbeiterseite `/team/:id`** – *alles über eine Person* (zeigt auch die Arbeitstage, z. B. „Di–Fr“):
- **Kopf:** großer Avatar, Name, Rolle, E-Mail, Bundesland („wie Firma“ falls kein eigenes), Eintrittsdatum, Sollzeit; Stammdaten bearbeitest du im Reiter *Stammdaten*, Abwesenheiten trägst du unter *Abwesenheiten* ein („Eintragen für“).
- **Fünf Kennzahlen:** Überstundenkonto, Resturlaub, Krank-Tage des Jahres, AU ausstehend, Zeithinweise (90 Tage).
- **Reiter:** *Überblick* (Stammdaten & Sollzeit-Verlauf, Urlaubskonto + Ansprüche je Jahr, Auffälligkeiten, Krank-Liste), *Zeiten* (Monat blättern; je Tag Uhrzeiten, Projekt, Pause, Summe, rote Marke bei Verstoß), *Abwesenheiten* (Jahr; Liste mit Status, Eintragen, Stornieren), *Überstunden* (Monatstabelle).
![Zeiten](screenshots/19-mitarbeiter-zeiten.png) ![Abwesenheiten](screenshots/20-mitarbeiter-abwesenheiten.png) ![Überstunden](screenshots/21-mitarbeiter-ueberstunden.png)
**API:** `GET /users`, `/absences/balance?userId`, `/reports/overtime?userId`, `/compliance?userId`, `/absences?year&userId`, `/time/entries?…&userId`, `/users/{id}/schedules`, `/users/{id}/entitlements`, `/absences/sick-notes`.

### 3.7 Kontrolle (Chef)  (`22-kontrolle.png`)
![Kontrolle](screenshots/22-kontrolle.png)
Vier Kennzahlen (Zeitverstöße 90 Tage, Mitarbeiter mit Auffälligkeiten, AU ausstehend, Mitarbeiter im Minus) · Tabelle **Mitarbeiter im Überblick** (Überstundenkonto, Monatssalden der letzten 6 Monate als farbige Chips, Resturlaub zum Jahresende, Hinweis-Badges; Name verlinkt zur Mitarbeiterseite) · Liste **Zeiteinträge prüfen – Arbeitszeitgesetz** mit Zeitraumwahl (30 Tage / 90 Tage / 12 Monate). **API:** `GET /overview/team`, `GET /compliance`.

### 3.9 Mitarbeiter-Stammdaten und Einstellungen (Chef)
- **Mitarbeiter anlegen und bearbeiten** (unter *Team*: Schaltfläche *Neuer Mitarbeiter*; bestehende Mitarbeiter im Reiter *Stammdaten* ihrer persönlichen Seite, *Archivieren* (aus allen Listen ausgeblendet, nicht anmeldbar, Daten bleiben; Liste über den Button *Archivierte* in der Team-Übersicht, dort *Wiederherstellen*), *Inaktiv* (nur Anmeldung gesperrt, sonst unverändert sichtbar) und am Ende *Mitarbeiter löschen* mit Rückfrage – endgültig inkl. Zeiten und Abwesenheiten; sich selbst kann man nicht löschen; `17-team.png`, `21b-mitarbeiter-stammdaten.png`): Liste (Avatar, Name, E-Mail, Rolle, „inaktiv“, Bundesland, Sollzeit, **Bearbeiten**), **Neuer Mitarbeiter**. Das **Formular** speichert **alles auf einmal** (Stammdaten, Sollzeit-Verlauf, Urlaubsansprüche) mit einer Speicherleiste („Ungespeicherte Änderungen“ – *Verwerfen* / *Speichern*): Name, E-Mail, Rolle, **Bundesland** (erste Option „Wie die Firma (…)“), Eintrittsdatum, Anfangssaldo Überstunden, Passwort (min. 10), **Sollzeit** je Gültigkeitsdatum als „pro Woche“ oder „pro Monat“ (mehrere Zeilen = Verlauf) **mit Arbeitstagen Mo–So** (Chips; Standard Mo–Fr; mindestens ein Tag), **Urlaubstage je Jahr** inkl. Übertrag (neue Jahre entstehen automatisch: gleicher Anspruch, Resturlaub des Vorjahres wird übernommen, Kennzeichnung „automatisch“; nur bei Abweichung ändern), „Aktiv“-Schalter (nicht bei sich selbst). **API:** `GET/POST/PATCH /users`, `GET /users/{id}/schedules`, `GET /users/{id}/entitlements`, `GET /states`.
- **Projekte** (`29-einstellungen-projekte.png`): Liste mit Umbenennen, Archivieren (Schalter), **Löschen** (Rückfrage: „n Zeiten bleiben erhalten als ‚Name (gelöscht)‘“), neues Projekt; ein Speichern für alle Änderungen. **API:** `GET/POST /projects`, `PUT /projects`, `DELETE /projects/{id}`.
- **Feiertage** (`28-einstellungen-feiertage.png`): Bundesland + Jahr wählen → gesetzliche Feiertage; **betriebliche freie Tage** hinzufügen/löschen – wahlweise **ganzer Tag** oder **halber Tag** (z. B. 24.12. und 31.12.: nur 50 % des üblichen Solls, Urlaub zählt dort 0,5 Tage); Knopf „24.12. und 31.12. als halbe Tage eintragen“. **API:** `GET /holidays`, `POST/DELETE /holidays/company`, `GET /states`.
- **Allgemein & Sperren** (`24-einstellungen-allgemein.png`): Firmenname, **Bundesland der Firma** (Standard für alle), **Zeiträume sperren** (Rückwirkungsgrenze „höchstens n Tage“, fest gesperrt bis Datum, „Chef darf trotzdem bearbeiten“), **Krankmeldung** (AU ab n Kalendertagen). Ein Speichern. **API:** `GET/PUT /settings`.
- **Office 365** (`26-einstellungen-office365.png`): Schalter, Tenant-ID, Client-ID, Client-Secret, Postfach, Buttons **Verbindung testen** und **Jetzt abgleichen**, Schritt-für-Schritt-Anleitung. **API:** `GET/PUT /integrations/m365`, `POST …/test`, `POST …/sync`.

### 3.10 Mein Konto  (`30-konto.png`)
![Konto](screenshots/30-konto.png)
Passwort ändern (aktuelles + neues, min. 10 Zeichen). Die Hell/Dunkel-Wahl liegt im Seitenkopf. **API:** `POST /auth/password`, `PUT /auth/theme`, `GET/DELETE /auth/sessions`.

### 3.11 Impressum und Datenschutz  (`90-impressum.png`, `91-datenschutz.png`)
Öffentlich erreichbar (ohne Anmeldung). Kurze Texte, die App sollte sie als Webansicht/Link bereitstellen (`https://beta.steuer-pause.de/impressum` bzw. `/datenschutz`).

### 3.12 Dunkelmodus und Mobil
![Dunkel](screenshots/31-dunkelmodus-uebersicht.png) ![Mobil](screenshots/ios/11-menue.png)
Die Darstellung (*hell / dunkel / automatisch*) wird **pro Benutzer in der Datenbank** gespeichert (`user.theme`) und gilt auf allen Geräten. Mobil gilt: einspaltig, Kacheln untereinander, Teamkalender horizontal scrollbar, Hamburger-Menü.

## 4. Fachliche Regeln

### 4.1 Zeiten
- Eintrag = Beginn + Ende (max. 24 h), optional Projekt und Beschreibung. **Kein Timer**.
- **Keine Doppelbuchung:** Überschneidungen pro Person sind verboten (Anschließen ist erlaubt).
- **Pause** = Lücke zwischen Einträgen. Beim Erfassen gibt man Pausen an (`breaks`); der Server legt n + 1 Einträge an.
- **Audit:** Jeder Eintrag speichert Ersteller/Zeit und letzten Bearbeiter/Zeit (wird im Dialog gezeigt).
- **Sperre:** `effectiveLockedUntil` = Maximum aus *fest gesperrt bis* und *heute − (Rückwirkungsgrenze + 1) Tage*. Gesperrt = nicht anlegen/ändern/löschen/verschieben. Mitarbeiter immer; der Chef nur, wenn „Chef darf trotzdem bearbeiten“ aus ist.

### 4.2 Pausenpflicht nach Arbeitszeitgesetz (Live-Prüfung im Dialog = gleiche Regeln wie der Server)
Eingabe: Beginn `s`, Ende `e` (Minuten seit 0:00), Pausen `[(at, min)]`.
1. `e > s`, sonst Fehler „Das Ende muss nach dem Beginn liegen.“
2. Pausen mit `min > 0` nach `at` sortieren; jede muss nach dem Beginn bzw. der vorherigen Pause **beginnen** und **vor dem Ende enden**; sonst Fehler mit Text.
3. Aus den Pausen ergeben sich **Abschnitte**. Pausen unter **15 Minuten** unterbrechen nicht (der Abschnitt läuft weiter).
4. **Fehler (sperrt Speichern):** Ein Abschnitt (Block ohne Pause ≥ 15 Min.) länger als **6 Stunden**. Server: `422`.
5. **Hinweise (Speichern erlaubt):** Arbeitszeit `w` = Summe der Abschnitte; benötigte Pause `need` = 45 Min. wenn `w > 9 h`, 30 Min. wenn `w > 6 h`, sonst 0; vorhandene Pause (nur Pausen ≥ 15 Min.) kleiner als `need` → „Pause zu kurz“; `w > 10 h` → „Mehr als 10 Stunden“.
6. Der Server berücksichtigt **zusätzlich bereits vorhandene Einträge desselben Tages** (angrenzende Blöcke zählen zusammen). Fehler des Servers (`422`) deshalb immer anzeigen.
Zusätzlich meldet `GET /compliance` die Ruhezeit (< 11 h zwischen Tagesende und Beginn am Folgetag).

### 4.3 Abwesenheiten
- **Keine Sollzeit** (arbeitet nie, z. B. Freelancer): einfach **alle Arbeitstage-Knöpfe abwählen** (oder Sollzeit-Art „keine Sollzeit“). Die Person hat trotzdem ein Eintrittsdatum, im Teamkalender sind alle Tage ausgegraut, am Namen steht „nicht verfügbar“. Technisch: Sollzeit-Art „keine Sollzeit“ (API: `workdays: ""`, `weeklyHours: 0`) – kein Soll, kein Überstundenkonto (erfasste Zeit erzeugt keine Plusstunden), kein Urlaub/keine Krankmeldung buchbar (`no_workdays`), im Teamkalender alle Tage „arbeitet nicht“; Überstunden- und Urlaubskacheln werden ausgeblendet. Ab einem Datum kann wieder eine normale Sollzeit gelten.
- **Arbeitstage** = die **Arbeitstage der Person** (Standard Mo–Fr; bei **Teilzeit** z. B. nur Di–Fr, siehe 4.5a) minus gesetzliche Feiertage des (wirksamen) Bundeslandes minus ganze betriebliche freie Tage; **betrieblich halbe Tage** (24.12./31.12.) zählen 0,5. Halber Tag = 0,5 (nur eintägig). Beispiel: Wer nur Di–Fr arbeitet, verbraucht für drei Urlaubswochen 12 statt 15 Tage.
- **Urlaub:** Mitarbeiter → `pending`; muss genehmigt werden; Kontingent wird geprüft (Anspruch + Übertrag − genommen − beantragt). Chef-Eintrag für andere → sofort `approved`, Kontingent nur Warnung (Nachträge, auch für Vorjahre, auch bei fehlendem Anspruch → Konto kann negativ werden).
- **Sonstiges:** Begründung Pflicht. **Krank:** sofort wirksam, keine Genehmigung.
- Keine Überschneidung mit anderen (offenen/genehmigten) Anträgen; nicht über den Jahreswechsel.
- **Stornieren:** nur Chef (auch genehmigte); Mitarbeiter nicht.
- **Krank während Urlaub:** Meldet sich jemand krank, obwohl Urlaub eingetragen ist, wird **aus diesen Tagen Krankheit**: Die Krankheitstage werden aus dem Urlaub herausgenommen (Urlaub wird storniert, gekürzt oder geteilt – Status und Genehmigung bleiben), als **Krank** eingetragen und die Urlaubstage **sofort gutgeschrieben**. Gilt für Meldungen des Mitarbeiters und für Einträge des Chefs, nur an Arbeitstagen der Person.
- Ändern sich Feiertage/Bundesland/betriebliche freie Tage, werden die gespeicherten Tage offener/genehmigter Abwesenheiten neu gerechnet.

### 4.4 Krankmeldung und AU
Status-Anzeige (nur für Chef und die betroffene Person; Kollegen sehen „abwesend“):
- **Krank gemeldet** – bis einschließlich `sickNoteAfterDays` Kalendertage (Standard 3).
- **AU ausstehend** – länger; zusammenhängende Meldungen (auch über Wochenenden/Feiertage) zählen als **eine** Krankheit.
- **AU bestätigt** – der Chef hat den Eingang bestätigt (gilt für die ganze Phase). Diagnosen werden **nie** erfasst.
Berechnung steht fertig in `sickNote` (`required`, `confirmed`); die App muss nicht selbst rechnen.

### 4.5 Überstundenkonto
Ab Eintrittsdatum bis heute. **Soll** je Arbeitstag **der Person**: bei Wochenstunden `Wochenstunden / Anzahl der Arbeitstage pro Woche` (Vollzeit 5, Di–Fr 4); bei Monatskontingent `Monatsstunden / Arbeitstage des ganzen Monats` (Eintrittsmonat anteilig, laufender Monat bis heute). Wochenenden, freie Wochentage der Person (Teilzeit), Feiertage und ganze betriebliche freie Tage haben **kein Soll**, **betrieblich halbe Tage nur 50 % Soll**; **genehmigte** Abwesenheit mindert das Soll. Wer an einem freien Wochentag arbeitet, bekommt dafür **Plusstunden** (Ist ohne Soll). **Ist** = erfasste Stunden. Konto = Anfangssaldo + Summe der Monatssalden. Der **Sollzeit-Verlauf** erlaubt wechselnde Sollzeiten ab Datum.

### 4.5a Teilzeit: individuelle Arbeitstage
Manche Mitarbeiter arbeiten nur bestimmte Wochentage (Beispiel: nur **Di–Fr**) und haben deshalb **weniger Urlaubstage**. Die Arbeitstage stehen **pro Sollzeit-Eintrag** (also mit Gültigkeitsdatum; bei Änderungen entsteht ein neuer Eintrag) als ISO-Wochentage `1` (Mo) … `7` (So), Standard `12345`, Teilzeit z. B. `2345`.
- **Urlaub, Krankheit, Sonstiges:** `days` zählt nur Tage, die Arbeitstage der Person sind (Preview, Antrag, Konto). Eine Abwesenheit, die nur freie Tage enthält, ist ungültig („enthält keine Arbeitstage“).
- **Urlaubsanspruch:** wird weiterhin **je Jahr manuell** gesetzt. Empfehlung: anteilig zum Vollzeit-Anspruch (`Vollzeit × Arbeitstage ÷ 5`, z. B. 30 × 4 ÷ 5 = **24 Tage**). Das Formular zeigt dazu einen Hinweis.
- **Soll/Überstunden:** `Wochenstunden ÷ Arbeitstage` je Arbeitstag; an freien Wochentagen kein Soll → **Arbeit dort = Plusstunden**. Beim Erfassen an einem freien Tag zeigt der Dialog einen Hinweis.
- **Feiertage** auf einen freien Wochentag (z. B. Ostermontag bei Di–Fr) verbrauchen nichts und werden im Preview nicht aufgeführt.
- **Krankheitsphasen** (AU-Berechnung) laufen über freie Wochentage hinweg zusammen (Fr krank, Mo frei, Di krank = eine Krankheit).
- **Anzeige:** Im Teamkalender sind freie Wochentage **grau schraffiert** („arbeitet nicht (Teilzeit)“, keine Abwesenheit, nicht rot); in der Wochenansicht der Zeiterfassung ebenso hinterlegt; im Bereichs-Kalender der Abwesenheiten ausgegraut; im Teamkalender der Übersicht erscheinen sie ebenso als „arbeitet nicht“.
- **API:** `workdays` in `POST/PATCH /users`, `GET/PUT /users/{id}/schedules…`, `GET /users` (aktuell), `GET /users/workdays` (alle, für Kalender), `GET /absences/preview` (`workdays`, `workdaysLabel`).

![Teilzeit anlegen](screenshots/60-teilzeit-neuer-mitarbeiter.png)
![Urlaubsvorschau Teilzeit](screenshots/61-teilzeit-urlaub-vorschau.png)
![Teamkalender Teilzeit](screenshots/62-teilzeit-teamkalender.png)
![Übersicht Teilzeit](screenshots/63-teilzeit-uebersicht-anna.png)
![Zeiterfassung Teilzeit](screenshots/64-teilzeit-zeiterfassung-anna.png)

### 4.6 Feiertage und Bundesland
Berechnet für alle 16 Länder (Neujahr, Karfreitag, Ostern, 1. Mai, Himmelfahrt, Pfingsten, Fronleichnam, 3. Oktober, Reformationstag, Allerheiligen, Buß- und Bettag, Weihnachten …). Jeder Benutzer hat ein eigenes Bundesland **oder** `null` = das der Firma (`settings.companyState`). Maßgeblich: `effectiveState`.

### 4.7 Office-365-Kalender (optional)
Genehmigte Abwesenheiten (Krankmeldungen sofort) → ganztägige Termine im gemeinsamen Kalender („Name – Urlaub“; Krank und Sonstiges neutral „Name – abwesend“; nie Notizen). Stornierung entfernt den Termin. Das betrifft nur den Server; die App muss nichts tun.

## 5. Design-System

### 5.1 Marke und Farben
Marke **Steuer-Pause**, Logo als Vektor (Wortmarke „STEUER PAUSE“ + rotes Zeichen). Primärfarbe **Dunkelrot `#8A100F`**.

| Token | Hell | Dunkel | Verwendung |
|---|---|---|---|
| `bg` | `#F7F5F4` | `#110E0E` | Seitenhintergrund |
| `surface` | `#FFFFFF` | `#1A1616` | Karten, Dialoge |
| `surface-2` | `#F3EFED` | `#241E1E` | Kacheln, Felder, Tabs |
| `border` | `#E7E1DF` | `#342B2B` | Linien |
| `text` | `#1B1415` | `#F2ECEA` | Text |
| `muted` | `#756B69` | `#A89C99` | Nebentext |
| `primary` | `#8A100F` | `#B5201E` | Buttons, aktive Navigation, Akzente |
| `primary-soft` | `#F8E8E7` | `#3B1B1A` | aktiver Menüpunkt, sanfte Flächen |
| `success` / `-soft` | `#1B7F4B` / `#E3F4EA` | `#4ADE80` / `#12301F` | Urlaub, genehmigt, Plus |
| `warn` / `-soft` | `#B45309` / `#FDF0DC` | `#FBBF24` / `#3A2C0C` | offen/beantragt, Warnhinweise |
| `danger` / `-soft` | `#C62828` / `#FDEAEA` | `#FF6B6B` / `#3D1A1A` | Krank/abwesend, Fehler, Minus |
| `hol` (Feiertag) | `#FDF0C9` | `#4B3D10` | Feiertage im Kalender |
| `we` (Wochenende) | `#F4F0EE` | `#1D1818` | Wochenende |

**Status-Badges** (Pille, kleine Schrift, 600): *Offen* orange (warn) · *Genehmigt* grün · *Abgelehnt/Storniert* rot/grau · *Krank gemeldet* rot · *AU ausstehend* rot · *AU bestätigt* grün · Rollen: *Chef* dunkelrot (brand), *MA* grau.
**Kalenderfarben:** Urlaub grün, beantragt grün schraffiert, krank/abwesend **immer rot**, Feiertag gelb.
**Zahlen:** Minus (Überstunden) rot, Plus grün.

### 5.2 Typografie, Form, Abstände
- Schrift **Inter** (variable); iOS: **SF Pro** ist ein passender Ersatz. Überschriften fett, enge Laufweite; Nebentexte `muted`.
- Karten: Radius **14 pt**, 1-px-Rand, weicher Schatten, Innenabstand ca. 18–22 pt. Buttons: Radius ca. 10–12 pt, primär = dunkelrot gefüllt mit weißer Schrift, sekundär = weiß mit Rand, destruktiv = roter Text (`ghost-danger`), kleine Varianten (`sm`).
- Eingabefelder: Höhe ca. 40–42 pt, Radius 10, Rand `border`, Fokus dunkelrot. Daten als Textfeld im Format `TT.MM.JJJJ` mit Kalender-Popup, Zeiten als `HH:MM`.
- Icons: **Lucide**-Linienicons (Strichstärke ~1,75). iOS-Entsprechungen: SF Symbols (z. B. `clock`, `calendar`, `person.2`, `checkmark.shield`, `chart.bar`, `gearshape`, `thermometer`, `airplane`).
- **Mikrointeraktionen:** Dialoge als Overlay mit Unterschatten, Toasts unten rechts (rot bei Fehlern), Speicherleiste unten in Formularen mit „Ungespeicherte Änderungen“, Bestätigungsdialoge vor Löschen/Stornieren.

### 5.3 Komponenten (Mapping auf SwiftUI-Vorschlag)
| Web | iOS-Vorschlag |
|---|---|
| Seitenleiste | `TabView` mit 3 Tabs (Übersicht, Zeit, Abwesenheiten) + für die Teamleitung ein 4. Tab „Team“ (Anträge, Team mit Mitarbeiterseiten, Kontrolle, Einstellungen als Liste) und Menü „Mehr“ (Konto, Impressum, Datenschutz, Abmelden) |
| Wochenkalender (FullCalendar) | eigene Wochenansicht (`ScrollView` + `Canvas`/Grid) oder Tagesansicht auf dem iPhone; Drag/Resize mit Gesten |
| Karten/Kacheln | `GroupBox`/eigene Card-Views, Radius 14 |
| Status-Badge | `Text` mit `Capsule`-Hintergrund |
| Bereichs-Kalender | `MultiDatePicker` oder eigener Monatskalender mit Bereichsauswahl |
| Dialog „Zeit erfassen“ | Sheet (`.sheet`) mit Formular, roter Kopfbereich wie im Web |
| Toast | kurze Banner-Einblendung |
| Speicherleiste | Toolbar-Button „Sichern“ + `.confirmationDialog` bei Verwerfen |

## 6. Datenmodell (Entitäten)
- **User:** `id`, `email` (eindeutig), `name`, `role` (`chef`|`ma`), `state` (Bundesland oder null), `employmentStart`, `openingOvertimeHours`, `active`, `theme`.
- **WorkSchedule (Sollzeit-Verlauf):** `userId`, `validFrom`, `weeklyHours` **oder** `monthlyHours`, `workdays` (Ziffern 1–7, Standard `12345`).
- **VacationEntitlement:** `userId`, `year`, `days`, `carryover`.
- **TimeEntry:** `id`, `userId`, `projectId?`, `deletedProjectName?`, `description`, `startedAt`, `endedAt`, `createdAt/By`, `updatedAt/By`.
- **Project:** `id`, `name` (eindeutig), `active`.
- **Absence:** `id`, `userId`, `type`, `startDate`, `endDate`, `halfDay`, `days`, `status` (`pending`|`approved`|`rejected`|`cancelled`), `note`, `decidedBy/At`, `decisionNote`, AU-Bestätigung (`sickNoteConfirmedAt/By`).
- **CompanyHoliday:** `id`, `date`, `name`.
- **Settings (Einzelzeile):** `companyName`, `companyState`, `lockedUntil`, `pastDaysLimit`, `chefBypassLock`, `sickNoteAfterDays`.
- **Session:** gehasht gespeichert; `kind` (web/app), `label`, `createdAt`, `expiresAt`.

## 7. Empfehlungen für die iOS-App

1. **Zuerst:** Anmeldung (Token im Keychain, Face-ID-Sperre), Übersicht, Zeiterfassung (Tages-/Wochenansicht + Dialog mit Pausen und Live-Prüfung), Abwesenheiten. Danach die Chef-Bereiche.
2. **Eine Wahrheit:** Fachlogik (Arbeitstage, AU-Status, Soll, Sperre, Verstöße) **nicht nachbauen**, sondern vom Server lesen (`preview`, `sickNote`, `locked`, `warnings`, `/compliance`). Nur die Pausen-Live-Prüfung (4.2) wird lokal wiederholt, damit der Dialog sofort reagiert.
3. **Zeitzonen:** Kalenderlogik in `Europe/Berlin`; an die API UTC-ISO-Strings senden (`ISO8601DateFormatter` mit Millisekunden).
4. **Fehler:** `error`-Text 1:1 anzeigen; `401` → Abmelden; `423`/`422`/`409` als normale, erklärende Meldung.
5. **Nach jeder Änderung** betroffene Daten neu laden (Zeiten, Konto, Überstunden, Teamkalender, Hinweise).
6. **Datenschutz:** Krankheit/AU nur für Chef und Betroffene anzeigen (Server liefert bereits die richtige Sicht); sensible Bildschirme im App-Switcher unscharf machen; kein Logging von Tokens/Antworten.
7. **Push-Benachrichtigungen** gibt es noch nicht (z. B. „Antrag genehmigt“ oder „AU ausstehend“) – wäre eine Erweiterung mit APNs; die API müsste dann ein Geräte-Token speichern.
8. **Barrierefreiheit/Lokalisierung:** Texte sind durchgehend Deutsch; Dynamic Type, VoiceOver-Labels für Icon-Buttons (Web nutzt `aria-label`s wie „Menü öffnen“, „Vorheriger Monat“).


**Ansicht des Teamkalenders anpassen:** Jede Person kann auf der Übersicht über „Ansicht anpassen“ die Zeilen anordnen (ziehen oder Pfeile) und Kollegen per Häkchen ab- bzw. anwählen. Nach „Fertig“ sehen nur noch die gewählten Kollegen im Kalender (und in den Zahlen „x von y da“); „n ausgeblendet“ weist darauf hin. Beides wird pro Person in der Datenbank gespeichert; „Zurücksetzen“ zeigt wieder alle, alphabetisch.

## Arbeitstage und Urlaubs-Wochentage (zwei Einstellungen)

Pro Sollzeit-Zeitraum gibt es zwei getrennte Wochentag-Einstellungen:
- **Arbeitstage:** Wann die Person tatsächlich da ist: Planung (Teamkalender), Soll und Überstunden.
- **Urlaub zählt auf** (Standard „die Arbeitstage“): Auf welche Wochentage Urlaub gerechnet wird. Beispiel: Walter arbeitet nur Di und Do, sein Jahresurlaub gilt aber für eine 5-Tage-Woche. Dann steht bei *Arbeitstage* „Di, Do“ und bei *Urlaub zählt auf* „Mo–Fr“. Jeder Urlaubstag (auch auf Mo, Mi, Fr) zählt **1 Tag** vom Jahresurlaub und mindert das Soll um **Wochenstunden ÷ Anzahl der Urlaubstage** (16 Std. ÷ 5 = 3,2 Std.); bei Monatskontingent entsprechend Monatsstunden ÷ Urlaubs-Wochentage des Monats. Krank und Sonstiges zählen weiter nur auf den Arbeitstagen.
- Im Antragsformular sind die Urlaubs-Wochentage ausgegraut, wenn nicht Urlaub gewählt ist; die Vorschau nutzt die passende Einstellung (`GET /absences/preview?type=`).

## Vertragsende (Kündigung/Austritt)

In den Stammdaten (Team → Mitarbeiter → Reiter *Stammdaten*) gibt es das Feld **Vertragsende** (leer = unbefristet). Wirkung:
- **Überstunden:** Das Konto läuft nur bis zum Vertragsende, danach gibt es kein Soll mehr; der Stand zum Vertragsende bleibt stehen.
- **Urlaub:** Im Austrittsjahr wird der Anspruch **anteilig** gerechnet (1/12 je vollem Monat, auf halbe Tage aufgerundet; ein Monat zählt voll, wenn das Ende auf den Monatsletzten fällt). Für spätere Jahre gibt es keinen Anspruch. Die Restzahl zum Austritt (Urlaubsabgeltung) steht im Urlaubskonto.
- **Abwesenheiten:** Anträge, die nach dem Vertragsende liegen, werden abgelehnt (`after_contract_end`).
- **Anzeige:** In der Team-Übersicht steht an der Karte „Vertrag endet TT.MM.JJJJ“ bzw. „Vertrag beendet“, auf der Mitarbeiterseite im Kopf. Im Teamkalender ist die Person nach dem Ende ausgegraut („Vertrag beendet“) – nur für die Teamleitung. Kolleginnen und Kollegen sehen das Vertragsende nicht.
- Das Konto bleibt aktiv, bis es manuell auf „inaktiv“ oder „archiviert“ gestellt wird.

## E-Mail-Benachrichtigungen und „Passwort vergessen“

Der Versand läuft über Microsoft Graph (Anwendungsberechtigung `Mail.Send`) mit derselben App-Registrierung wie der Office-365-Kalender. Unter *Einstellungen → Benachrichtigungen* (Chef):

| Benachrichtigung | Empfänger | Schalter |
|---|---|---|
| Neuer Antrag (Urlaub/Sonstiges, wartet auf Entscheidung) | alle aktiven Chefs außer dem Antragsteller | an/aus |
| Antrag genehmigt oder abgelehnt (mit Begründung) | der Mitarbeiter | an/aus |
| Passwort vergessen (Link, 1 Stunde gültig, einmalig) | die Person | **fest an**, nicht abwählbar |

Absender-Postfach und **Adresse der App** (für die Links, z. B. `https://beta.steuer-pause.de`) werden dort eingetragen; mit „Testnachricht an mich senden“ lässt sich der Versand prüfen. In Produktion funktioniert „Passwort vergessen“ nur mit eingetragener App-Adresse. Fehler beim Versand blockieren nichts und erscheinen als „Letzter Fehler“ auf der Seite. Die Anmeldeseite hat den Link *Passwort vergessen?* (`/passwort-vergessen`, danach `/passwort-zuruecksetzen?token=…`). Krankmeldungen und Einträge der Teamleitung lösen keine Antrags-Mails aus.


## Rechte und Aufgaben-Boards

**Einstellungen → Rechte** (nur Chef): je Benutzer die Rolle (Chef / MA) und Zusatzrechte als Schalter. Das Recht „Aufgaben-Boards“ schaltet den Menüpunkt **Aufgaben** frei (Chefs haben standardmäßig alle Rechte, können sie sich aber ebenfalls ab- und wieder anschalten).

**Aufgaben** (Trello-/Planka-Stil): Startseite mit „Meine Aufgaben“ und allen sichtbaren Boards. Jeder mit dem Recht darf Boards anlegen; ein neues Board ist **privat** (nur Besitzer). Der Besitzer lädt Mitarbeiter ein oder entfernt sie, oder stellt das Board auf **öffentlich** (alle mit dem Recht dürfen bearbeiten). Spalten legt man selbst an (umbenennen, per Ziehen oder Menü verschieben, löschen). Karten mit Titel, Beschreibung, Frist (rot = überfällig, gelb = bald), Farbe und beliebig vielen Verantwortlichen (runde Initialen-Symbole); per Drag & Drop zwischen Spalten, Haken = erledigt. Filter: „Nur meine Aufgaben“, „Überfällig“, „Erledigte ausblenden“, Suche, Person, Frist (pro Board gemerkt). Offene Boards aktualisieren sich alle 10 Sekunden.
