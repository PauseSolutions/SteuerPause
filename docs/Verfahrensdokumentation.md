---
title: "Verfahrensdokumentation – Steuer-Pause HR-Portal"
subtitle: "Zeiterfassung, Abwesenheiten, Aufgaben und Rechnungsstellung (inkl. E-Rechnung)"
author: "Pause Steuerberatungsgesellschaft mbH"
date: "Stand: 15.12.2026 · Dokumentversion 1.0"
lang: de-DE
---

# 0 Vorbemerkung und Dokumentenkontrolle

Diese Verfahrensdokumentation beschreibt das **Steuer-Pause HR-Portal** (nachfolgend „Portal“) so, wie es in der Pause Steuerberatungsgesellschaft mbH eingesetzt wird. Sie orientiert sich an der Gliederung der **GoBD** (BMF-Schreiben vom 28.11.2019, Rn. 151 ff.: allgemeine Beschreibung, Anwenderdokumentation, technische Systemdokumentation, Betriebsdokumentation) und dient als Nachweis, dass Inhalt, Aufbau, Ablauf und Ergebnisse des Verfahrens vollständig und schlüssig nachvollziehbar sind.

**Abgrenzung.** Das Portal ist **kein Buchführungs- oder Lohnabrechnungsprogramm**. Steuerlich relevant sind ausschließlich die vom Portal erzeugten **Ausgangsrechnungen und Stornorechnungen** (Abschnitt 4). Diese werden als PDF/XML-Dateien an das Buchführungssystem der Kanzlei übergeben; Buchungen, Umsatzsteuer-Voranmeldungen und Zahlungsverkehr finden außerhalb des Portals statt. Die Zeiterfassung, die Abwesenheiten und die Aufgaben-Boards sind betriebliche Aufzeichnungen (Arbeitszeitnachweis, Urlaubsverwaltung) ohne unmittelbaren Buchungsbezug.

**Hinweis zur Verbindlichkeit.** Dieses Dokument beschreibt den Ist-Zustand des Verfahrens und die technischen und organisatorischen Maßnahmen. Es ersetzt keine Zertifizierung oder steuerliche Prüfung. Stellen, die der Betreiber (die Kanzlei) selbst festlegen oder bestätigen muss, sind mit **„[ergänzen]“** gekennzeichnet; sie stehen gesammelt im Abschnitt 9.

| | |
|---|---|
| Dokumentverantwortlich | [ergänzen: Name, Funktion] |
| Fachlich verantwortlich (Anwender) | Geschäftsführung / Teamleitung |
| Technisch verantwortlich (Betrieb) | [ergänzen: Name / Dienstleister] |
| Gültig ab | [ergänzen: Datum der Inbetriebnahme] |
| Nächste Überprüfung | spätestens 12 Monate nach Inbetriebnahme sowie bei jeder wesentlichen Änderung |

**Änderungshistorie dieses Dokuments**

| Version | Datum | Änderung | Bearbeiter |
|---|---|---|---|
| 1.0 | 15.12.2026 | Erstfassung | [ergänzen] |

# 1 Allgemeine Beschreibung

## 1.1 Zweck und Einsatzbereich

Das Portal unterstützt die Kanzlei bei:

1. **Zeiterfassung** der Mitarbeitenden (Arbeitszeitnachweis, Überstundenkonto, Pausenkontrolle nach Arbeitszeitgesetz),
2. **Abwesenheiten** (Urlaub, Krankheit, Sonstiges) einschließlich Urlaubskonto und Genehmigung,
3. **Aufgaben-Boards** (interne Aufgabenverwaltung),
4. **Rechnungsstellung** (Kunden, Leistungskatalog nach StBVV, Rechnungsentwurf, Freigabe, Versand, Stornierung, E-Rechnung nach EN 16931 als ZUGFeRD/XRechnung),
5. **Verwaltung** von Benutzern, Rechten, Feiertagen und Einstellungen.

## 1.2 Beteiligte und Rollen

