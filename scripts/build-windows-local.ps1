#Requires -Version 5.1
<#
.SYNOPSIS
  Local-first Windows x64 Release builder for RustDesk 1.5.5 (0 GitHub Cloud Actions minutes).
.DESCRIPTION
  Compiles dylib_virtual_display.dll, librustdesk.dll, Flutter Windows Release bundle (rustdesk.exe),
  bundles verified virtual display & printer drivers, and packs single-file self-extracting installers
  (rustdesk-<version>-install.exe & rustdesk-<version>-x86_64.exe) using Portable MSVC + CMake Ninja.
#>
param(
  [switch]$SkipCargo,
  [switch]$SkipPortablePack,
  [string]$ToolsRoot = 'D:\.rustdesk-tools'
)

$ErrorActionPreference = 'Stop'
[System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$envScript = Join-Path $ToolsRoot 'env-msvc.ps1'
if (-not (Test-Path $envScript)) {
  throw "Missing toolchain environment script: $envScript"
}
. $envScript
$env:RUSTUP_TOOLCHAIN = '1.75.0-x86_64-pc-windows-msvc'

$cargoToml = Get-Content (Join-Path $repoRoot 'Cargo.toml') -Raw
if ($cargoToml -match '(?m)^version\s*=\s*"([^"]+)"') {
  $version = $Matches[1]
} else {
  $version = '1.5.5'
}

Write-Host "[RustDesk Local Build] Version=$version Repo=$repoRoot"

if (-not $SkipCargo) {
  Write-Host "=== [1/4] Building libs/virtual_display/dylib ==="
  Push-Location (Join-Path $repoRoot 'libs\virtual_display\dylib')
  & cargo.exe +1.75.0-x86_64-pc-windows-msvc build --locked --release
  if ($LASTEXITCODE -ne 0) { throw "virtual_display dylib build failed" }
  Pop-Location

  Write-Host "=== [2/4] Building librustdesk.dll (--features flutter --lib --release) ==="
  Push-Location $repoRoot
  & cargo.exe +1.75.0-x86_64-pc-windows-msvc build --locked --features flutter --lib --release
  if ($LASTEXITCODE -ne 0) { throw "librustdesk.dll build failed" }
  Pop-Location
}

Write-Host "=== [3/4] Building Flutter Windows x64 Release bundle ==="
Push-Location (Join-Path $repoRoot 'flutter')
& "$ToolsRoot\flutter\bin\flutter.bat" pub get --enforce-lockfile
if ($LASTEXITCODE -ne 0) { throw "flutter pub get failed" }
& "$ToolsRoot\flutter\bin\flutter.bat" build windows --release
if ($LASTEXITCODE -ne 0) { throw "flutter build windows --release failed" }
Pop-Location

$relDir = Join-Path $repoRoot 'flutter\build\windows\x64\runner\Release'
Copy-Item (Join-Path $repoRoot 'target\release\deps\dylib_virtual_display.dll') (Join-Path $relDir 'dylib_virtual_display.dll') -Force

$drvDir = Join-Path $ToolsRoot 'downloads\drivers'
$sysTar = 'C:\Windows\System32\tar.exe'
if (Test-Path (Join-Path $drvDir 'usbmmidd_v2.zip')) {
  $tmpDrv = Join-Path $ToolsRoot 'tmp-drv'
  if (Test-Path $tmpDrv) { Remove-Item $tmpDrv -Recurse -Force }
  New-Item -ItemType Directory -Force $tmpDrv | Out-Null

  & $sysTar -xf (Join-Path $drvDir 'usbmmidd_v2.zip') -C $tmpDrv
  Remove-Item "$tmpDrv\usbmmidd_v2\Win32" -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item "$tmpDrv\usbmmidd_v2\deviceinstaller64.exe","$tmpDrv\usbmmidd_v2\deviceinstaller.exe","$tmpDrv\usbmmidd_v2\usbmmidd.bat" -Force -ErrorAction SilentlyContinue
  if (Test-Path "$relDir\usbmmidd_v2") { Remove-Item "$relDir\usbmmidd_v2" -Recurse -Force }
  Move-Item "$tmpDrv\usbmmidd_v2" "$relDir\usbmmidd_v2" -Force

  if (Test-Path (Join-Path $drvDir 'rustdesk_printer_driver_v4-1.4.zip')) {
    & $sysTar -xf (Join-Path $drvDir 'rustdesk_printer_driver_v4-1.4.zip') -C $tmpDrv
    New-Item -ItemType Directory -Force "$relDir\drivers" | Out-Null
    if (Test-Path "$relDir\drivers\RustDeskPrinterDriver") { Remove-Item "$relDir\drivers\RustDeskPrinterDriver" -Recurse -Force }
    Move-Item "$tmpDrv\rustdesk_printer_driver_v4-1.4" "$relDir\drivers\RustDeskPrinterDriver" -Force
  }
  if (Test-Path (Join-Path $drvDir 'printer_driver_adapter.zip')) {
    & $sysTar -xf (Join-Path $drvDir 'printer_driver_adapter.zip') -C $tmpDrv
    Move-Item "$tmpDrv\printer_driver_adapter.dll" "$relDir\printer_driver_adapter.dll" -Force
  }
  Remove-Item $tmpDrv -Recurse -Force
}

$reportedVer = (& "$relDir\rustdesk.exe" --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $reportedVer -ne $version) {
  throw "rustdesk.exe --version returned '$reportedVer' (expected '$version')"
}
Write-Host "Verified rustdesk.exe --version => $reportedVer"

if (-not $SkipPortablePack) {
  Write-Host "=== [4/4] Packing single-file self-extracting installer ==="
  $runnerRes = Get-ChildItem (Join-Path $repoRoot 'flutter\build\windows\x64') -Filter '*Runner*.res' -Recurse | Select-Object -First 1
  if ($runnerRes) {
    Copy-Item $runnerRes.FullName (Join-Path $repoRoot 'libs\portable\Runner.res') -Force
  }

  $pyExe = 'C:\Users\ADMIN\.gemini\antigravity\brain\625ce15a-0d2f-45e4-a8a3-3c82682efe57\scratch\pyi-venv\Scripts\python.exe'
  if (-not (Test-Path $pyExe)) { $pyExe = 'python.exe' }

  $winSdkBin = 'D:\.rust-msvc\winsdk-base\c\bin\10.0.28000.0\x64'
  $manifestPath = Join-Path $repoRoot 'res\manifest.xml'
  $origManifest = [System.IO.File]::ReadAllText($manifestPath)

  try {
    if (Test-Path "$winSdkBin\rc.exe") {
      Copy-Item "$winSdkBin\rc.exe" (Join-Path $repoRoot 'libs\portable\rc.exe') -Force
      Copy-Item "$winSdkBin\rcdll.dll" (Join-Path $repoRoot 'libs\portable\rcdll.dll') -Force
    }
    $patchedManifest = ($origManifest -split "`r?`n" | Where-Object { $_ -notmatch 'dpiAware' }) -join "`r`n"
    [System.IO.File]::WriteAllText($manifestPath, $patchedManifest)

    Push-Location (Join-Path $repoRoot 'libs\portable')
    & $pyExe .\generate.py -f $relDir -o . -e "$relDir\rustdesk.exe"
    if ($LASTEXITCODE -ne 0) { throw "generate.py failed" }
    Pop-Location

    Copy-Item "$repoRoot\target\release\rustdesk-portable-packer.exe" "$repoRoot\target\release\rustdesk-$version-install.exe" -Force
    Copy-Item "$repoRoot\target\release\rustdesk-portable-packer.exe" "$repoRoot\target\release\rustdesk-$version-x86_64.exe" -Force
  } finally {
    [System.IO.File]::WriteAllText($manifestPath, $origManifest)
    Push-Location $repoRoot
    $ErrorActionPreference = 'Continue'
    & git checkout -- res/manifest.xml
    Remove-Item "$repoRoot\libs\portable\rc.exe","$repoRoot\libs\portable\rcdll.dll","$repoRoot\libs\portable\Runner.res","$repoRoot\libs\portable\data.bin","$repoRoot\libs\portable\app_metadata.toml" -Force -ErrorAction SilentlyContinue
    $ErrorActionPreference = 'Stop'
    Pop-Location
  }

  Get-Item "$repoRoot\target\release\rustdesk-$version-install.exe","$repoRoot\target\release\rustdesk-$version-x86_64.exe" | Select-Object FullName, Length, LastWriteTime | Format-Table -AutoSize
}
