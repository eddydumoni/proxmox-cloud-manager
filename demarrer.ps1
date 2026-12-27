# Lance le portail sur ce PC Windows, sans Docker ni droits administrateur. Prérequis : Python 3.11 ou plus.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$py = if (Get-Command py -ErrorAction SilentlyContinue) { 'py' } elseif (Get-Command python -ErrorAction SilentlyContinue) { 'python' } else { throw 'Python est absent. Installe-le avec : winget install Python.Python.3.13' }
& $py -c 'import sys; sys.exit(sys.version_info < (3, 11))'
if ($LASTEXITCODE) { throw 'Python 3.11 ou plus est necessaire : winget install Python.Python.3.13' }
if (-not (Test-Path static\index.html)) { throw 'Interface absente. Telecharge le fichier zip de la page Releases, pas le code source.' }
if (-not (Test-Path .venv)) { & $py -m venv .venv; if ($LASTEXITCODE) { throw 'Creation de .venv impossible.' } }
& .venv\Scripts\python -m pip install -q --disable-pip-version-check -r backend\requirements.txt
if ($LASTEXITCODE) { throw 'Installation des dependances impossible.' }
$env:PCM_DATA = "$PSScriptRoot\data"
$env:PCM_STATIC = "$PSScriptRoot\static"
Write-Host 'Portail : http://127.0.0.1:8080  (Ctrl+C pour arreter)' -ForegroundColor Green
Start-Job { Start-Sleep 4; Start-Process 'http://127.0.0.1:8080' } | Out-Null
& .venv\Scripts\python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8080
