#!/bin/sh
set -eu
umask 077
export GNOME_KEYRING_CONTROL="$XDG_RUNTIME_DIR/keyring"
mkdir -p "$GNOME_KEYRING_CONTROL"
gnome-keyring-daemon --unlock --control-directory="$GNOME_KEYRING_CONTROL" < /etc/aianywhere-botark-native/keyring-password >/dev/null
gnome-keyring-daemon --start --components=secrets --control-directory="$GNOME_KEYRING_CONTROL" >/dev/null
openbox >/dev/null 2>&1 &
x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -listen 127.0.0.1 -no6 -rfbport 15900 -rfbauth /etc/aianywhere-botark-native/vnc-auth -forever -shared -noxdamage -quiet >/dev/null 2>&1 &
websockify --web=/usr/share/novnc 127.0.0.1:15980 127.0.0.1:15900 >/dev/null 2>&1 &
prefix=/opt/aianywhere-botark-native/current
exec "$prefix/electron/electron" "$prefix/app" --user-data-dir="$HOME/profile" --password-store=gnome-libsecret --ozone-platform=x11 --disable-gpu
