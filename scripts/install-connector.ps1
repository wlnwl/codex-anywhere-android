[CmdletBinding()]
param(
    [Security.SecureString] $ConnectorToken,
    [string] $BridgeUrl,
    [string] $DeviceId,
    [string] $DeviceLabel,
    [string[]] $AllowedRoots,
    [string[]] $CollaborationRoots,
    [switch] $AllowAnyFileDownload,
    [switch] $EnableNetworkAccess,
    [switch] $AllowFullAccess,
    [ValidateSet('codex', 'antigravity', 'claude-code')]
    [string] $Agent = 'codex',
    [string] $ClaudeBin,
    [switch] $NoStart
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[void][Reflection.Assembly]::LoadWithPartialName('System.Security')

$projectRoot = Split-Path -Parent $PSScriptRoot
$hiddenLauncherPath = Join-Path $PSScriptRoot 'launch-connector-hidden.vbs'
$taskRegistrarPath = Join-Path $PSScriptRoot 'register-connector-task.ps1'
$baseStateDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.aianywhere'
$previousStateDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codex-anywhere'
$stateDirectory = if ($Agent -ne 'codex') { Join-Path $baseStateDirectory $Agent } else { $baseStateDirectory }
$legacyStateDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PersonalCodexBridge'
$secretPath = Join-Path $stateDirectory 'connector-token.dpapi'
$deviceSecretPath = Join-Path $stateDirectory 'connector-device-key.dpapi'
$configPath = Join-Path $stateDirectory 'connector.json'
$startupDirectory = [Environment]::GetFolderPath('Startup')
$taskName = switch ($Agent) {
    'antigravity' { 'AI Anywhere Antigravity Connector' }
    'claude-code' { 'AI Anywhere Claude Code Connector' }
    default { 'AI Anywhere Connector' }
}
$shortcutPath = Join-Path $startupDirectory ($taskName + '.lnk')
$legacyShortcutPaths = @()
if ($Agent -ne 'claude-code') { $legacyShortcutPaths = @(
    (Join-Path $startupDirectory 'Personal Codex Bridge Connector.lnk'),
    (Join-Path $startupDirectory $(if ($Agent -eq 'antigravity') { 'Codex Anywhere Antigravity Connector.lnk' } else { 'Codex Anywhere Connector.lnk' }))
) }

# Load migrated settings before choosing an ID, so upgrades keep their route.
New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null
$migrationSources = if ($Agent -eq 'antigravity') {
    @((Join-Path $previousStateDirectory 'antigravity'))
} elseif ($Agent -eq 'codex') {
    @($previousStateDirectory, $legacyStateDirectory)
}
foreach ($sourceDir in $migrationSources) {
    foreach ($stateFileName in @('connector-token.dpapi', 'connector-device-key.dpapi', 'connector.json')) {
        $legacyStatePath = Join-Path $sourceDir $stateFileName
        $currentStatePath = Join-Path $stateDirectory $stateFileName
        if (-not [IO.File]::Exists($currentStatePath) -and [IO.File]::Exists($legacyStatePath)) {
            [IO.File]::Copy($legacyStatePath, $currentStatePath, $false)
        }
    }
}
$existingConfig = $null
if (Test-Path -LiteralPath $configPath -PathType Leaf) {
    try {
        $existingConfig = Get-Content -Encoding UTF8 -LiteralPath $configPath -Raw | ConvertFrom-Json
    }
    catch {
        throw "Existing connector settings are invalid: $configPath. $($_.Exception.Message)"
    }
}

function Get-ExistingSetting {
    param(
        [Parameter(Mandatory)] [string] $Name,
        $DefaultValue
    )

    if ($existingConfig -and $existingConfig.PSObject.Properties.Name -contains $Name) {
        return $existingConfig.$Name
    }
    return $DefaultValue
}

$effectiveBridgeUrl = if ($PSBoundParameters.ContainsKey('BridgeUrl')) {
    $BridgeUrl
}
else {
    [string] (Get-ExistingSetting -Name 'bridgeUrl' -DefaultValue 'ws://127.0.0.1:3300/ws')
}
$effectiveDeviceId = if ($PSBoundParameters.ContainsKey('DeviceId')) {
    $DeviceId
}
else {
    $defaultPrefix = switch ($Agent) { 'antigravity' { 'ag-' }; 'claude-code' { 'cc-' }; default { 'pc-' } }
    [string] (Get-ExistingSetting -Name 'deviceId' -DefaultValue $(if ($existingConfig -and $Agent -eq 'codex') { 'personal-pc' } else { $defaultPrefix + [Guid]::NewGuid().ToString('N') }))
}
$effectiveDeviceLabel = if ($PSBoundParameters.ContainsKey('DeviceLabel')) { $DeviceLabel } else {
    $labelPrefix = if ($Agent -eq 'antigravity') { 'agy' } else { $Agent }
    $defaultLabel = '{0} {1} {2}' -f $labelPrefix, [char]0x00B7, [Environment]::MachineName
    [string] (Get-ExistingSetting -Name 'deviceLabel' -DefaultValue $defaultLabel)
}
if ($effectiveDeviceId -notmatch '^[A-Za-z0-9._-]{1,128}$') { throw 'DeviceId must be 1-128 letters, numbers, dot, underscore, or dash.' }
if ([string]::IsNullOrWhiteSpace($effectiveDeviceLabel) -or $effectiveDeviceLabel.Length -gt 80 -or $effectiveDeviceLabel -match '[\x00-\x1f\x7f-\x9f]') { throw 'DeviceLabel must be 1-80 characters on one line.' }

$bridgeUri = $null
if (-not [Uri]::TryCreate($effectiveBridgeUrl, [UriKind]::Absolute, [ref] $bridgeUri) -or $bridgeUri.Scheme -notin @('ws', 'wss')) {
    throw 'BridgeUrl must use ws:// or wss://.'
}
if (-not [string]::IsNullOrEmpty($bridgeUri.UserInfo) -or -not [string]::IsNullOrEmpty($bridgeUri.Query) -or -not [string]::IsNullOrEmpty($bridgeUri.Fragment)) {
    throw 'BridgeUrl must not contain credentials, query parameters, or a fragment.'
}
New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null

function Save-ProtectedCredential {
    param(
        [Parameter(Mandatory)] [Security.SecureString] $Value,
        [Parameter(Mandatory)] [string] $Path,
        [Parameter(Mandatory)] [string] $Name
    )

    $tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
    $plainBytes = $null
    $protectedToken = $null
    try {
        $plainToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
        if ($plainToken.Length -lt 32) { throw "$Name must contain at least 32 characters." }
        $plainBytes = [Text.Encoding]::UTF8.GetBytes($plainToken)
        $protectedToken = [Security.Cryptography.ProtectedData]::Protect(
            $plainBytes,
            $null,
            [Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        [IO.File]::WriteAllText($Path, [Convert]::ToBase64String($protectedToken), [Text.UTF8Encoding]::new($false))
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer)
        $plainToken = $null
        if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
        if ($protectedToken) { [Array]::Clear($protectedToken, 0, $protectedToken.Length) }
    }
}

if ($ConnectorToken) {
    Save-ProtectedCredential -Value $ConnectorToken -Path $secretPath -Name 'Connector token'
}
elseif (-not (Test-Path -LiteralPath $secretPath -PathType Leaf)) {
    throw 'ConnectorToken is required for the first installation.'
}
[string[]] $resolvedAllowedRoots = if ($PSBoundParameters.ContainsKey('AllowedRoots') -and $AllowedRoots.Count -gt 0) {
    $AllowedRoots | ForEach-Object { [IO.Path]::GetFullPath($_) }
}
elseif ($existingConfig) {
    @(Get-ExistingSetting -Name 'allowedRoots' -DefaultValue @($projectRoot)) |
        ForEach-Object { [IO.Path]::GetFullPath([string] $_) }
}
else {
    $projectRoot
}
$effectiveAllowAnyFileDownload = if ($PSBoundParameters.ContainsKey('AllowAnyFileDownload')) {
    [bool] $AllowAnyFileDownload
}
else {
    [bool] (Get-ExistingSetting -Name 'allowAnyFileDownload' -DefaultValue $false)
}
$effectiveNetworkAccess = if ($PSBoundParameters.ContainsKey('EnableNetworkAccess')) {
    [bool] $EnableNetworkAccess
}
else {
    [bool] (Get-ExistingSetting -Name 'networkAccess' -DefaultValue $false)
}
$effectiveAllowFullAccess = if ($PSBoundParameters.ContainsKey('AllowFullAccess')) {
    [bool] $AllowFullAccess
}
else {
    [bool] (Get-ExistingSetting -Name 'allowFullAccess' -DefaultValue $false)
}
$connectorConfig = [ordered]@{
    agent = if ($Agent -eq 'claude-code') { 'codex' } else { $Agent }
    collaborationAgent = if ($Agent -eq 'claude-code') { $Agent } else { Get-ExistingSetting -Name 'collaborationAgent' -DefaultValue $Agent }
    claudeBin = if ($ClaudeBin) { $ClaudeBin } else { Get-ExistingSetting -Name 'claudeBin' -DefaultValue 'claude' }
    bridgeUrl = $bridgeUri.AbsoluteUri
    deviceId = $effectiveDeviceId
    deviceLabel = $effectiveDeviceLabel.Trim()
    allowedRoots = $resolvedAllowedRoots
    collaborationRoots = if ($PSBoundParameters.ContainsKey('CollaborationRoots')) {
        @($CollaborationRoots | ForEach-Object { [IO.Path]::GetFullPath($_) })
    } else { @(Get-ExistingSetting -Name 'collaborationRoots' -DefaultValue @()) }
    allowAnyFileDownload = $effectiveAllowAnyFileDownload
    networkAccess = $effectiveNetworkAccess
    allowFullAccess = $effectiveAllowFullAccess
}
foreach ($name in 'httpProxy', 'httpsProxy', 'noProxy', 'preferIpv4') {
    $value = Get-ExistingSetting -Name $name -DefaultValue $null
    if ($null -ne $value) { $connectorConfig[$name] = $value }
}
[IO.File]::WriteAllText(
    $configPath,
    ($connectorConfig | ConvertTo-Json -Depth 3),
    [Text.UTF8Encoding]::new($false)
)

$backgroundLauncher = $null
try {
    & $taskRegistrarPath -ProjectRoot $projectRoot -TaskName $taskName -ConfigPath $(if ($Agent -ne 'codex') { $configPath } else { '' }) -NoStart:$NoStart
    $backgroundLauncher = "current-user background task: $taskName"
    foreach ($obsoleteShortcut in (@($shortcutPath) + $legacyShortcutPaths)) {
        if (Test-Path -LiteralPath $obsoleteShortcut -PathType Leaf) {
            Remove-Item -LiteralPath $obsoleteShortcut -Force
        }
    }
}
catch {
    Write-Warning "Could not register the Windows background task; using the login shortcut instead. $($_.Exception.Message)"
    if (-not (Test-Path -LiteralPath $hiddenLauncherPath -PathType Leaf)) {
        throw "Hidden connector launcher was not found: $hiddenLauncherPath"
    }
    $wscriptPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    if (-not (Test-Path -LiteralPath $wscriptPath -PathType Leaf)) {
        throw "Windows Script Host was not found: $wscriptPath"
    }
    $arguments = if ($Agent -ne 'codex') {
        "//B //NoLogo `"$hiddenLauncherPath`" `"$projectRoot`" `"$configPath`""
    }
    else {
        "//B //NoLogo `"$hiddenLauncherPath`" `"$projectRoot`""
    }
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $null
    try {
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $wscriptPath
        $shortcut.Arguments = $arguments
        $shortcut.WorkingDirectory = $projectRoot
        $shortcut.WindowStyle = 7
        $shortcut.Description = 'Connect this PC to AI Anywhere.'
        $shortcut.Save()
        foreach ($oldShortcutPath in $legacyShortcutPaths) {
            if ($oldShortcutPath -ne $shortcutPath -and (Test-Path -LiteralPath $oldShortcutPath -PathType Leaf)) {
                Remove-Item -LiteralPath $oldShortcutPath -Force
            }
        }
    }
    finally {
        if ($shortcut) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
    }
    if (-not $NoStart) {
        Start-Process -FilePath $wscriptPath -ArgumentList $arguments -WindowStyle Hidden
    }
    $backgroundLauncher = "login shortcut: $shortcutPath"
}

Write-Output "Installed connector launcher: $backgroundLauncher"
Write-Output "Connector credential stored with Windows DPAPI: $secretPath"
Write-Output "Connector device key will be stored with Windows DPAPI: $deviceSecretPath"
Write-Output "Connector settings stored outside the repository: $configPath"
Write-Output "After startup, compare the public SHA-256 fingerprint in AI Anywhere: $(Join-Path $stateDirectory 'connector-fingerprint.txt')"
