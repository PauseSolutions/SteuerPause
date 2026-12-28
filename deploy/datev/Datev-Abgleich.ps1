<#
  DATEV-Abgleich fuer das Steuer-Pause-Portal (laeuft auf dem DATEV-Server mit Windows-Anmeldung)

  Nur pruefen (aendert nichts):   .\Datev-Abgleich.ps1
  Ins Portal uebertragen:         .\Datev-Abgleich.ps1 -Portal "https://steuerpause.pausesolutions.de" -ApiKey "spk_..." -Uebertragen -Vollstaendig
  Start ohne Skript-Sperre:       powershell -ExecutionPolicy Bypass -File .\Datev-Abgleich.ps1
#>
param(
  [string]$Basis = "http://localhost:58454/datev/api/master-data/v1",
  [string]$Portal,
  [string]$ApiKey,
  [switch]$Uebertragen,
  [switch]$Vollstaendig,
  [switch]$OhneZustaendige
)
$ErrorActionPreference = "Stop"
$Basis = $Basis.TrimEnd("/")

# --- Hilfsfunktionen ---------------------------------------------------------
function Get-Text($pfad) {
  (Invoke-WebRequest ($Basis + $pfad) -UseDefaultCredentials -UseBasicParsing -Headers @{ Accept = "application/json" }).Content
}
# JSON-Text -> Liste von Objekten (auch bei 0 oder 1 Eintrag, auch bei {value:[...]})
function ConvertTo-Liste($text) {
  if (-not $text -or -not $text.Trim()) { return ,@() }
  # Windows PowerShell 5.1 liefert ein JSON-Array als EIN Objekt: deshalb zuerst zuweisen und dann selbst auspacken (nicht per Pipe)
  $parsed = ConvertFrom-Json $text
  $o = New-Object System.Collections.ArrayList
  foreach ($x in @($parsed)) { if ($x -ne $null) { [void]$o.Add($x) } }
  if ($o.Count -eq 1) {
    foreach ($n in @("value", "items", "data", "results")) {
      if ($o[0].PSObject.Properties.Name -contains $n) {
        $inner = New-Object System.Collections.ArrayList
        foreach ($x in @($o[0].$n)) { if ($x -ne $null) { [void]$inner.Add($x) } }
        return ,$inner.ToArray()
      }
    }
  }
  return ,$o.ToArray()
}
# Alle Seiten lesen (top/skip); lehnt der Server das ab, einmal ohne Parameter
function Get-Seiten($pfad) {
  $alle = New-Object System.Collections.ArrayList; $gesehen = @{}
  for ($skip = 0; $skip -lt 100000; $skip += 500) {
    $sep = "?"; if ($pfad.Contains("?")) { $sep = "&" }
    try { $liste = ConvertTo-Liste (Get-Text ($pfad + $sep + "top=500&skip=" + $skip)) }
    catch {
      if ($skip -gt 0) { throw }
      foreach ($o in (ConvertTo-Liste (Get-Text $pfad))) { [void]$alle.Add($o) }
      return ,$alle
    }
    $neu = 0
    foreach ($o in $liste) {
      $k = [string]$o.id; if (-not $k) { $k = [string]$o.number }; if (-not $k) { $k = [string]$alle.Count }
      if (-not $gesehen.ContainsKey($k)) { $gesehen[$k] = 1; [void]$alle.Add($o); $neu++ }
    }
    if ($liste.Count -lt 500 -or $neu -eq 0) { break }
  }
  return ,$alle
}
function Show-Objekt($o, $einzug) {
  $o.PSObject.Properties | ForEach-Object {
    $v = $_.Value
    if ($v -is [System.Management.Automation.PSCustomObject] -or $v -is [System.Array]) { $v = ($v | ConvertTo-Json -Compress -Depth 5) }
    Write-Host ($einzug + $_.Name + " = " + $v)
  }
}

# --- 1. Mandanten -------------------------------------------------------------
Write-Host "== 1. Mandanten lesen ($Basis/clients) ==" -ForegroundColor Cyan
$clients = Get-Seiten "/clients"
Write-Host ("  Anzahl Mandanten: " + $clients.Count)
if ($clients.Count -eq 0) { throw "Keine Mandanten geliefert." }
Write-Host "  Erster Mandant:"; Show-Objekt $clients[0] "    "

# --- 2. Mitarbeiter -----------------------------------------------------------
Write-Host "`n== 2. Mitarbeiter lesen ($Basis/employees) ==" -ForegroundColor Cyan
$mitarbeiter = @()
try {
  $mitarbeiter = Get-Seiten "/employees"
  Write-Host ("  Anzahl Mitarbeiter: " + $mitarbeiter.Count)
  if ($mitarbeiter.Count -gt 0) { Write-Host "  Erster Mitarbeiter:"; Show-Objekt $mitarbeiter[0] "    " }
} catch { Write-Host ("  Mitarbeiterliste nicht lesbar: " + $_.Exception.Message) -ForegroundColor Yellow }

