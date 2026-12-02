# Registers the Windows scheduled task that runs the report automation every 15 minutes for the current user.
$ErrorActionPreference = 'Stop'
$node = (Get-Command node).Source
$script = Join-Path $PSScriptRoot 'run.mjs'
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$script`"" -WorkingDirectory (Split-Path $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Synergy Report Automation' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host 'Task "Synergy Report Automation" registered.'
