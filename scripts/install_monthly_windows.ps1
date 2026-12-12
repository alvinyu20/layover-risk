# Install a monthly Windows scheduled task that runs download_bts.ps1 -Latest on the 20th at 10:07.
# If the PC is off or asleep at that time, Windows runs it at the next opportunity.
# Remove with:  schtasks /Delete /TN "Layover Risk BTS update" /F
$name = "Layover Risk BTS update"
$script = Join-Path $PSScriptRoot "download_bts.ps1"
$cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`" -Latest"
schtasks /Create /SC MONTHLY /D 20 /ST 10:07 /TN $name /TR $cmd /F | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "Couldn't create the task."; exit 1 }
$t = Get-ScheduledTask -TaskName $name
$t.Settings.StartWhenAvailable = $true
$t.Settings.RunOnlyIfNetworkAvailable = $true
Set-ScheduledTask -InputObject $t | Out-Null
Write-Host "Installed. Runs monthly on the 20th. Test it now with: Start-ScheduledTask -TaskName '$name'"