# --- 3. Zustaendigkeit suchen -------------------------------------------------
$modus = $null; $unterpfad = $null
if (-not $OhneZustaendige) {
  Write-Host "`n== 3. Zustaendigkeit suchen ==" -ForegroundColor Cyan
  $id = $clients[0].id
  $muster = "respons|employee|processor|sachbearbeiter|clerk|handler|assigned"
  $feldInListe = @($clients[0].PSObject.Properties.Name | Where-Object { $_ -match $muster })
  if ($feldInListe.Count -gt 0) { $modus = "liste"; Write-Host ("  In der Mandantenliste: " + ($feldInListe -join ", ")) -ForegroundColor Green }
  if (-not $modus) {
    try {
      $d = (Get-Text ("/clients/" + $id)) | ConvertFrom-Json
      $feldDetail = @($d.PSObject.Properties.Name | Where-Object { $_ -match $muster })
      Write-Host ("  Felder im Mandanten-Detail: " + (($d.PSObject.Properties.Name) -join ", "))
      if ($feldDetail.Count -gt 0) { $modus = "detail"; Write-Host ("  -> Zustaendigkeit im Detail: " + ($feldDetail -join ", ")) -ForegroundColor Green }
    } catch { Write-Host ("  Detail nicht lesbar: " + $_.Exception.Message) -ForegroundColor Yellow }
  }
  if (-not $modus) {
    foreach ($sub in @("/responsibilities", "/employees", "/responsible-employees")) {
      try {
        $t = Get-Text ("/clients/" + $id + $sub)
        $l = ConvertTo-Liste $t
        $z = $t; if ($z.Length -gt 400) { $z = $z.Substring(0, 400) + " ..." }
        Write-Host ("  /clients/<id>" + $sub + " -> " + $l.Count + " Eintraege: " + $z)
        if ($l.Count -gt 0) { $modus = "unter"; $unterpfad = $sub; Write-Host ("  -> Zustaendigkeit unter " + $sub) -ForegroundColor Green; break }
      } catch { Write-Host ("  /clients/<id>" + $sub + " nicht vorhanden") -ForegroundColor DarkYellow }
    }
  }
  if (-not $modus) { Write-Host "  Keine Zustaendigkeit gefunden - Betreuer im Portal von Hand zuordnen (Einstellungen > Mandanten)." -ForegroundColor Yellow }
  elseif ($modus -ne "liste") {
    Write-Host ("  Lese " + $clients.Count + " Mandanten einzeln - das dauert einen Moment ...")
    $i = 0
    foreach ($c in $clients) {
      $i++; if ($i % 50 -eq 0) { Write-Progress -Activity "Zustaendigkeiten lesen" -Status "$i / $($clients.Count)" -PercentComplete (100 * $i / $clients.Count) }
      try {
        if ($modus -eq "detail") {
          $d = (Get-Text ("/clients/" + $c.id)) | ConvertFrom-Json
          foreach ($p in $d.PSObject.Properties) { if ($p.Name -match $muster) { Add-Member -InputObject $c -NotePropertyName $p.Name -NotePropertyValue $p.Value -Force } }
        } else {
          $l = ConvertTo-Liste (Get-Text ("/clients/" + $c.id + $unterpfad))
          Add-Member -InputObject $c -NotePropertyName "responsibilities" -NotePropertyValue @($l) -Force
        }
      } catch { }
    }
    Write-Progress -Activity "Zustaendigkeiten lesen" -Completed
    $mit = @($clients | Where-Object { $_.PSObject.Properties.Name | Where-Object { $_ -match $muster } }).Count
    Write-Host ("  Mandanten mit Zustaendigkeits-Angabe: " + $mit + " von " + $clients.Count)
  }
}

if (-not $Uebertragen) { Write-Host "`nNur Pruefung - nichts uebertragen. Zum Uebertragen: -Portal ... -ApiKey ... -Uebertragen" -ForegroundColor Cyan; return }
if (-not $Portal -or -not $ApiKey) { throw "Zum Uebertragen werden -Portal und -ApiKey gebraucht." }

# --- 4. An das Portal senden --------------------------------------------------
Write-Host "`n== 4. An das Portal senden ==" -ForegroundColor Cyan
$body = @{ clients = @($clients); employees = @($mitarbeiter); complete = [bool]$Vollstaendig } | ConvertTo-Json -Depth 12 -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
$ant = Invoke-RestMethod ($Portal.TrimEnd("/") + "/api/integrations/datev/push") -Method Post -Headers @{ Authorization = "Bearer $ApiKey" } -ContentType "application/json; charset=utf-8" -Body $bytes
Write-Host ("  Empfangen: " + ($ant.received | ConvertTo-Json -Compress))
Write-Host ("  Ergebnis:  " + ($ant.summary | ConvertTo-Json -Compress)) -ForegroundColor Green
