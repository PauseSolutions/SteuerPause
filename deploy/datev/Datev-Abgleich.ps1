<#
  DATEV-Abgleich fuer das Steuer-Pause-Portal (laeuft auf dem DATEV-Server, Windows-Anmeldung wie bei DATEVconnect ueblich)

  1) Nur pruefen, was DATEVconnect liefert (aendert nichts):
       .\Datev-Abgleich.ps1
       .\Datev-Abgleich.ps1 -Basis "http://localhost:58454/datev/api"

  2) Ins Portal uebertragen (API-Schluessel: Portal > Einstellungen > API-Schluessel):
       .\Datev-Abgleich.ps1 -Portal "https://steuerpause.pausesolutions.de" -ApiKey "spk_..." -Uebertragen
       (zusaetzlich -Vollstaendig: Mandanten, die in DATEV fehlen, werden im Portal archiviert)

  Zeitplan (z. B. taeglich 6 Uhr): Aufgabenplanung > powershell.exe -ExecutionPolicy Bypass -File C:\...\Datev-Abgleich.ps1 -Portal ... -ApiKey ... -Uebertragen -Vollstaendig
#>
param(
  [string]$Basis = "http://localhost:58454/datev/api",
  [string]$ClientsPfad = "/master-data/v1/clients",
  [string]$MitarbeiterPfad = "/master-data/v1/employees",
  [string]$Portal,
  [string]$ApiKey,
  [switch]$Uebertragen,
  [switch]$Vollstaendig
)
$ErrorActionPreference = "Stop"
$h = @{ Accept = "application/json" }

function Get-Seiten($pfad) {
  $alle = New-Object System.Collections.ArrayList; $gesehen = @{}
  for ($skip = 0; $skip -lt 100000; $skip += 500) {
    $sep = "?"; if ($pfad.Contains("?")) { $sep = "&" }
    try { $r = Invoke-RestMethod ($Basis + $pfad + $sep + 'top=500&skip=' + $skip) -UseDefaultCredentials -Headers $h }
    catch {
      if ($skip -gt 0) { throw }
      # Manche Schnittstellen lehnen top/skip ab: einmal ohne Parameter lesen
      $r = Invoke-RestMethod ($Basis + $pfad) -UseDefaultCredentials -Headers $h
      $liste = @($r); if ($r.value) { $liste = @($r.value) } elseif ($r.items) { $liste = @($r.items) }
      foreach ($o in $liste) { [void]$alle.Add($o) }
      return ,$alle
    }
    $liste = @($r); if ($r.value) { $liste = @($r.value) } elseif ($r.items) { $liste = @($r.items) }
    $neu = 0
    foreach ($o in $liste) {
      $k = [string]$o.id; if (-not $k) { $k = [string]$o.number }
      if (-not $gesehen.ContainsKey($k)) { $gesehen[$k] = 1; [void]$alle.Add($o); $neu++ }
    }
    if ($liste.Count -lt 500 -or $neu -eq 0) { break }
  }
  return ,$alle
}

Write-Host "== 1. Schnittstellen pruefen ($Basis) ==" -ForegroundColor Cyan
foreach ($p in @("/master-data/v1/clients", "/accounting/v1/clients", "/master-data/v1/employees", "/hr/v1/employees")) {
  try { $null = Invoke-RestMethod ($Basis + $p) -UseDefaultCredentials -Headers $h; Write-Host ("  OK       " + $p) -ForegroundColor Green }
  catch { $c = ""; if ($_.Exception.Response) { $c = [int]$_.Exception.Response.StatusCode }; Write-Host ("  FEHLT    " + $p + "   (" + $c + " " + $_.Exception.Message + ")") -ForegroundColor Yellow }
}

Write-Host "`n== 2. Mandanten lesen ($ClientsPfad) ==" -ForegroundColor Cyan
try { $clients = Get-Seiten $ClientsPfad }
catch {
  Write-Host ("  " + $ClientsPfad + " liefert Fehler: " + $_.Exception.Message) -ForegroundColor Yellow
  if ($ClientsPfad -ne "/accounting/v1/clients") {
    Write-Host "  -> Ausweichen auf /accounting/v1/clients (liefert meist nur Nummer und Name, keinen Zustaendigen)" -ForegroundColor Yellow
    $ClientsPfad = "/accounting/v1/clients"; $clients = Get-Seiten $ClientsPfad
  } else { throw }
}
Write-Host ("  Anzahl Mandanten: " + $clients.Count)
if ($clients.Count -eq 0) { throw "Keine Mandanten geliefert - bitte -ClientsPfad pruefen (z. B. /accounting/v1/clients)." }
Write-Host "  Felder des ersten Mandanten:"
$clients[0].PSObject.Properties | ForEach-Object { $v = $_.Value; if ($v -is [System.Management.Automation.PSCustomObject]) { $v = "{" + (($v.PSObject.Properties | ForEach-Object { $_.Name + "=" + $_.Value }) -join "; ") + "}" }; Write-Host ("    " + $_.Name + " = " + $v) }

$kandidaten = @("responsible_employee", "responsible", "responsible_person", "employee", "processor", "sachbearbeiter", "responsibilities", "responsible_employees")
$gefunden = $kandidaten | Where-Object { $clients[0].PSObject.Properties.Name -contains $_ }
if ($gefunden) { Write-Host ("  Moegliche Felder fuer den Zustaendigen: " + ($gefunden -join ", ")) -ForegroundColor Green }
else { Write-Host "  Kein Feld fuer den Zustaendigen erkannt. Bitte die Feldliste oben pruefen (oder die Mitarbeiterzuordnung steht in einer anderen Schnittstelle)." -ForegroundColor Yellow }

Write-Host "`n== 3. Mitarbeiter lesen ($MitarbeiterPfad) ==" -ForegroundColor Cyan
$mitarbeiter = @()
try {
  $mitarbeiter = Get-Seiten $MitarbeiterPfad
  Write-Host ("  Anzahl Mitarbeiter: " + $mitarbeiter.Count)
  $mitarbeiter | Select-Object -First 5 | ForEach-Object { Write-Host ("    " + (($_.PSObject.Properties | Select-Object -First 6 | ForEach-Object { $_.Name + "=" + $_.Value }) -join "  ")) }
} catch { Write-Host ("  Mitarbeiterliste nicht lesbar: " + $_.Exception.Message) -ForegroundColor Yellow; Write-Host "  (Das Portal uebernimmt die Zustaendigen trotzdem aus den Mandanten.)" }

if (-not $Uebertragen) { Write-Host "`nNur Pruefung - nichts uebertragen. Zum Uebertragen: -Portal ... -ApiKey ... -Uebertragen" -ForegroundColor Cyan; return }
if (-not $Portal -or -not $ApiKey) { throw "Zum Uebertragen werden -Portal und -ApiKey gebraucht." }

Write-Host "`n== 4. An das Portal senden ==" -ForegroundColor Cyan
$body = @{ clients = @($clients); employees = @($mitarbeiter); complete = [bool]$Vollstaendig } | ConvertTo-Json -Depth 12 -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
$ant = Invoke-RestMethod ($Portal.TrimEnd("/") + "/api/integrations/datev/push") -Method Post -Headers @{ Authorization = "Bearer $ApiKey" } -ContentType "application/json; charset=utf-8" -Body $bytes
Write-Host ("  Empfangen: " + ($ant.received | ConvertTo-Json -Compress))
Write-Host ("  Ergebnis:  " + ($ant.summary | ConvertTo-Json -Compress)) -ForegroundColor Green
