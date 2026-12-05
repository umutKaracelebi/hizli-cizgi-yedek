<#
  Validate.ps1 - Turquoise-Velox v1 tam dogrulama betigi
  1) Gercek .ino ve TrackLogic.h dosyalarini g++ (-Wall -Wextra -Werror) ile
     masaustu birim + gercek log tekrar + 2D kapali-cevrim Pist 1 fizik testlerinden gecirir.
  2) arduino-cli ile hem Arduino Nano (ATmega328P) hem Arduino Uno icin derleyip
     uyarisiz Flash/SRAM raporunu uretir. Karta yukleme yapmaz.
#>
param(
  [string]$NativeCompiler = 'g++',
  [string]$ArduinoCli = "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
)

$ErrorActionPreference = 'Stop'
$SketchDir = $PSScriptRoot
$TestSrc = Join-Path $SketchDir 'tests\test_suite.cpp'
$TestExe = Join-Path $env:TEMP 'turquoise_velox_v1_tests.exe'

Write-Host '=== [1/3] Native C++ Unit, Log-Replay & 2D Pist-1 Physics Tests ===' -ForegroundColor Cyan
& $NativeCompiler -std=c++11 -O2 -Wall -Wextra -Werror $TestSrc -o $TestExe
if ($LASTEXITCODE -ne 0) { throw "Native test derlemesi basarisiz ($LASTEXITCODE)" }
& $TestExe
if ($LASTEXITCODE -ne 0) { throw "Native testler basarisiz ($LASTEXITCODE)" }

if (-not (Test-Path $ArduinoCli)) {
  $cmd = Get-Command 'arduino-cli' -ErrorAction SilentlyContinue
  if ($cmd) { $ArduinoCli = $cmd.Source }
  else { throw "arduino-cli bulunamadi: $ArduinoCli" }
}

Write-Host ''
Write-Host '=== [2/3] AVR Build: arduino:avr:nano (ATLAS 1.4.3 Hedef) ===' -ForegroundColor Cyan
$nanoOut = & $ArduinoCli compile --fqbn arduino:avr:nano --warnings all $SketchDir 2>&1
$nanoOut | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { throw "Nano derlemesi basarisiz ($LASTEXITCODE)" }

Write-Host ''
Write-Host '=== [3/3] AVR Build: arduino:avr:uno ===' -ForegroundColor Cyan
$unoOut = & $ArduinoCli compile --fqbn arduino:avr:uno --warnings all $SketchDir 2>&1
$unoOut | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { throw "Uno derlemesi basarisiz ($LASTEXITCODE)" }

Write-Host ''
Write-Host '=== TUM DOGRULAMALAR BASARIYLA TAMAMLANDI ===' -ForegroundColor Green
