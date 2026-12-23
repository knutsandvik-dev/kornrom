# Setter opp byggemiljo for Skimre pa Windows (PowerShell).
# Bruk fra repo-roten:
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -Build
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -SkipTools -Build

param(
  [switch]$SkipTools,
  [switch]$Build,
  [switch]$InstallWebView2
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Test-Command([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [Environment]::GetEnvironmentVariable("Path", "User")
  $parts = @($machine, $user) | Where-Object { $_ }
  if ($parts.Count -gt 0) {
    $env:Path = ($parts -join ";")
  }
}

function Test-VcTools {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
  if (-not (Test-Path $vswhere)) { return $false }
  $found = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  return [bool]$found
}

function Install-WingetPackage([string]$Id, [string]$Label, [string[]]$ExtraArgs = @()) {
  Write-Host "Installerer $Label ($Id) ..." -ForegroundColor Cyan
  $args = @("install", "--id", $Id, "-e", "--accept-source-agreements", "--accept-package-agreements") + $ExtraArgs
  & winget @args
  if ($LASTEXITCODE -ne 0) {
    throw "winget feilet for $Label ($Id) med kode $LASTEXITCODE"
  }
}

function Assert-AdminHint {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Warning "Kjores ikke som Administrator. Visual Studio Build Tools kan be om UAC-godkjenning eller kreve PowerShell som Administrator."
  }
}

if (-not $SkipTools) {
  if (-not (Test-Command "winget")) {
    throw "Fant ikke 'winget'. Installer 'App Installer' fra Microsoft Store, eller installer Git, Node.js LTS, Rustup og Visual Studio 2022 Build Tools (Desktop development with C++) manuelt."
  }

  Assert-AdminHint

  if (-not (Test-Command "git")) {
    Install-WingetPackage "Git.Git" "Git"
  } else {
    Write-Host "OK: Git er allerede installert." -ForegroundColor Green
  }

  if (-not (Test-Command "node")) {
    Install-WingetPackage "OpenJS.NodeJS.LTS" "Node.js LTS"
  } else {
    Write-Host "OK: Node.js er allerede installert ($(node -v))." -ForegroundColor Green
  }

  if (-not (Test-Command "rustup")) {
    Install-WingetPackage "Rustlang.Rustup" "Rust (rustup)"
  } else {
    Write-Host "OK: rustup er allerede installert." -ForegroundColor Green
  }

  if (-not (Test-VcTools)) {
    Install-WingetPackage "Microsoft.VisualStudio.2022.BuildTools" "Visual Studio 2022 Build Tools (C++)" @(
      "--override", "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
    )
  } else {
    Write-Host "OK: Visual Studio C++ Build Tools er allerede installert." -ForegroundColor Green
  }

  if ($InstallWebView2) {
    Install-WingetPackage "Microsoft.EdgeWebView2Runtime" "Microsoft Edge WebView2 Runtime"
  }

  Update-SessionPath
  # Inkluder standard Cargo bin hvis rustup akkurat ble installert
  $cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
  if ((Test-Path $cargoBin) -and ($env:Path -notlike "*$cargoBin*")) {
    $env:Path = "$cargoBin;$env:Path"
  }
}

$missing = @()
foreach ($cmd in @("git", "node", "npm", "rustup", "cargo")) {
  if (-not (Test-Command $cmd)) { $missing += $cmd }
}
if ($missing.Count -gt 0) {
  Write-Warning "Finner ikke i denne terminalen enda: $($missing -join ', ')."
  Write-Host "Lukk og apne et nytt PowerShell-vindu, og kjor deretter:" -ForegroundColor Yellow
  Write-Host "  powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -SkipTools -Build" -ForegroundColor Yellow
  exit 0
}

Write-Host "Setter standard Rust-toolchain til stable-x86_64-pc-windows-msvc ..." -ForegroundColor Cyan
& rustup default stable-x86_64-pc-windows-msvc
if ($LASTEXITCODE -ne 0) {
  throw "rustup default feilet med kode $LASTEXITCODE"
}

if (-not (Test-VcTools)) {
  Write-Warning "Fant fortsatt ikke Visual Studio C++ Build Tools (VC.Tools.x86.x64). LibRaw vil feile under bygging inntil det er installert."
}

Push-Location $RepoRoot
try {
  Write-Host "Henter LibRaw ..." -ForegroundColor Cyan
  & (Join-Path $PSScriptRoot "fetch-libraw.ps1")

  if ($Build) {
    Write-Host "Installerer frontend-pakker (npm ci) ..." -ForegroundColor Cyan
    & npm ci
    if ($LASTEXITCODE -ne 0) {
      throw "npm ci feilet med kode $LASTEXITCODE"
    }

    Write-Host "Bygger Skimre for Windows (npm run tauri build) ..." -ForegroundColor Cyan
    & npm run tauri build
    if ($LASTEXITCODE -ne 0) {
      throw "npm run tauri build feilet med kode $LASTEXITCODE"
    }

    Write-Host ""
    Write-Host "Ferdig! Installasjonsfiler ligger her:" -ForegroundColor Green
    Write-Host "  NSIS (.exe): $RepoRoot\src-tauri\target\release\bundle\nsis\"
    Write-Host "  MSI  (.msi): $RepoRoot\src-tauri\target\release\bundle\msi\"
  } else {
    Write-Host ""
    Write-Host "Miljoet er klart! For a bygge installasjonsfiler, kjor:" -ForegroundColor Green
    Write-Host "  npm ci"
    Write-Host "  npm run tauri build"
    Write-Host "Eller kjor skriptet med -Build:"
    Write-Host "  powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -SkipTools -Build"
  }
} finally {
  Pop-Location
}