| Rolle | Beschreibung |
|---|---|
| **Chef (Administrator)** | Vollzugriff; verwaltet Benutzer, Rechte, Einstellungen, Leistungskatalog, Vorlagen und das Signatur-Zertifikat. Entspricht der Geschäfts- bzw. Teamleitung. |
| **MA (Mitarbeiter)** | Sieht und bearbeitet nur eigene Zeiten und Abwesenheiten; nutzt Boards und, wenn freigeschaltet, die Rechnungsfunktionen. |
| **Zusatzrechte** | Je Benutzer einstellbar (Einstellungen → Rechte): *Boards*, *Rechnungen: erstellen*, *Rechnungen: freigeben* (prüfen, zurückgeben, freigeben, stornieren), *Rechnungen: versenden* (E-Mail an Kunden, als versendet markieren, Zahlungen buchen). „Freigeben“ und „Versenden“ schließen „Erstellen“ ein. |
| **Betreiber** | Betreibt Server, Datenbank und Datensicherung (Abschnitt 6). |

## 1.3 Aufbewahrung und gesetzliche Grundlagen

Maßgebliche Vorschriften (Auswahl, vom Betreiber zu prüfen): §§ 145–147 AO, GoBD, § 14 UStG (Rechnungsangaben, E-Rechnung), § 14b UStG (Aufbewahrung von Rechnungen), § 16 ArbZG (Aufzeichnung der Arbeitszeit), BUrlG, DSGVO/BDSG.

| Datenart | Aufbewahrung | Anmerkung |
|---|---|---|
| Ausgangsrechnungen und Stornorechnungen (PDF und XML) | 8 Jahre ab Ende des Kalenderjahres der Ausstellung (§ 147 Abs. 1 Nr. 4, Abs. 3 AO, Fassung ab 2025: Buchungsbelege) [ergänzen: Bestätigung der Kanzlei] | Es gibt keine automatische Löschung im Portal. |
| Rechnungsverlauf (Freigabe, Versand, Kommentare) | wie die Rechnung | Teil der Nachvollziehbarkeit. |
| Zeiterfassung, Abwesenheiten | [ergänzen: Frist, z. B. Dauer des Arbeitsverhältnisses plus gesetzliche Nachweisfristen] | |
| Aufgaben-Boards | nach betrieblichem Bedarf | |

## 1.4 Systemlandschaft im Überblick

```
Browser / App (HTTPS)  ──►  Reverse Proxy (Coolify/Traefik, TLS)  ──►  Portal-Server (Node.js)
                                                                         │
                                                                         ├──►  PostgreSQL-Datenbank (alle Daten, auch archivierte PDFs)
                                                                         ├──►  Microsoft 365 (optional): Kalender, E-Mail-Versand (Graph API)
                                                                         └──►  gesetze-im-internet.de (nur auf Klick: Gebührentabellen StBVV prüfen)
```

Es werden **keine Daten an Dritte übermittelt**, außer an die ausdrücklich eingerichteten Dienste: Microsoft 365 (Kalender-Termine „Abwesend“, Benachrichtigungs- und Rechnungs-E-Mails) und – lesend ohne Personenbezug – die Veröffentlichung der StBVV auf gesetze-im-internet.de.

# 2 Anwenderdokumentation

## 2.1 Anmeldung und Zugriff

* Anmeldung mit E-Mail-Adresse und Passwort; Passwörter werden nur als **argon2id-Hash** gespeichert. „Passwort vergessen“ erzeugt einen Einmal-Link per E-Mail.
* Nach 5 Fehlversuchen wird die Anmeldung zeitweise gesperrt; zusätzlich gilt ein Rate-Limit je IP.
* Sitzungen laufen serverseitig (httpOnly-Cookie, 14 Tage; native App 30 Tage, verlängert bei Nutzung). Abmeldung beendet die Sitzung sofort.
* Wer nicht angemeldet ist, erreicht nur Anmeldeseite, Impressum und Datenschutzerklärung.

## 2.2 Zeiterfassung

* Zeiten werden im Kalender (Woche/Tag/Liste) angelegt, verschoben oder geändert. Pro Eintrag sind Projekt (optional) und Beschreibung möglich.
* **Plausibilitätsprüfungen des Servers:** keine Überschneidung eigener Zeiten; **Pausenpflicht** (mehr als 6 Stunden am Stück ohne Pause lassen sich nicht speichern); Hinweise bei zu kurzer Pause, mehr als 10 Stunden Tagesarbeitszeit und weniger als 11 Stunden Ruhezeit.
* **Sperren:** Der Chef kann Zeiträume sperren („höchstens N Tage rückwirkend“ und/oder festes Datum, z. B. abgerechnete Monate). Gesperrte Zeiträume sind für Mitarbeitende nicht mehr änderbar.
* **Nachvollziehbarkeit:** Jeder Eintrag speichert, **wann und von wem** er erstellt und zuletzt geändert wurde (sichtbar im Bearbeiten-Dialog und in der Liste).
* Das **Überstundenkonto** wird laufend aus Soll (Sollzeit-Verlauf je Gültigkeitsbeginn, Feiertage, Abwesenheit) und Ist berechnet.

