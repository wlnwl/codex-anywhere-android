# Cloud BotArk for AI Anywhere

This package runs the pinned BotArk desktop in its own Linux user account. The AI Anywhere relay connects through a local loopback socket when both services share a server, or through an authenticated SSH tunnel between their loopback interfaces. Dot and Muse accounts are added in the cloud BotArk window, with Chromium storage and the Linux keyring under `/var/lib/aianywhere-botark-native`.

## Build

Use Node 22.19+ and npm on a build machine. Obtain BotArk v0.18.0 and the official [Electron v45.4.1 Linux x64 release](https://github.com/electron/electron/releases/tag/v45.4.1). The packager verifies Electron's published SHA-256, checks the upstream Git revision, applies this repository's integration, runs the upstream type check and build, and includes the Linux production npm dependencies.

```sh
git clone --branch v0.18.0 --depth 1 https://github.com/qybaihe/botark.git botark-source
curl -fL -o electron-v45.4.1-linux-x64.zip https://github.com/electron/electron/releases/download/v45.4.1/electron-v45.4.1-linux-x64.zip
node deploy/native-botark/package.mjs botark-source electron-v45.4.1-linux-x64.zip botark-native-linux-x64.tar
```

Copy the resulting tar and its companion `.sha256` via SSH to a private directory on the server. Compare the hash with the one generated on the build machine.

## Install on Debian 12 or Ubuntu 24.04 x86_64

The desktop service uses a 50% CPU quota, a 384 MiB memory high watermark and a 512 MiB limit. Check available memory, disk space, and current I/O pressure before installing alongside other services. An active browser with several account views can reach the limit. Use the following commands in the private deployment directory as root on a host with capacity.

```sh
. /etc/os-release
case "$ID:$VERSION_ID" in
  debian:12) gtk=libgtk-3-0; alsa=libasound2; atk=libatk-bridge2.0-0 ;;
  ubuntu:24.04) gtk=libgtk-3-0t64; alsa=libasound2t64; atk=libatk-bridge2.0-0t64 ;;
  *) echo "Use the appropriate library packages for your distribution"; exit 1 ;;
esac
apt-get install --no-install-recommends xvfb xauth x11vnc novnc websockify tigervnc-tools openbox dbus-x11 gnome-keyring libsecret-1-0 "$gtk" libnss3 libgbm1 "$alsa" libxss1 "$atk" libxkbcommon0 libxshmfence1 fonts-noto-cjk unzip openssl
sha256sum -c botark-native-linux-x64.tar.sha256
mkdir -p native-release
tar -xf botark-native-linux-x64.tar -C native-release
bash native-release/install.sh
systemctl status --no-pager aianywhere-botark-native.service
```

Check the native API using the dedicated token file. The token stays out of the process arguments. In an account-free desktop, `ready: true` with an empty `bots` list means the renderer and native host are ready for account setup.

```sh
{ printf 'Authorization: Bearer '; cat /etc/aianywhere-botark-native/token; } |
  curl --fail --silent --show-error -H @- http://127.0.0.1:19473/v1/assistants
ss -ltn '( sport = :15900 or sport = :15980 or sport = :19473 )'
```

Set these variables on the relay after the native host is ready. On the existing root-run service, create a dedicated systemd drop-in at `/etc/systemd/system/aianywhere.service.d/90-botark-native.conf`. If your relay runs as a separate user, grant that user search access to the token directory and read access to the API token file alone. The installer starts the native service. Schedule the relay reload with the regular application release.

```ini
[Service]
Environment=BRIDGE_BOTARK_NATIVE_URL=http://127.0.0.1:19473
Environment=BRIDGE_BOTARK_NATIVE_TOKEN_FILE=/etc/aianywhere-botark-native/token
```

## Connect accounts

Use a Windows machine with a verified SSH host entry and key-based authentication. In this example the administrator's SSH alias for the native host is `xjpvps`. Supply your configured SSH destination and identity file when an alias is unavailable. The server administrator can read the generated VNC password in a trusted SSH terminal with `sudo cat /etc/aianywhere-botark-native/vnc-password`. Open this tunnel in PowerShell:

```powershell
ssh -N -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:15980:127.0.0.1:15980 xjpvps
```

Open [the private login desktop](http://127.0.0.1:15980/vnc.html?autoconnect=true&resize=scale) on that machine. Enter the independent VNC password into the noVNC prompt, then complete the Dot or Muse sign-in in BotArk. Select the desired account and conversation there. Press Ctrl+C in PowerShell to close the tunnel. Confirm the selected account appears in `/v1/assistants` and send a test from AI Anywhere.

The native API listens on loopback port 19473, VNC on loopback port 15900 and noVNC on loopback port 15980. The X server uses a local Unix socket. To stop this desktop while retaining its account data, run `systemctl disable --now aianywhere-botark-native.service`.

## Activate and recover the relay

Once the cloud account is connected and the native API reports its agent, apply the dedicated relay drop-in with `systemctl daemon-reload && systemctl restart aianywhere.service` during a release window. Verify that the relay is active and that a fresh message reaches the selected agent. To restore the previous relay routing, remove the two native environment settings from that dedicated drop-in, reload systemd, and restart the relay. The independent BotArk service and its account data can stay in place for diagnosis.

## xjpvps memory settings

On the 1 GiB Debian 12 host, `/etc/systemd/system/aianywhere-botark-native.service.d/20-capacity.conf` limits the native desktop to `MemoryHigh=180M`, `MemoryMax=320M` and `MemorySwapMax=512M`. A root-owned 0600 file at `/var/lib/aianywherebotark/swapfile` supplies 1 GiB of system swap through the independent `var-lib-aianywherebotark-swapfile.swap` systemd unit. Use `free -h`, `swapon --show`, and `systemctl show aianywhere-botark-native.service -p MemoryCurrent -p MemorySwapCurrent` to check usage after adding accounts.

For removal, stop the native desktop, compare the **used** swap against available RAM and leave sufficient headroom for the other services. When enough memory is available, run `systemctl disable --now var-lib-aianywherebotark-swapfile.swap`, and confirm the file is absent from `swapon --show` before removing the dedicated file and unit. Run `systemctl daemon-reload` after removing the unit. Recheck memory capacity before restarting the desktop.
