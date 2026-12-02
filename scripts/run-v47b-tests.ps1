$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
python -m unittest discover -s tests -p test_kornrom_v47b.py -v
if ($LASTEXITCODE -ne 0) { throw 'v4.7B Python-tester feilet' }
Set-Location src-tauri
cargo test negative_export_identity --lib
if ($LASTEXITCODE -ne 0) { throw 'Identitetstest feilet' }
cargo test negative_export_history --lib
if ($LASTEXITCODE -ne 0) { throw 'Historikktest feilet' }
Write-Host 'v4.7B: alle valgte tester bestatt'
