# Déclencheur local de la veille (tâche planifiée Windows, toutes les 2 h).
# GitHub saute souvent les crons des petits dépôts : ce script lance « Veille rapide »
# via workflow_dispatch, sauf si un passage a déjà démarré il y a moins de 90 min
# (cron GitHub ou lancement manuel), pour ne pas doubler les appels.
# Installation : agents/veille/installer-declencheur.ps1. Journal : %LOCALAPPDATA%eille-ia-agentdeclencheur.log

$ErrorActionPreference = 'Stop'
# Dépôt GitHub qui porte le workflow, ex. « mon-compte/veille-ia-agent » (variable d'environnement VEILLE_REPO).
$repo = $env:VEILLE_REPO
if (-not $repo) { throw 'VEILLE_REPO absent' }
$logDir = Join-Path $env:LOCALAPPDATA 'veille-ia-agent'
$log = Join-Path $logDir 'declencheur.log'
New-Item -ItemType Directory -Force $logDir | Out-Null

function Write-Log($msg) {
    "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg" | Out-File -Append -Encoding utf8 $log
}

try {
    $gh = 'C:\Program Files\GitHub CLI\gh.exe'
    $json = & $gh run list --repo $repo --workflow veille.yml --limit 10 --json createdAt,status,conclusion
    if ($LASTEXITCODE -ne 0) { throw "gh run list a échoué (code $LASTEXITCODE)" }
    # Un lancement automatique sauté s'annule lui-même (veille.yml, job « garde ») : ce n'est pas un passage.
    $last = $json | ConvertFrom-Json | Where-Object { $_.conclusion -ne 'cancelled' } | Select-Object -First 1
    if ($last) {
        $age = ((Get-Date).ToUniversalTime() - ([datetime]$last.createdAt).ToUniversalTime()).TotalMinutes
        if ($age -lt 90) {
            Write-Log ("Rien à faire : dernier passage il y a {0:N0} min ({1})" -f $age, $last.status)
            exit 0
        }
    }
    & $gh workflow run veille.yml --repo $repo
    if ($LASTEXITCODE -ne 0) { throw "gh workflow run a échoué (code $LASTEXITCODE)" }
    Write-Log 'Veille lancée'
} catch {
    Write-Log "ERREUR : $_"
    exit 1
}