## 2.3 Abwesenheiten

* Urlaub wird beantragt und vom Chef genehmigt oder abgelehnt (mit Begründung); Krankmeldungen erfolgen ohne Genehmigung; „Sonstiges“ braucht eine Begründung.
* Das Urlaubskonto (Anspruch, Resturlaub, Resturlaub-Prüfung) wird serverseitig berechnet; Krankheit während Urlaub kürzt den Urlaub automatisch.
* Genehmigte Abwesenheiten können als ganztägige Termine „Abwesend“ in einen Microsoft-365-Kalender geschrieben werden (optional).

## 2.4 Aufgaben-Boards

Boards mit Spalten und Karten (Fristen, Verantwortliche), privat oder öffentlich; Zugriff nur mit dem Recht „Boards“.

## 2.5 Rechnungsstellung – Ablauf

### 2.5.1 Voraussetzungen (Stammdaten)

1. **Firmendaten (Absender)** unter Einstellungen → Rechnungen: Firmenname, Anschrift, Land, USt-IdNr. oder Steuernummer, Ansprechperson, E-Mail, Telefon, IBAN. **Fehlt eine Pflichtangabe, ist sie rot markiert und es lassen sich keine Rechnungen anlegen.** Zusätzlich: Nummernkreis, Zahlungsziel, Standard-Steuersatz, Texte, Kleinunternehmer-Kennzeichen (firmenweit), Design.
2. **Kunden** (Name, Anschrift, Land; für XRechnung zusätzlich E-Mail, ggf. Leitweg-ID). Ein Kunde mit Rechnungen kann nur archiviert, nicht gelöscht werden.
3. **Leistungskatalog** (nur Chef): eigene Leistungen und die aus der StBVV übernommene Standardliste; **Gebührentabellen A–C** werden serverseitig berechnet. Die Tabellen lassen sich auf Klick anhand des offiziellen XML von gesetze-im-internet.de prüfen und – nach Ansicht der Unterschiede – übernehmen oder auf die eingebaute Fassung zurücksetzen; bei Fehlern (Quelle nicht erreichbar, Aufbau geändert) wird nichts geändert und eine Meldung angezeigt.
4. **Rechnungsvorlagen** (nur Chef): Standard-Rechnungen mit Texten und Positionen.

### 2.5.2 Lebenszyklus einer Rechnung

```
Entwurf ──abgeben──► Zur Freigabe ──freigeben──► Offen ──bezahlt──► Bezahlt
   ▲                     │  │                      │
   └──── zurückgeben ────┘  └─ zurückziehen        └─ stornieren ──► Original „Storniert“ + neue Stornorechnung
         (mit Kommentar)
```

| Schritt | Wer | Wirkung |
|---|---|---|
| Entwurf anlegen / ändern | Ersteller (oder Freigeber) | Entwurf ohne Nummer; jederzeit änderbar und löschbar. |
| Zur Freigabe abgeben | Ersteller | Pflichtangaben werden geprüft; Rechnung ist für den Ersteller gesperrt; Freigeber werden per E-Mail benachrichtigt. |
| Zurückgeben (Pflichtkommentar) | Freigeber | Zurück an den Ersteller, Kommentar im Verlauf. |
| **Freigeben** | Freigeber (bei aktiviertem **Vier-Augen-Prinzip** nicht die eigene Rechnung) | **Vergabe der fortlaufenden Rechnungsnummer**, Einfrieren der Absender- und Kundenangaben, Erzeugen von **E-Rechnung (XML)** und **archiviertem PDF**; ab hier **unveränderbar**. |
| Versenden | Versender | E-Mail mit PDF (und optional XRechnung) über Microsoft 365, oder „als versendet markieren“ (Versand außerhalb); Empfänger, Zeitpunkt und Nutzer stehen im Verlauf. |
| Bezahlt buchen | Versender | Setzt/entfernt den Zahlungsstatus; der Inhalt der Rechnung ändert sich nicht. |
| **Stornieren** | Freigeber | Erzeugt eine **Stornorechnung** (eigene Nummer, negative Beträge, Bezug zur Originalrechnung, optionaler Grund); das Original bleibt unverändert. |

