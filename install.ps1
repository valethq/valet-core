#requires -Version 5.1
[CmdletBinding()]
param(
  [string]$InstallDir = $(if ($env:VALET_INSTALL_DIR) { $env:VALET_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\valet\valet-core" }),
  [string]$BinDir = $(if ($env:VALET_BIN_DIR) { $env:VALET_BIN_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\valet\bin" })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Fail([string]$Message) {
  Write-Error "valet install: $Message"
  exit 1
}

function Step([string]$Message) {
  Write-Host "  > $Message" -ForegroundColor Cyan
}

$sourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$BinDir = [System.IO.Path]::GetFullPath($BinDir)
$installParent = Split-Path -Parent $InstallDir
$installName = Split-Path -Leaf $InstallDir
if ([string]::IsNullOrWhiteSpace($installParent) -or [string]::IsNullOrWhiteSpace($installName)) {
  Fail "The install directory must be a full directory path."
}

foreach ($path in @($InstallDir, (Join-Path $BinDir "valet.cmd"), (Join-Path $BinDir "valet-update.cmd"), (Join-Path $BinDir "valet.launch.ps1"), (Join-Path $BinDir "valet-update.launch.ps1"))) {
  if (Test-Path $path) { Fail "$path already exists." }
}

try {
  New-Item -ItemType Directory -Force -Path $installParent | Out-Null
} catch {
  Fail "The install directory must be writable."
}

$bunCommand = Get-Command bun.exe -ErrorAction SilentlyContinue
$bunPath = if ($bunCommand) { $bunCommand.Source } else { $null }
if (-not $bunPath) {
  $defaultBun = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
  $configuredBun = if ($env:BUN_INSTALL) { Join-Path $env:BUN_INSTALL "bin\bun.exe" } else { $defaultBun }
  if (Test-Path $configuredBun) {
    $bunPath = (Resolve-Path $configuredBun).Path
  } else {
    $answer = Read-Host "Can we install Bun? (valet needs it to run!) [y/N]"
    if ($answer -notmatch "^(y|yes)$") {
      Fail "Bun is required. Install it from https://bun.com/install and run this installer again."
    }
    Step "Installing Bun"
    $tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("valet-bun-install-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
    try {
      $bunInstaller = Join-Path $tempRoot "install-bun.ps1"
      Invoke-WebRequest -Uri "https://bun.com/install.ps1" -OutFile $bunInstaller -UseBasicParsing
      & $bunInstaller
      if (Test-Path $configuredBun) {
        $bunPath = (Resolve-Path $configuredBun).Path
      } else {
        Fail "Bun was not found at $configuredBun."
      }
    } finally {
      Remove-Item -Recurse -Force $tempRoot -ErrorAction SilentlyContinue
    }
  }
}

Write-Host "Valet installer"
Write-Host ""
Write-Host "  Install directory  $InstallDir"
Write-Host "  Command shims      $(Join-Path $BinDir 'valet.cmd')"
Write-Host "                     $(Join-Path $BinDir 'valet-update.cmd')"
Write-Host ""

$staging = Join-Path $installParent (".valet-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $staging | Out-Null
try {
  Step "Copying checkout"
  $files = git -C $sourceDir ls-files
  if ($LASTEXITCODE -ne 0 -or -not $files) { Fail "Could not list the checkout's tracked files." }
  foreach ($file in $files) {
    $source = Join-Path $sourceDir $file
    $target = Join-Path $staging $file
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target
  }

  Step "Installing Valet dependencies"
  Push-Location $staging
  try {
    & $bunPath install --production --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { Fail "The dependency installation failed." }
  } finally {
    Pop-Location
  }

  Move-Item -LiteralPath $staging -Destination $InstallDir
} finally {
  if (Test-Path $staging) { Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue }
}

try {
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
} catch {
  Fail "The bin directory must be writable."
}

function Write-Launcher([string]$Name, [string]$Target) {
  $commandShim = Join-Path $BinDir "$Name.cmd"
  $powerShellShim = Join-Path $BinDir "$Name.launch.ps1"
  $escapedBun = $bunPath.Replace("'", "''")
  $escapedTarget = $Target.Replace("'", "''")
  Set-Content -LiteralPath $powerShellShim -Encoding UTF8 -Value "& '$escapedBun' '$escapedTarget' @args`r`nexit `$LASTEXITCODE`r`n"
  Set-Content -LiteralPath $commandShim -Encoding ASCII -Value "@echo off`r`n`"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -ExecutionPolicy Bypass -File `"%~dp0$Name.launch.ps1`" %*`r`n"
}

Write-Launcher "valet" (Join-Path $InstallDir "packages\core\src\cli.ts")
Write-Launcher "valet-update" (Join-Path $InstallDir "packages\core\src\valet-update.ts")
$valetShim = Join-Path $BinDir "valet.cmd"
$updateShim = Join-Path $BinDir "valet-update.cmd"

Write-Host ""
Write-Host "Installed $valetShim and $updateShim" -ForegroundColor Green
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not (($userPath -split ";") -contains $BinDir)) {
  Write-Host "  Add to your user PATH  $BinDir"
  Write-Host "  PowerShell             [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';$BinDir', 'User')"
}
Write-Host "  Try                    valet --help"
