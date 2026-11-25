# Clockodo → HR Portal (n8n)

Der Workflow `clockodo-sync.json` spiegelt die Zeiten des Clockodo-Kunden **10031** der letzten **14 Tage** ins HR Portal.

## Einrichten
1. In n8n: *Workflows → Import from File* → `clockodo-sync.json`.
2. Den Knoten **Konfiguration** öffnen und ausfüllen:
   - `clockodoEmail`: E-Mail des Clockodo-Benutzers, dem der API-Schlüssel gehört (Clockodo verlangt Benutzer **und** Schlüssel)
   - `clockodoApiKey`: der API-Schlüssel (Clockodo → Persönliche Daten → API-Schlüssel)
   - `portalEmail` / `portalPassword`: Login im Portal. Am besten ein eigener Benutzer mit der Rolle Chef („Sync“).
   - Vorbelegt: Kunde (Nummer `10031`, wird in Clockodo zur internen ID aufgelöst), `tageZurueck` = 14, `portalUrl` = https://beta.steuer-pause.de
3. **Manuell starten** zum Testen, danach den Workflow aktivieren (läuft alle 30 Minuten).

## Was passiert
- Zeiten werden **je Mitarbeiter** über die Clockodo-API **v3** geholt und über die **E-Mail-Adresse** dem Portal-Benutzer zugeordnet. Unbekannte Adressen stehen im Ergebnis unter `unknownUsers`.
- Neu in Clockodo → wird angelegt. Geändert → wird aktualisiert. **Gelöscht in Clockodo → wird im Portal gelöscht** (nur im 14-Tage-Fenster und nur Einträge, die aus Clockodo stammen). Manuell im Portal erfasste Zeiten bleiben unberührt.
- Wiederholte Läufe erzeugen keine Doppelten (Schlüssel: `clockodo:<Clockodo-ID>`).
- Laufende Uhren (ohne Ende) werden erst nach dem Stoppen übernommen.
- Gesperrte Tage (Einstellungen → Sperren) werden nicht verändert und stehen unter `skipped` mit `locked`.
- Sicherung: Liefert Clockodo gar nichts, das Portal hat im Fenster aber Einträge, bricht der Lauf mit `empty_sync` ab, statt alles zu löschen.
- Änderungen, die im Portal an Clockodo-Einträgen gemacht werden, werden beim nächsten Lauf überschrieben. Die Pausenregel (Arbeitszeitgesetz) wird beim Import nicht erzwungen; Verstöße zeigt die Kontrolle im Portal.

## Technik
Portal: `POST /api/auth/token`, `POST /api/time/sync` (Chef), `POST /api/auth/logout`. Beschreibung in `docs/API.md`.
