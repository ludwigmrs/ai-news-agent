# Crée (ou recrée) la tâche planifiée Windows « Veille IA » :
# lance declencheur.ps1 toutes les 2 h, sans fenêtre, tant que le PC est allumé.
# Si le PC était éteint ou en veille, un passage est rattrapé au réveil.
# Désinstaller : Unregister-ScheduledTask -TaskName 'Veille IA' -Confirm:$false

$script = Join-Path $PSScriptRoot 'declencheur.ps1'
# conhost --headless : aucune fenêtre du tout. « -WindowStyle Hidden » seul ouvrait la console
# un instant et prenait la main sur l'application en cours.
$taskArgs = "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`""
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $taskArgs
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 120)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Veille IA' -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Lance la veille IA sur GitHub (workflow_dispatch). Voir agents/veille/declencheur.ps1.' -Force | Out-Null
Write-Output 'Tâche « Veille IA » installée : toutes les 2 h.'
