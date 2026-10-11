param(
    [Parameter(Mandatory = $true)]
    [string]$NativeCompiler,
    [string]$ArduinoCli = "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $NativeCompiler -PathType Leaf)) {
    throw "Native C++ compiler not found: $NativeCompiler"
}
if (-not (Test-Path -LiteralPath $ArduinoCli -PathType Leaf)) {
    throw "Arduino CLI not found: $ArduinoCli"
}
$output = Join-Path $env:TEMP ('atlas-v4-validation-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $output | Out-Null
Write-Output "Build artifacts only: $output"
foreach ($test in @('dash_gap_test', 'safety_test')) {
    $source = Join-Path $PSScriptRoot "tests\$test.cpp"
    $exe = Join-Path $output "$test.exe"
    & $NativeCompiler '-std=gnu++11' '-O2' '-Wall' '-Wextra' '-Werror' $source '-o' $exe
    if ($LASTEXITCODE -ne 0) { throw "$test compilation failed: $LASTEXITCODE" }
    & $exe
    if ($LASTEXITCODE -ne 0) { throw "$test execution failed: $LASTEXITCODE" }
}
& $ArduinoCli compile --fqbn arduino:avr:uno --warnings all --build-path (Join-Path $output 'avr') $PSScriptRoot
if ($LASTEXITCODE -ne 0) { throw "AVR firmware compilation failed: $LASTEXITCODE" }
Write-Output 'PASS: native tests and AVR build. No upload performed.'