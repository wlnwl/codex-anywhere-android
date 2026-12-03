# Windows native host tunnel

## Private transit through xjpvps

The production Windows route can use two SSH connections. Windows forwards its native host to `127.0.0.1:19474` on xjpvps. The Aliyun relay forwards its own `127.0.0.1:19475` to that xjpvps port. The relay uses the existing Windows API credential at `/etc/aianywhere-botark-relay/windows-token`. The xjpvps SSH account accepts only the Windows transit public key. Its own native BotArk service retains `127.0.0.1:19473`.

On Windows, set `$transitHost` to the xjpvps hostname or address already present in OpenSSH's `known_hosts`. Set `$admin` to the trusted administrative SSH destination for xjpvps. If it uses a dedicated administrative identity, add its `-i` option to the provisioning `ssh` and `scp` commands. The long-running Windows supervisor generates and uses its own restricted transit key.

```powershell
.\deploy\native-botark\windows-tunnel.ps1 -Action prepare -Transit -RelayHost $transitHost -RelayPort 22
$nativeDir = Join-Path $env:LOCALAPPDATA 'AIAnywhere\BotArkNative'
$setup = '/run/aianywhere-windows-transit-setup.sh'
scp -o StrictHostKeyChecking=yes .\deploy\native-botark\windows-tunnel-relay.sh "${admin}:$setup"
if ($LASTEXITCODE -ne 0) { throw 'Transit setup upload failed' }
Get-Content -LiteralPath (Join-Path $nativeDir 'windows-tunnel-transit-ed25519.pub') |
    ssh -T -o StrictHostKeyChecking=yes $admin "tr -d '\r' | bash $setup --transit"
if ($LASTEXITCODE -ne 0) { throw 'Transit SSH setup failed' }
.\deploy\native-botark\windows-tunnel.ps1 -Action register -Transit
```

The **AI Anywhere Windows BotArk Tunnel via xjpvps** shortcut starts the transit supervisor when this Windows user logs in. The supervisor retries at 15-second intervals when SSH exits. Both SSH peers detect lost sessions using 20-second keepalives. Verify the second leg on Aliyun using the catalog check below with port `19475`. After switching the relay, run `.\deploy\native-botark\windows-tunnel.ps1 -Action disable` to stop the former direct tunnel and remove its startup shortcut. This retains its dedicated key and configuration for recovery with the direct `register` command.

## Direct connection to the relay

The native Windows BotArk build listens on `127.0.0.1:19473` and reads its API token from `%LOCALAPPDATA%\AIAnywhere\BotArkNative\host.token` by default. The launcher can override this path with `BOTARK_NATIVE_TOKEN_FILE`. A separate SSH process forwards the relay's `127.0.0.1:19474` to that Windows port. The cloud BotArk installation can continue using the relay's `127.0.0.1:19473`. [Build and install the native Windows version](windows.md)

## Provision

Run these commands in PowerShell from the repository root. Replace `aliyun` with the relay's existing administrative SSH alias. The destination hostname and port must already have a verified entry in Windows OpenSSH's `known_hosts`.

```powershell
$relay = 'aliyun'
$sshConfig = ssh -G $relay 2>$null
$server = (($sshConfig | Where-Object { $_ -match '^hostname ' }) -split ' ',2)[1]
$port = [int](($sshConfig | Where-Object { $_ -match '^port ' }) -split ' ',2)[1]
.\deploy\native-botark\windows-tunnel.ps1 -Action prepare -RelayHost $server -RelayPort $port
$nativeDir = Join-Path $env:LOCALAPPDATA 'AIAnywhere\BotArkNative'
$setup = '/run/aianywhere-windows-native-tunnel-setup.sh'
scp -o BatchMode=yes -o StrictHostKeyChecking=yes .\deploy\native-botark\windows-tunnel-relay.sh "${relay}:$setup"
if ($LASTEXITCODE -ne 0) { throw 'Setup upload failed' }
$publicKey = [IO.File]::ReadAllText((Join-Path $nativeDir 'windows-tunnel-ed25519.pub')).Trim()
$apiCredential = [IO.File]::ReadAllText((Join-Path $nativeDir 'host.token')).Trim()
try {
    @($publicKey,$apiCredential) | ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes $relay "tr -d '\r' | bash $setup"
    if ($LASTEXITCODE -ne 0) { throw 'Relay setup failed' }
} finally { Remove-Variable apiCredential }
.\deploy\native-botark\windows-tunnel.ps1 -Action register
```

The relay's SSH daemon restricts `aianywhere-botark-windows` to remote forwarding on `127.0.0.1:19474`. The account has no shell sessions, local forwards or public listeners. On Windows, the supervisor fixes the forwarding destination at `127.0.0.1:19473` and uses a dedicated SSH key. Its current-user Startup folder shortcut starts it at logon, and the process reconnects after network interruptions. The API credential is stored in `%LOCALAPPDATA%\AIAnywhere\BotArkNative\host.token` on Windows and `/etc/aianywhere-botark-relay/windows-token` on the relay. Pass only the filename to the launch configuration.

## Verify and stop

The Windows client and its dedicated server-side SSH session both send keepalives after 20 seconds of silence. Three unanswered keepalives cause the disconnected session to release its listening port so the Windows supervisor can reconnect.

On the relay, check the bound address and query the Windows assistant catalog:

```sh
ss -ltn '( sport = :19474 )'
{ printf 'Authorization: Bearer '; cat /etc/aianywhere-botark-relay/windows-token; } |
  curl --fail --silent --show-error --max-time 20 -H @- http://127.0.0.1:19474/v1/assistants
```

To disable logon startup, open `shell:startup` and remove the shortcut named **AI Anywhere Windows BotArk Tunnel**. Signing out stops the current tunnel. Run the register step again to reconnect and restore the shortcut. If Windows signs out or shuts down, this desktop endpoint goes offline.
