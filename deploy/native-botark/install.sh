#!/bin/bash
set -euo pipefail
[[ $(id -u) == 0 && $(uname -m) == x86_64 ]] || { echo 'Requires root on Linux x86_64' >&2; exit 1; }
cd -- "$(dirname -- "$0")"
base=/opt/aianywhere-botark-native
etc=/etc/aianywhere-botark-native
user=aianywhere-botark
for tool in xvfb-run x11vnc websockify tigervncpasswd gnome-keyring-daemon openbox xauth dbus-run-session unzip openssl; do
  command -v "$tool" >/dev/null || { echo "Missing $tool (install the Ubuntu dependencies first)" >&2; exit 1; }
done
test -r /usr/share/novnc/vnc.html
echo 'e1d077c7a087d7e344350ea0c5cd2b7dc5af3d9bf7979474f38e0fc1a560b875  electron.zip' | sha256sum -c -
release_id=$(sha256sum app.tar.gz electron.zip session.sh | sha256sum | cut -c1-20)
release=$base/releases/$release_id
if systemctl is-active --quiet aianywhere-botark-native.service && [[ $(readlink -f "$base/current") != "$release" ]]; then
  echo 'A native BotArk session is active. Schedule a restart before replacing its release.' >&2
  exit 1
fi
install -d -m 0755 "$base/releases"
if [[ ! -d $release ]]; then
  stage=$(mktemp -d "$base/releases/.new-XXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  mkdir -p "$stage/electron" "$stage/app"
  unzip -q electron.zip -d "$stage/electron"
  tar --no-same-owner -xzf app.tar.gz -C "$stage/app"
  install -m 0755 session.sh "$stage/session.sh"
  chmod -R a+rX,go-w "$stage/app" "$stage/electron"
  chmod 0755 "$stage" "$stage/electron/electron"
  missing=$(ldd "$stage/electron/electron" | awk '/not found/{print $1}')
  [[ -z $missing ]] || { echo "Missing Electron shared libraries: $missing" >&2; exit 1; }
  mv -- "$stage" "$release"
  trap - EXIT
fi
if ! id "$user" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/aianywhere-botark-native --shell /usr/sbin/nologin "$user"
fi
install -d -m 0750 -o root -g "$user" "$etc"
umask 077
if [[ ! -s $etc/token ]]; then openssl rand -hex 32 > "$etc/token"; fi
if [[ ! -s $etc/keyring-password ]]; then openssl rand -hex 32 | tr -d '\n' > "$etc/keyring-password"; fi
if [[ ! -s $etc/vnc-password ]]; then openssl rand -base64 12 | cut -c1-8 > "$etc/vnc-password"; fi
tigervncpasswd -f < "$etc/vnc-password" > "$etc/vnc-auth"
chown "root:$user" "$etc/token" "$etc/keyring-password" "$etc/vnc-auth"
chmod 0640 "$etc/token" "$etc/keyring-password" "$etc/vnc-auth"
chmod 0600 "$etc/vnc-password"
if [[ -f /proc/sys/kernel/apparmor_restrict_unprivileged_userns && $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns) == 1 ]]; then
  profile=/etc/apparmor.d/aianywhere-botark-native
  cat > "$profile" <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>
profile aianywhere-botark-native /opt/aianywhere-botark-native/releases/*/electron/electron flags=(unconfined) {
  userns,
}
PROFILE
  chmod 0644 "$profile"
  apparmor_parser -r "$profile"
fi
ln -sfnT -- "$release" "$base/current"
install -m 0644 aianywhere-botark-native.service /etc/systemd/system/aianywhere-botark-native.service
systemctl daemon-reload
systemctl enable --now aianywhere-botark-native.service
