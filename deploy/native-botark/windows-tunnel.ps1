[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)]
    [ValidateSet('prepare','register','run','disable')]
    [string]$Action,
    [switch]$Transit,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.:-]*$')][string]$RelayHost,
    [ValidateRange(1,65535)][int]$RelayPort=22
)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'AIAnywhere\BotArkNative'
$suffix=if ($Transit) { '-transit' } else { '' }
$key=Join-Path $root "windows-tunnel$suffix-ed25519"
$token=Join-Path $root 'host.token'
$config=Join-Path $root "windows-tunnel$suffix.json"
$supervisor=Join-Path $root "windows-tunnel$suffix.ps1"
$name='AI Anywhere Windows BotArk Tunnel'
if ($Transit) { $name+=' via xjpvps' }
$sshExe=Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
if ($Action -eq 'prepare') {
    if (!$RelayHost) { throw 'Supply the hostname verified by SSH known_hosts' }
    [void][IO.Directory]::CreateDirectory($root)
    $owner=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $system=New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
    $acl=New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($owner)
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @($owner,$system)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $sid,'FullControl','ContainerInherit, ObjectInherit','None','Allow'
        ))
    }
    $existingAcl=Get-Acl -LiteralPath $root
    $currentRules=@($existingAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    $validRules=@($currentRules | Where-Object {
        ($_.IdentityReference -eq $owner -or $_.IdentityReference -eq $system) -and
        $_.AccessControlType -eq 'Allow' -and $_.FileSystemRights -eq 'FullControl' -and
        $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit'
    })
    if (!$existingAcl.AreAccessRulesProtected -or $currentRules.Count -ne 2 -or $validRules.Count -ne 2) {
        Set-Acl -LiteralPath $root -AclObject $acl
    }
    if (!(Test-Path -LiteralPath $token)) {
        $bytes=New-Object byte[] 32
        $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $value=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
        [IO.File]::WriteAllText($token,$value,[Text.Encoding]::ASCII)
        [Array]::Clear($bytes,0,$bytes.Length)
    }
    if ([IO.File]::ReadAllText($token).Trim() -notmatch '^[0-9a-f]{64}$') { throw 'Unexpected token file' }
    if (!(Test-Path -LiteralPath $key)) {
        $start=New-Object Diagnostics.ProcessStartInfo
        $start.FileName=Join-Path $env:WINDIR 'System32\OpenSSH\ssh-keygen.exe'
        $start.Arguments='-q -t ed25519 -N "" -C aianywhere-botark-windows -f "' + $key + '"'
        $start.UseShellExecute=$false
        $start.CreateNoWindow=$true
        $p=[Diagnostics.Process]::Start($start)
        $p.WaitForExit()
        if ($p.ExitCode -ne 0) { throw 'Dedicated SSH key generation failed' }
    }
    $fp=(& ssh-keygen.exe -lf "$key.pub")
    if ($LASTEXITCODE -ne 0 -or !$fp) { throw 'Invalid dedicated public key' }
    $hostData=@{hostName=$RelayHost;port=$RelayPort} | ConvertTo-Json
    [IO.File]::WriteAllText($config,$hostData,[Text.Encoding]::ASCII)
    if ($PSCommandPath -ne $supervisor) { Copy-Item -LiteralPath $PSCommandPath -Destination $supervisor -Force }
    Write-Output "Prepared Windows BotArk native credentials under $root"
    return
}
if ($Action -in 'register','disable') {
    $program=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $argsForRun='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$supervisor+'" -Action run'
    if ($Transit) { $argsForRun+=' -Transit' }
    $shortcutPath=Join-Path ([Environment]::GetFolderPath('Startup')) ($name+'.lnk')
    $shell=New-Object -ComObject WScript.Shell
    $shortcut=$shell.CreateShortcut($shortcutPath)
    if ((Test-Path -LiteralPath $shortcutPath) -and $shortcut.Arguments -ne $argsForRun) { throw 'Startup shortcut name already in use' }
    if ($Action -eq 'disable') {
        if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath }
        $workers=@(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object {
            $_.ExecutablePath -eq $program -and $_.CommandLine.EndsWith($argsForRun,[StringComparison]::OrdinalIgnoreCase)
        })
        foreach ($worker in $workers) {
            $children=@(Get-CimInstance Win32_Process -Filter "Name = 'ssh.exe' AND ParentProcessId = $($worker.ProcessId)" | Where-Object {
                $_.ExecutablePath -eq $sshExe -and $_.CommandLine.Contains($key) -and
                $_.CommandLine.Contains('127.0.0.1:19474:127.0.0.1:19473')
            })
            Stop-Process -Id $worker.ProcessId -ErrorAction SilentlyContinue
            foreach ($child in $children) { Stop-Process -Id $child.ProcessId -ErrorAction SilentlyContinue }
        }
        return
    }
    if (!(Test-Path -LiteralPath $supervisor)) { throw 'Run prepare first' }
    $shortcut.TargetPath=$program
    $shortcut.Arguments=$argsForRun
    $shortcut.WorkingDirectory=$root
    $shortcut.WindowStyle=7
    $shortcut.Save()
    Start-Process -FilePath $program -ArgumentList $argsForRun -WindowStyle Hidden
    return
}
$endpoint=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
if ($endpoint.hostName -notmatch '^[A-Za-z0-9][A-Za-z0-9.:-]*$' -or [int]$endpoint.port -lt 1 -or [int]$endpoint.port -gt 65535) { throw 'Invalid relay endpoint' }
$created=$false
$mutex=[Threading.Mutex]::new($true,('Local\AIAnywhere.WindowsBotArkTunnel'+$suffix),[ref]$created)
if (!$created) { $mutex.Dispose(); return }
try {
    while ($true) {
        & $sshExe -F none -N -T -i $key -p $endpoint.port -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o ConnectTimeout=15 -R 127.0.0.1:19474:127.0.0.1:19473 "aianywhere-botark-windows@$($endpoint.hostName)"
        Start-Sleep -Seconds 15
    }
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
