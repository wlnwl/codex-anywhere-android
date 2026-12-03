param(
    [Parameter(Mandatory = $true)][string]$Checkout,
    [Parameter(Mandatory = $true)][string]$ElectronZip,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$checkoutDir = (Resolve-Path -LiteralPath $Checkout).Path
$runtimeZip = (Resolve-Path -LiteralPath $ElectronZip).Path
$outputDir = [IO.Path]::GetFullPath($OutputDirectory)
$expected = '2ba6223afa9121f42831fefe92c434334907540165294fc56697449d12e7cfe9'
if ((Get-FileHash -LiteralPath $runtimeZip -Algorithm SHA256).Hash -ne $expected) {
    throw 'Expected the published Electron v45.4.1 win32-x64 archive.'
}
if (Test-Path -LiteralPath $outputDir) { throw 'Choose a new output directory.' }

# Build the same BotArk release as the desktop installation. The upstream application
# performs its normal profile selection and single-instance locking at startup.
$overlay = Join-Path $PSScriptRoot '../../scripts/prepare-botark-native.mjs'
node $overlay $checkoutDir
if ($LASTEXITCODE) { throw 'Cannot prepare the pinned BotArk checkout.' }
Push-Location -LiteralPath $checkoutDir
try {
    npm.cmd ci --ignore-scripts --no-fund --no-audit --prefer-offline
    if ($LASTEXITCODE) { throw 'BotArk build dependencies failed to install.' }
    npm.cmd run build
    if ($LASTEXITCODE) { throw 'BotArk build failed.' }
} finally { Pop-Location }

$null = New-Item -ItemType Directory -Path $outputDir
tar.exe -xf $runtimeZip -C $outputDir
if ($LASTEXITCODE) { throw 'Cannot extract the Electron runtime.' }
$app = Join-Path $outputDir 'resources/app'
$null = New-Item -ItemType Directory -Path $app
foreach ($file in 'package.json','package-lock.json','LICENSE','out','build') {
    Copy-Item -LiteralPath (Join-Path $checkoutDir $file) -Destination $app -Recurse
}
Push-Location -LiteralPath $app
try {
    npm.cmd ci --omit=dev --ignore-scripts --no-fund --no-audit --prefer-offline
    if ($LASTEXITCODE) { throw 'BotArk runtime dependencies failed to install.' }
} finally { Pop-Location }
Rename-Item -LiteralPath (Join-Path $outputDir 'electron.exe') -NewName 'BotArk-Anywhere.exe'
Write-Output (Join-Path $outputDir 'BotArk-Anywhere.exe')
