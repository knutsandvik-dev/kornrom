$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
python -m unittest discover -s tests -p test_v47b2_integration.py -v
if ($LASTEXITCODE -ne 0) { throw 'v4.7B-2 Python-integrasjonstester feilet' }
Set-Location src-tauri
cargo test negative_export_identity --lib
if ($LASTEXITCODE -ne 0) { throw 'Rust identitetstester feilet' }
cargo test negative_export_history --lib
if ($LASTEXITCODE -ne 0) { throw 'Rust historikktester feilet' }
Write-Host 'v4.7B-2: tester fullfort'