Gelöscht werden können **nur Entwürfe**. Eine freigegebene Rechnung kann weder geändert noch gelöscht werden; Korrekturen erfolgen ausschließlich per Stornorechnung und neuer Rechnung.

### 2.5.3 Prüfen der Dokumente

In jeder freigegebenen Rechnung zeigt der Abschnitt **„Dokumentensicherheit“** Prüfsumme, Signatur und den Knopf **„Dokument prüfen“**. Unter Einstellungen → Rechnungen lassen sich **alle archivierten Dokumente** prüfen und **hochgeladene PDF-Dateien** darauf prüfen, ob sie unverändert aus dem Portal stammen.

# 3 Technische Systemdokumentation

## 3.1 Architektur und eingesetzte Software

| Bereich | Technik |
|---|---|
| Server | Node.js 22, Fastify 5, TypeScript (strikt), Zod (Eingabevalidierung) |
| Datenbank | PostgreSQL 17, Zugriff über Drizzle ORM; Schemaänderungen ausschließlich über versionierte SQL-Migrationen (`server/drizzle/`), die beim Start automatisch und in Reihenfolge angewendet werden |
| Oberfläche | React 19, Vite, TanStack Query, React Router, FullCalendar |
| PDF/E-Rechnung | pdfkit (PDF/A-3b mit eingebetteten Schriften), eigener CII-Generator (EN 16931, ZUGFeRD/Factur-X und XRechnung 3.0), node-forge/@signpdf (digitale Signatur) |
| Betrieb | Docker-Container (Dockerfile im Repository), Bereitstellung über Coolify, Reverse Proxy mit TLS |
| Qualitätssicherung | Automatische Tests (Server, Oberfläche, End-to-End im Browser) bei jeder Änderung (CI); Validierung der E-Rechnungen und PDF/A mit dem Mustang-Validator |

Der **Quellcode** liegt versioniert in Git (Repository `PauseSolutions/SteuerPause`); jede Änderung ist über Commit-Historie nachvollziehbar.

## 3.2 Datenmodell (fachliche Tabellen)

| Bereich | Tabellen |
|---|---|
| Benutzer und Sicherheit | `users`, `sessions`, `password_resets`, `api_keys`, `work_schedules` |
| Einstellungen | `settings`, `company_holidays`, `m365_integration`, `calendar_events` |
| Zeit und Abwesenheit | `clients` (mit Betreuer, mit Kunde verknüpfbar), `client_services`, `time_entries`, `vacation_entitlements`, `absences` |
| Aufgaben | `boards`, `board_members`, `board_columns`, `board_cards`, `card_assignees` |
| Rechnungen | `invoices`, `invoice_items`, `invoice_events` (Verlauf), `invoice_pdfs` (Archiv), `invoice_customers`, `invoice_services`, `invoice_templates`, `invoice_settings`, `stbvv_data`, `signing_cert` |

## 3.3 Ordnungsmäßigkeit der Rechnungen (GoBD-relevante Eigenschaften)

