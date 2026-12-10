# Windows version of download_bts.sh. Needs the GitHub CLI (`gh auth login` once).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\download_bts.ps1 [-Start 2023-07] [-End 2026-09]
param([string]$Start = "2023-07", [string]$End = "2026-09")
$ErrorActionPreference = "Stop"
$Repo = "alvinyu20/layover-risk"
$Dir = Join-Path $env:TEMP "bts_zips"; New-Item -ItemType Directory -Force -Path $Dir | Out-Null
gh release view bts-zips -R $Repo *> $null
if ($LASTEXITCODE -ne 0) { gh release create bts-zips -R $Repo --title "BTS source files" --notes "Raw BTS monthly on-time zips, uploaded from a local machine." }
$d = [datetime]::ParseExact("$Start-01", "yyyy-MM-dd", $null); $e = [datetime]::ParseExact("$End-01", "yyyy-MM-dd", $null)
while ($d -le $e) {
  $f = "On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_$($d.Year)_$($d.Month).zip"
  $p = Join-Path $Dir $f
  if (-not (Test-Path $p)) { Write-Host "Downloading $($d.ToString('yyyy-MM')) ..."; Invoke-WebRequest -Uri "https://transtats.bts.gov/PREZIP/$f" -OutFile $p }
  Write-Host "Uploading $f"; gh release upload bts-zips -R $Repo $p --clobber
  $d = $d.AddMonths(1)
}
Write-Host "Done. Now run the 'Fetch training data' workflow with source = bts-zips."
