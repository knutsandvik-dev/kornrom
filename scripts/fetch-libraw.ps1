# Henter LibRaw-kildekoden til src-tauri\vendor\LibRaw (bygges av build.rs).
$ErrorActionPreference = "Stop"
$Version = if ($env:LIBRAW_VERSION) { $env:LIBRAW_VERSION } else { "0.21.4" }
$ExpectedCommit = if ($env:LIBRAW_COMMIT) { $env:LIBRAW_COMMIT } else { "9646d776c7c61976080a8f2be67928df0750493e" }
$Dest = Join-Path $PSScriptRoot "..\src-tauri\vendor\LibRaw"

if (Test-Path (Join-Path $Dest "libraw\libraw.h")) {
  Write-Host "LibRaw finnes allerede i $Dest"
  exit 0
}

New-Item -ItemType Directory -Force -Path (Split-Path $Dest) | Out-Null
Write-Host "Henter LibRaw $Version ..."
git clone --depth 1 --branch $Version https://github.com/LibRaw/LibRaw.git $Dest
if ($LASTEXITCODE -ne 0) {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Dest
  exit 1
}
if ($Version -eq "0.21.4") {
  $ActualCommit = (git -C $Dest rev-parse HEAD).Trim()
  if ($LASTEXITCODE -ne 0 -or $ActualCommit -ne $ExpectedCommit) {
    Write-Error "FEIL: Uventet LibRaw-commit '$ActualCommit' (forventet '$ExpectedCommit')"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Dest
    exit 1
  }
}
Remove-Item -Recurse -Force (Join-Path $Dest ".git")
Write-Host "Ferdig: $Dest"
