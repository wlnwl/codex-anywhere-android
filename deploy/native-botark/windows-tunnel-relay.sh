#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
user=aianywhere-botark-windows
base=/var/lib/$user
etc=/etc/aianywhere-botark-relay
case "${1:-}" in
  '') transit=false ;;
  --transit) transit=true ;;
  *) echo 'Usage: windows-tunnel-relay.sh [--transit]' >&2; exit 2 ;;
esac
read -r type pubkey comment
[[ $type == ssh-ed25519 && $pubkey =~ ^[A-Za-z0-9+/=]+$ && $comment == "$user" ]]
printf '%s %s\n' "$type" "$pubkey" | ssh-keygen -lf - >/dev/null
if [[ $transit == false ]]; then
  read -r token
  [[ $token =~ ^[0-9a-f]{64}$ ]]
  install -d -o root -g root -m 0700 "$etc"
  if [[ -e $etc/windows-token ]] && [[ $(cat "$etc/windows-token") != "$token" ]]; then
    echo 'Existing Windows token differs; use the original local host token' >&2
    exit 1
  fi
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
    ClientAliveInterval 20
    ClientAliveCountMax 3
Match all
EOF
target=/etc/ssh/sshd_config.d/42-aianywhere-botark-windows.conf
match="user=$user,host=localhost,addr=127.0.0.1"
rules=('allowtcpforwarding remote' 'permitlisten 127.0.0.1:19474' 'permitopen none' 'maxsessions 0' 'gatewayports no' 'clientaliveinterval 20' 'clientalivecountmax 3')
verify_rules() {
  local rule
  for rule in "${rules[@]}"; do grep -Fqx "$rule" <<< "$1" || { echo "Unexpected effective sshd rule: $rule" >&2; return 1; }; done
}
/usr/sbin/sshd -t -f "$tmp/config"
verify_rules "$(/usr/sbin/sshd -T -f "$tmp/config" -C "$match")"
if [[ -e $target ]] && ! cmp -s "$tmp/config" "$target"; then
  # Upgrade only the exact previously deployed version without server-side keepalives.
  sed '/^    ClientAlive/d' "$tmp/config" > "$tmp/previous"
  cmp -s "$tmp/previous" "$target" || { echo 'Inspect existing Windows tunnel sshd configuration before replacing it' >&2; exit 1; }
fi
/usr/sbin/sshd -T -C user=root,host=localhost,addr=127.0.0.1 > "$tmp/other-before"
if [[ -e $target ]]; then cp -- "$target" "$tmp/backup"; fi
install -m 0644 "$tmp/config" "$target"
if ! /usr/sbin/sshd -t ||
   ! verify_rules "$(/usr/sbin/sshd -T -C "$match")" ||
   ! /usr/sbin/sshd -T -C user=root,host=localhost,addr=127.0.0.1 > "$tmp/other-after" ||
   ! cmp -s "$tmp/other-before" "$tmp/other-after"; then
  if [[ -f $tmp/backup ]]; then install -m 0644 "$tmp/backup" "$target"; else rm -- "$target"; fi
  echo 'SSH configuration verification failed; restored previous file' >&2
  exit 1
fi
# Install only the public key in the SSH account, never the API credential.
install -o root -g root -m 0644 "$tmp/key" "$base/.ssh/authorized_keys"
if [[ $transit == false && ! -e $etc/windows-token ]]; then
  printf '%s\n' "$token" > "$tmp/token"
  install -o root -g root -m 0600 "$tmp/token" "$etc/windows-token"
fi
systemctl reload ssh
echo 'Configured the restricted Windows host tunnel'