| Anforderung | Umsetzung |
|---|---|
| **Vollständigkeit** | Eine Rechnung lässt sich nur anlegen/abgeben/freigeben, wenn alle Pflichtangaben nach § 14 UStG in den Einstellungen und beim Kunden vorhanden sind; der Server prüft jede Aktion erneut. |
| **Richtigkeit** | Beträge, StBVV-Gebühren, Rabatte, Steuerbeträge und Summen werden **ausschließlich serverseitig** berechnet und gerundet; Oberfläche und Server verwenden dieselbe Rechenlogik. |
| **Zeitgerechtheit** | Jeder Verlaufseintrag und jede Archivierung trägt einen Zeitstempel (Serverzeit). |
| **Ordnung** | Rechnungen sind nach Nummer, Datum, Kunde und Status auffindbar und filterbar. |
| **Fortlaufende, eindeutige Nummer** | Die Nummer wird **erst bei der Freigabe** aus einem Zähler je Nummernkreis vergeben (Datenbank-Transaktion mit Zeilensperre); Entwürfe verbrauchen keine Nummer. Stornorechnungen erhalten Nummern aus **demselben Kreis**. Damit entstehen keine Lücken durch gelöschte Entwürfe. |
| **Unveränderbarkeit** | Nach der Freigabe sind Änderungen und Löschen serverseitig gesperrt (HTTP 409). Absender- und Kundenangaben werden bei der Freigabe als **Schnappschuss in der Rechnung** gespeichert, spätere Änderungen an Stamm- oder Firmendaten wirken nicht zurück. Das Rechnungs-PDF wird **einmal erzeugt und archiviert**; jeder Abruf liefert exakt diese Bytes. |
| **Nachvollziehbarkeit / Verlauf** | `invoice_events` protokolliert: angelegt, abgegeben, zurückgezogen, zurückgegeben (mit Kommentar), freigegeben, versendet (Empfänger), als versendet markiert, bezahlt/Zahlung zurückgenommen, storniert, Kommentare – jeweils mit Benutzer und Zeit. Der Name wird als Text mitgespeichert und bleibt auch erhalten, wenn das Benutzerkonto später gelöscht wird. |
| **Stornierung** | Eigenes Dokument (Typ `storno`), Bezug zur Originalrechnung, negative Beträge, eigene Nummer; E-Rechnung als **Gutschrift (TypeCode 381)** mit Verweis auf die Originalrechnung. |
| **E-Rechnung** | Beim Freigeben entstehen **ZUGFeRD/Factur-X (EN 16931)** im PDF/A-3 und **XRechnung 3.0 (CII)**; beide werden zusammen mit der Rechnung unveränderbar gespeichert. Ohne vollständige Pflichtangaben kommt keine Freigabe zustande. |
| **Maschinelle Auswertbarkeit** | XML (strukturierte Daten) und PDF stehen zum Download bereit; der Export an das Buchführungssystem erfolgt über diese Dateien (kein direkter DATEV-Export). |

## 3.4 Schutz der Dokumente: Prüfsumme, Verkettung und digitale Signatur

