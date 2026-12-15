# E-Rechnung prüfen (Mustang-Validator)

Der Server-Test `E-Rechnung: ZUGFeRD-PDF (PDF/A-3) und XRechnung bestehen den Mustang-Validator` läuft, wenn `MUSTANG_JAR` gesetzt ist (in CI automatisch):

```bash
curl -fsSL -o /tmp/mustang.jar https://repo1.maven.org/maven2/org/mustangproject/Mustang-CLI/2.27.0/Mustang-CLI-2.27.0.jar
MUSTANG_JAR=/tmp/mustang.jar npm test --workspace server
```

Eine eigene Datei prüfen: `java -jar /tmp/mustang.jar --action validate --source rechnung.pdf` (PDF oder XML). Der Validator prüft EN 16931, XRechnung-Regeln (KoSIT-Schematron) und PDF/A-3 (veraPDF).
