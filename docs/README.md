# Dokumentation (Wissensgrundlage für die iOS-App)

| Datei | Inhalt |
|---|---|
| [`IOS.md`](IOS.md) | **Einstieg für die iOS-App:** Wegweiser, Login für beliebige Server-URLs, Backend-Stand, empfohlene Reihenfolge |
| [`USECASES.md`](USECASES.md) | **Alle Funktionen als Anwendungsfälle** mit Ablauf, API-Aufrufen und Screenshots |
| [`API.md`](API.md) | Vollständige API-Beschreibung: Authentifizierung (Bearer-Token), Rollen, Fehlercodes, **alle Endpunkte** mit Parametern, Regeln und echten Beispielen |
| [`openapi.yaml`](openapi.yaml) | Dieselbe API maschinenlesbar (OpenAPI 3.0.3) – für Codegenerierung (z. B. Swift OpenAPI Generator) |
| [`APP.md`](APP.md) | Beschreibung der Anwendung Seite für Seite mit Screenshots, Fachregeln, Design-System und Empfehlungen für die iOS-Umsetzung |
| [`screenshots/ios/`](screenshots/ios) | Jeder Bildschirm in **iPhone-Größe** (390 × 844 pt, 2×) – Vorlage für die App |
| [`screenshots/`](screenshots) | Dieselben Seiten am Desktop (1440 px), Dunkelmodus |
| [`tools/screenshots.mjs`](tools/screenshots.mjs) | Erzeugt alle Screenshots aus einer Demo-Instanz |
| [`tools/import-zeiten.mjs`](tools/import-zeiten.mjs) | Importiert Zeiten/Urlaub einer Person aus einer JSON-Datei über einen **API-Schlüssel** (Probelauf mit `--apply` zum Schreiben) |

Die Beispiele stammen aus einem Lauf gegen eine echte Test-Instanz mit Demo-Daten. Zugangsdaten und Tokens sind nicht enthalten.
