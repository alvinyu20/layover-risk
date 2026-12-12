# Windows version of download_bts.sh. Needs the GitHub CLI, logged in once with `gh auth login`.
#   powershell -ExecutionPolicy Bypass -File scripts\download_bts.ps1                 # 2023-07 to newest
#   powershell -ExecutionPolicy Bypass -File scripts\download_bts.ps1 -Latest         # only new months
#   powershell -ExecutionPolicy Bypass -File scripts\download_bts.ps1 -Start 2022-01 -End 2026-09
param([string]$Start = "2023-07", [string]$End = "", [switch]$Latest)
$Repo = "alvinyu20/layover-risk"
$Base = "https://transtats.bts.gov/PREZIP"
$Prefixes = @("On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018",
              "On_Time_Reporting_Carrier_On_Time_Performance_1987_present")
$Dir = Join-Path $env:TEMP "bts_zips"; New-Item -ItemType Directory -Force -Path $Dir | Out-Null

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Write-Host "Install the GitHub CLI first: winget install GitHub.cli"; exit 1 }
gh auth status *> $null; if ($LASTEXITCODE -ne 0) { Write-Host "Run 'gh auth login' first."; exit 1 }
gh release view bts-zips -R $Repo *> $null
if ($LASTEXITCODE -ne 0) { gh release create bts-zips -R $Repo --title "BTS source files" --notes "Raw BTS monthly on-time zips, uploaded from a local machine." | Out-Null }
$Uploaded = @(gh release view bts-zips -R $Repo --json assets --jq ".assets[].name")

function Have($y, $m) { foreach ($p in $Prefixes) { if ($Uploaded -contains "${p}_${y}_${m}.zip") { return $true } }; return $false }

if ($Latest) {
  $months = $Uploaded | ForEach-Object { if ($_ -match "_(\d{4})_(\d{1,2})\.zip$") { [datetime]::new([int]$Matches[1], [int]$Matches[2], 1) } } | Sort-Object
  if ($months) { $Start = ($months[-1].AddMonths(1)).ToString("yyyy-MM") }
}
if (-not $End) { $End = (Get-Date).AddMonths(-2).ToString("yyyy-MM") }
$d = [datetime]::ParseExact("$Start-01", "yyyy-MM-dd", $null); $e = [datetime]::ParseExact("$End-01", "yyyy-MM-dd", $null)
$new = 0
while ($d -le $e) {
  $y = $d.Year; $m = $d.Month
  if (Have $y $m) { Write-Host "$y-${m}: already uploaded"; $d = $d.AddMonths(1); continue }
  $got = $null
  foreach ($p in $Prefixes) {
    $f = "${p}_${y}_${m}.zip"; $path = Join-Path $Dir $f
    try {
      if (-not (Test-Path $path)) { Invoke-WebRequest -Uri "$Base/$f" -OutFile $path -TimeoutSec 1800 }
      $got = $path; break
    } catch { Remove-Item -ErrorAction SilentlyContinue $path }
  }
  if (-not $got) { Write-Host "$y-${m}: not available from BTS yet"; if ($Latest) { break } }
  else {
    Write-Host "$y-${m}: downloaded, uploading"
    gh release upload bts-zips -R $Repo $got --clobber
    if ($LASTEXITCODE -eq 0) { Remove-Item $got; $new++ }
  }
  $d = $d.AddMonths(1)
}
if ($new -gt 0) {
  Write-Host "Uploaded $new new month(s). Starting the Update model workflow."
  gh workflow run update-model.yml -R $Repo
  Write-Host "Follow it at https://github.com/$Repo/actions"
} else { Write-Host "Nothing new to upload." }
