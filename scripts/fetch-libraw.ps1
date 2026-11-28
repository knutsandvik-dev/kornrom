# Henter LibRaw-kildekoden til src-tauri\vendor\LibRaw (bygges av build.rs).
$ErrorActionPreference = "Stop"
$Version = if ($env:LIBRAW_VERSION) { $env:LIBRAW_VERSION } else { "0.21.4" }
$Dest = Join-Path $PSScriptRoot "..\src-tauri\vendor\LibRaw"

if (Test-Path (Join-Path $Dest "libraw\libraw.h")) {
  Write-Host "LibRaw finnes allerede i $Dest"
  exit 0
}

New-Item -ItemType Directory -Force -Path (Split-Path $Dest) | Out-Null
Write-Host "Henter LibRaw $Version ..."
git clone --depth 1 --branch $Version https://github.com/LibRaw/LibRaw.git $Dest
Remove-Item -Recurse -Force (Join-Path $Dest ".git")
Write-Host "Ferdig: $Dest"
