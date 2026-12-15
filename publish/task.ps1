# Run `npm run publish` every 15 minutes on this Windows computer, while its user is signed in.
#   powershell -ExecutionPolicy Bypass -File publish\task.ps1            make or renew the task
#   powershell -ExecutionPolicy Bypass -File publish\task.ps1 -Remove    take it away
# The log is cache\publish.log. The computer must be awake; a run it slept through is made up for.
param([switch]$Remove)
$name = 'Germany grid model'
if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  return
}
$root = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node).Source
# conhost --headless: no window flashes up every quarter of an hour.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" src\publish.mjs" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(4) -RepetitionInterval (New-TimeSpan -Minutes 15)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 14) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $who -Description 'Runs the German grid model and uploads its two files for the Powerstate page.' -Force | Select-Object TaskName, State
