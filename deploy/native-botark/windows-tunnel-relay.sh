#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
user=aianywhere-botark-windows
base=/var/lib/$user
etc=/etc/aianywhere-botark-relay
read -r type pubkey comment
read -r token
[[ $type == ssh-ed25519 && $pubkey =~ ^[A-Za-z0-9+/=]+$ && $comment == "$user" ]]
[[ $token =~ ^[0-9a-f]{64}$ ]]
printf '%s %s\n' "$type" "$pubkey" | ssh-keygen -lf - >/dev/null
install -d -o root -g root -m 0700 "$etc"
if [[ -e $etc/windows-token ]] && [[ $(cat "$etc/windows-token") != "$token" ]]; then
  echo 'Existing Windows token differs; use the original local host token' >&2
  exit 1
fi
if ! id "$user" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$base" --no-create-home --shell /usr/sbin/nologin "$user"
fi
[[ $(getent passwd "$user" | cut -d: -f6-7) == "$base:/usr/sbin/nologin" ]]
install -d -m 0755 -o root -g root "$base" "$base/.ssh"
tmp=$(mktemp -d)
trap 'rm -r -- "$tmp"' EXIT
printf 'restrict,port-forwarding,permitlisten="127.0.0.1:19474" %s %s %s\n' "$type" "$pubkey" "$comment" > "$tmp/key"
if [[ -e $base/.ssh/authorized_keys ]] && ! cmp -s "$tmp/key" "$base/.ssh/authorized_keys"; then
  echo 'Existing SSH identity differs; use the original dedicated Windows key' >&2
  exit 1
fi
cat >"$tmp/config" <<EOF
Match User $user
    AuthenticationMethods publickey
    PasswordAuthentication no
    AllowTcpForwarding remote
    PermitListen 127.0.0.1:19474
    PermitOpen none
    GatewayPorts no
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    MaxSessions 0
Match all
EOF
target=/etc/ssh/sshd_config.d/42-aianywhere-botark-windows.conf
if [[ -e $target ]] && ! cmp -s "$tmp/config" "$target"; then
  echo 'Inspect existing Windows tunnel sshd configuration before replacing it' >&2
  exit 1
fi
if [[ ! -e $target ]]; then
  install -m 0644 "$tmp/config" "$target"
  if ! /usr/sbin/sshd -t; then rm -- "$target"; exit 1; fi
fi
effective=$(/usr/sbin/sshd -T -C "user=$user,host=localhost,addr=127.0.0.1")
for rule in 'allowtcpforwarding remote' 'permitlisten 127.0.0.1:19474' 'permitopen none' 'maxsessions 0' 'gatewayports no'; do
  grep -Fqx "$rule" <<< "$effective" || { echo "Unexpected effective sshd rule: $rule" >&2; exit 1; }
done
# Install only the public key in the SSH account, never the API credential.
install -o root -g root -m 0644 "$tmp/key" "$base/.ssh/authorized_keys"
printf '%s\n' "$token" > "$tmp/token"
install -o root -g root -m 0600 "$tmp/token" "$etc/windows-token"
systemctl reload ssh
echo 'Configured the restricted Windows host tunnel'