1. **Archivierung.** Beim Freigeben (und beim Stornieren) wird das fertige PDF/A-3-Dokument in der Datenbank abgelegt (`invoice_pdfs`).
2. **Prüfsumme.** Von den archivierten Bytes wird ein **SHA-256-Hash** gebildet und in der Rechnung gespeichert (`pdf_sha256`).
3. **Verkettung.** Zusätzlich wird je Rechnung ein **Kettenwert** gebildet: `SHA-256(vorheriger Kettenwert | Rechnungsnummer | Prüfsumme)`. Wird später ein Dokument ersetzt, entfernt oder nachträglich eingefügt, stimmt die Kette nicht mehr; das erkennt die Prüffunktion. Der aktuelle Kettenwert wird bei „Alle archivierten Dokumente prüfen“ angezeigt und sollte vom Betreiber **außerhalb des Portals** notiert werden (z. B. im Prüfprotokoll), damit auch ein gleichzeitiger Eingriff in Dokumente und Kette nachweisbar wäre.
4. **Digitale Signatur (optional, empfohlen).** Ist unter Einstellungen → Rechnungen ein Zertifikat hinterlegt (PKCS#12, eigenes erzeugt oder von einer Zertifizierungsstelle), wird jedes PDF beim Archivieren **digital signiert** (PKCS#7/CMS, SHA-256, unsichtbare Signatur, PDF/A-3 bleibt gültig). Jede nachträgliche Änderung am PDF macht die Signatur ungültig; das zeigen PDF-Programme wie Adobe Reader an. Das Passwort der Zertifikatsdatei wird verschlüsselt (AES-256-GCM) in der Datenbank gespeichert. Ein abgelaufenes Zertifikat verhindert das Freigeben, bis es erneuert ist.
5. **Prüffunktionen.**
   * *Dokument prüfen* (je Rechnung): Hash neu berechnen und mit dem gespeicherten Wert vergleichen, Signatur prüfen, Kettenwert prüfen.
   * *Alle archivierten Dokumente prüfen* (Chef): wie oben für sämtliche Dokumente; Ausgabe der Auffälligkeiten.
   * *PDF-Datei prüfen* (Upload): erkennt, ob eine Datei unverändert einem archivierten Dokument entspricht, und prüft ggf. die Signatur.
6. **Grenzen.** Ein **selbst erzeugtes** Zertifikat schützt vor unbemerkter Veränderung, ist aber keiner Zertifizierungsstelle bekannt (PDF-Programme zeigen „Identität unbekannt“). Für ein als vertrauenswürdig angezeigtes Siegel ist ein Zertifikat einer Zertifizierungsstelle erforderlich. Die Signatur ist keine qualifizierte elektronische Signatur im Sinne der eIDAS-Verordnung, wenn nicht ein entsprechendes Zertifikat eingesetzt wird. Die gesetzliche Unveränderbarkeit stützt sich auf das Gesamtverfahren (Sperren, Archiv, Verlauf, Prüfsumme/Kette, Datensicherung), nicht allein auf die Signatur.

## 3.5 Zugriffsschutz und Berechtigungen

* **Serverseitige Prüfung** jeder Aktion nach Rolle und Zusatzrecht; die Oberfläche blendet nur passende Funktionen ein. Der Server verlässt sich nie auf die Oberfläche.
* **Funktionstrennung** (Internes Kontrollsystem): Erstellen, Freigeben und Versenden sind getrennte Rechte; optional **Vier-Augen-Prinzip** (niemand gibt die eigene Rechnung frei). Mitarbeitende mit dem Recht „Erstellen“ können Rechnungen anlegen und abgeben, aber weder freigeben noch versenden.
* Leistungskatalog, Rechnungsvorlagen, Einstellungen, Signatur-Zertifikat und Gebührenaktualisierung sind **nur für den Chef** zugänglich.
* Passwörter: argon2id; Zugangsdaten zu Microsoft 365 und das Zertifikats-Passwort werden mit **AES-256-GCM** verschlüsselt gespeichert (Schlüssel aus der Betreiber-Variable `SECRETS_KEY`, in Produktion Pflicht).
* Transport: HTTPS über den Reverse Proxy; Sicherheits-Header (Helmet, Content-Security-Policy); Eingaben werden mit Zod validiert.
* API-Zugriff für Anwendungen (z. B. Anwesenheitsliste-Import) nur mit persönlichen API-Schlüsseln, die der Chef verwaltet.

## 3.6 Schnittstellen

| Schnittstelle | Zweck | Daten |
|---|---|---|
| Microsoft Graph (optional) | Kalender-Termine „Abwesend“, E-Mails (Benachrichtigungen, Rechnungsversand) | Name/Zeitraum der Abwesenheit, Rechnungs-PDF/XML als Anhang |
| gesetze-im-internet.de | Abruf der StBVV (XML) auf ausdrücklichen Klick des Chefs | keine personenbezogenen Daten |
| REST-API (`/api`, siehe `docs/API.md`, `docs/openapi.yaml`) | Browser, iOS-App, Importe | je nach Berechtigung |

# 4 Rechnungsbezogene Verarbeitung im Detail (Datenfluss)

1. **Anlegen:** Entwurf mit Kunde, Positionen, Texten. Server berechnet Summen. Status `draft`.
2. **Abgeben:** Prüfung auf Vollständigkeit; Status `review`; Benachrichtigung.
3. **Freigeben:** In **einer** Datenbank-Transaktion: Sperren der Rechnung und der Einstellungen (Zeilensperre), Nummer vergeben, Absender/Kunde einfrieren, Summen neu berechnen, CII-XML erzeugen, PDF erzeugen, ggf. signieren, Hash und Kettenwert bestimmen, Verlauf schreiben. Schlägt ein Schritt fehl (z. B. fehlende Angaben, abgelaufenes Zertifikat), wird **nichts** gespeichert und die Nummer nicht verbraucht.
4. **Versenden:** Anhang ist das archivierte (signierte) PDF; optional XRechnung. Empfänger, Betreff und Zeitpunkt im Verlauf.
5. **Stornieren:** Transaktion analog Schritt 3 für die Stornorechnung; die Originalrechnung wechselt auf `cancelled`.
6. **Übergabe an die Buchführung:** PDF und XML der freigegebenen Rechnungen (und Stornorechnungen) werden im Buchführungssystem der Kanzlei abgelegt/verbucht [ergänzen: Ablageort und Verfahren, z. B. DMS/DATEV-Belegablage].

# 5 Datenerhaltung, Datensicherung und Wiederherstellung

* **Speicherort:** Alle Daten, einschließlich der archivierten PDFs, liegen in der PostgreSQL-Datenbank (Docker-Volume). Das Dateisystem des App-Containers enthält keine Geschäftsdaten.
* **Datensicherung:** Automatische, regelmäßige Datenbank-Backups über den Betrieb (Coolify). [ergänzen: Intervall, Aufbewahrungsdauer der Sicherungen, Speicherort/Standort, Verschlüsselung, verantwortliche Person]
* **Wiederherstellung:** [ergänzen: dokumentiertes Verfahren; empfohlen: mindestens jährlicher **Wiederherstellungstest** mit Prüfprotokoll]. Nach einer Wiederherstellung ist **„Alle archivierten Dokumente prüfen“** durchzuführen und das Ergebnis zu protokollieren.
* **Schlüsselverwaltung:** `SECRETS_KEY` und das Zertifikat sind getrennt von den Datenbank-Backups zu sichern; ohne `SECRETS_KEY` sind gespeicherte Zugangsdaten nach einer Wiederherstellung nicht lesbar und müssen neu eingegeben werden.
* **Protokolle:** Anwendungs- und Datenbank-Logs werden von Docker rotiert (App höchstens 3 × 10 MB, Datenbank 2 × 10 MB). Sie dienen dem Betrieb, nicht der Nachweisführung; der steuerlich relevante Nachweis ist der Rechnungsverlauf in der Datenbank.
* **Lesbarkeit während der Aufbewahrungsfrist:** PDF/A-3 und XML sind offene, langzeitgeeignete Formate. Für den Fall der Systemablösung sind **alle Rechnungen vorab als PDF/XML zu exportieren** und in das Archivsystem der Kanzlei zu übernehmen [ergänzen: Verfahren]. Das Portal unterstützt dies durch Download je Rechnung.
* **Löschen:** Es gibt keine automatische Löschung. Entwürfe können gelöscht werden; freigegebene Rechnungen nicht. Personenbezogene Daten ausgeschiedener Mitarbeitender werden nach dem Löschkonzept der Kanzlei entfernt [ergänzen: Löschfristen]; Rechnungsverläufe behalten den Namen als Text.

# 6 Betriebsdokumentation

## 6.1 Inbetriebnahme und Konfiguration

* Bereitstellung als Docker-Stack (App + PostgreSQL) über Coolify gemäß `docker-compose.prod.yml`; Pflicht-Variablen: `POSTGRES_PASSWORD`, `SECRETS_KEY`, `ADMIN_PASSWORD`. Beim Start prüft die App diese Werte.
* Beim ersten Start wird ein Administrator angelegt; das Start-Passwort ist **sofort zu ändern**.
* Datenbankmigrationen laufen beim Start automatisch (versioniert, nachvollziehbar im Repository).

## 6.2 Änderungsmanagement (Programmänderungen)

1. Änderungen erfolgen im versionierten Quellcode (Git); jede Änderung hat eine Commit-Nachricht und ist einer Person/Sitzung zugeordnet.
2. Vor Übernahme laufen automatische Tests (Server, Oberfläche, End-to-End, Validierung von PDF/A und E-Rechnung). Nur bei bestandenen Tests wird ausgeliefert.
3. Die Auslieferung erfolgt per Deployment in Coolify; Schemaänderungen über Migrationen.
4. Wesentliche Änderungen am Rechnungsverfahren (Berechnung, Nummernvergabe, Archiv, Signatur, E-Rechnung) sind in dieser Dokumentation nachzuführen (Änderungshistorie oben) [ergänzen: verantwortliche Person].
5. Die **Gebührentabellen der StBVV** werden bei Änderung der Verordnung vom Chef aktualisiert (Einstellungen → Rechnungen → Gebührenverordnung); die Übernahme erfolgt erst nach Ansicht der Unterschiede. Bereits freigegebene Rechnungen bleiben unberührt.

## 6.3 Regelmäßige Kontrollen (Internes Kontrollsystem)

| Kontrolle | Turnus | Verantwortlich | Nachweis |
|---|---|---|---|
| „Alle archivierten Dokumente prüfen“, Ergebnis und Kettenwert notieren | monatlich bzw. vor jedem Jahresabschluss [ergänzen] | [ergänzen] | Prüfprotokoll |
| Abgleich der freigegebenen Rechnungsnummern mit der Belegablage (lückenlos?) | monatlich [ergänzen] | [ergänzen] | Prüfprotokoll |
| Überprüfung der vergebenen Rechte (Einstellungen → Rechte), Entzug bei Ausscheiden | halbjährlich und bei Personaländerung | Chef | Rechteübersicht |
| Gültigkeit des Signatur-Zertifikats | vor Ablauf (Hinweis in den Einstellungen) | Chef | Zertifikatsdaten |
| Test der Datenwiederherstellung | mindestens jährlich | [ergänzen] | Prüfprotokoll |
| Überprüfung dieser Verfahrensdokumentation | jährlich und bei wesentlichen Änderungen | Dokumentverantwortlicher | Änderungshistorie |

## 6.4 Störungen und Fehlerbehandlung

* Fehler beim Freigeben, Versenden oder Archivieren werden dem Benutzer mit klarer Meldung angezeigt; die Verarbeitung ist transaktional (alles oder nichts).
* Ist der E-Mail-Versand nicht eingerichtet, wird die Rechnung als PDF heruntergeladen und über „Als versendet markieren“ dokumentiert.
* Ist gesetze-im-internet.de nicht erreichbar, bleibt die bisherige Gebührentabelle gültig; eine Fehlermeldung wird angezeigt.

# 7 Datenschutz

Das Portal verarbeitet personenbezogene Daten von Mitarbeitenden (Stamm-, Arbeitszeit- und Abwesenheitsdaten, bei Krankheit nur Zeitraum und Status, keine Diagnosen) und von Kunden (Name, Anschrift, E-Mail). Rechtsgrundlagen, Zwecke, Empfänger und Fristen sind im Verzeichnis von Verarbeitungstätigkeiten der Kanzlei zu führen [ergänzen]. Impressum und Datenschutzerklärung sind im Portal ohne Anmeldung erreichbar. Mit Microsoft ist ein Auftragsverarbeitungsvertrag zu schließen, soweit Microsoft 365 genutzt wird [ergänzen: Nachweis]. Technische Maßnahmen: siehe Abschnitt 3.5.

# 8 Anhang

## 8.1 Beispiel-Prüfprotokoll Dokumentenintegrität

| Datum | Geprüft von | Anzahl Dokumente | Auffälligkeiten | Kettenwert (Ende) |
|---|---|---|---|---|
| | | | | |

## 8.2 Verzeichnis der mitgeltenden Unterlagen

* `docs/API.md`, `docs/openapi.yaml` – Schnittstellenbeschreibung
* `docs/USECASES.md` – Anwendungsfälle und Abläufe
* `README.md` – Funktionsumfang, Stack, Betriebshinweise
* `Dockerfile`, `docker-compose.prod.yml` – Bereitstellung
* `server/drizzle/` – Datenbankmigrationen (Änderungshistorie des Datenmodells)
* Automatische Testprotokolle der Entwicklung (CI)

# 9 Vom Betreiber zu ergänzende / zu bestätigende Punkte

1. Namen der Verantwortlichen (Dokument, Betrieb, Kontrollen) und Datum der Inbetriebnahme.
2. Bestätigung der Aufbewahrungsfristen (Rechnungen, Zeit- und Abwesenheitsdaten) und des Löschkonzepts.
3. Datensicherung: Intervall, Aufbewahrung, Standort, Verschlüsselung, Verantwortlicher; Wiederherstellungsverfahren und Testprotokoll.
4. Übergabeverfahren der Rechnungs-PDF/XML an Buchführung bzw. Belegablage (z. B. DATEV, DMS) und Archivierung außerhalb des Portals.
5. Entscheidung über das **Signatur-Zertifikat**: selbst erzeugt oder von einer Zertifizierungsstelle (empfohlen für Außenwirkung); Verwaltung des Passworts.
6. **Externe Ablage des Kettenwerts** (z. B. in der Prüfdokumentation) in festgelegtem Turnus.
7. Aktivierung des **Vier-Augen-Prinzips**, wenn gewünscht (Einstellungen → Rechnungen → Freigabe und Versand).
8. Festlegung des Verfahrens bei **Systemablösung** (Export aller Rechnungen vor Abschaltung).
9. Verzeichnis von Verarbeitungstätigkeiten und Auftragsverarbeitungsverträge (Datenschutz).
10. Prüfung dieser Dokumentation durch Steuerberater/Datenschutzbeauftragten und Freigabe durch die Geschäftsführung.

&nbsp;

Ort, Datum: ______________________  Unterschrift Geschäftsführung: ______________________
