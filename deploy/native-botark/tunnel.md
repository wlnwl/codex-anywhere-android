# Run the relay and BotArk on separate Linux hosts

The relay listens on `127.0.0.1:19473` and forwards requests over SSH to `127.0.0.1:19473` on the BotArk host. The relay's systemd service reconnects after a network interruption or reboot. Both machines need OpenSSH. The host installer expects Debian or Ubuntu with an active `ssh.service` and `/etc/ssh/sshd_config.d/*.conf` included by sshd.

1. Copy `tunnel.sh` to a private directory such as `/root/botark-deploy` on each machine using your existing trusted administrator SSH connection. Run the following command as root **on the relay**. It generates a dedicated private key locally and writes only its public counterpart to the specified file.

   ```sh
   bash /root/botark-deploy/tunnel.sh relay-key > /root/botark-deploy/relay-tunnel.pub
   ```

2. Copy `relay-tunnel.pub` to the BotArk host with authenticated SSH. As root **on the BotArk host**, run the following command. It verifies the effective SSH policy before installing the authorized key. The service user can open a TCP channel only to the native HTTP listener. SSH denies command sessions, remote listeners and Unix socket forwarding.

   ```sh
   bash /root/botark-deploy/tunnel.sh host < /root/botark-deploy/relay-tunnel.pub
   ```

3. Prepare `native-host.known_hosts` using the existing trusted Ed25519 host key for the BotArk machine. Give it a single line containing the IPv4 address, `ssh-ed25519`, and the base64 public host key. Verify its fingerprint against your trusted record with `ssh-keygen -lf native-host.known_hosts`. Copy it to the relay and start the tunnel as root **on the relay**.

   ```sh
   bash /root/botark-deploy/tunnel.sh relay-start < /root/botark-deploy/native-host.known_hosts
   systemctl is-enabled aianywhere-botark-tunnel.service
   systemctl is-active aianywhere-botark-tunnel.service
   ss -ltn 'sport = :19473'
   ```

4. Use an authenticated administrator SSH/SFTP session to transfer the native host's `/etc/aianywhere-botark-native/token` to `/etc/aianywhere-botark-relay/token` on the relay. Set the destination directory to `root:root` mode `0700` and the file to `root:root` mode `0600`. The production relay runs as root. Verify the connection on the relay by printing only the directory readiness and assistant count.

   ```sh
   { printf 'Authorization: Bearer '; cat /etc/aianywhere-botark-relay/token; } |
     curl -fsS --noproxy '*' -H @- http://127.0.0.1:19473/v1/assistants |
     python3 -c 'import json,sys; d=json.load(sys.stdin); print("Ready:",d["ready"],"Assistants:",len(d["bots"]))'
   ```

5. Once this succeeds, use the [native deployment procedure](README.md) to configure the relay. Set `BRIDGE_BOTARK_NATIVE_URL=http://127.0.0.1:19473` and `BRIDGE_BOTARK_NATIVE_TOKEN_FILE=/etc/aianywhere-botark-relay/token`. To take the tunnel offline, run `systemctl disable --now aianywhere-botark-tunnel.service` on the relay after switching its routing.

## Route Windows through the BotArk host

When the Windows tunnel terminates on the BotArk host at `127.0.0.1:19474`, use the same installer for the relay's second connection. Set `BOTARK_TUNNEL_TARGET=windows` for **all three invocations** in steps 1–3. Keep the generated public key for this installation in a separate file. This selects the dedicated `aianywhere-win-hop` accounts and `aianywhere-win-hop.service`. The service connects the relay's `127.0.0.1:19475` to the intermediate host's `127.0.0.1:19474`.

On the relay, check the Windows endpoint using its existing Windows token. The intermediate host carries the SSH connection and needs only the public key for each SSH account.

```sh
systemctl is-enabled aianywhere-win-hop.service
systemctl is-active aianywhere-win-hop.service
ss -ltn 'sport = :19475'
{ printf 'Authorization: Bearer '; cat /etc/aianywhere-botark-relay/windows-token; } |
  curl -fsS --max-time 15 --noproxy '*' -H @- http://127.0.0.1:19475/v1/assistants |
  python3 -c 'import json,sys; d=json.load(sys.stdin); print("Ready:", d["ready"], "Assistants:", len(d["bots"]))'
```

Set the relay's `BRIDGE_BOTARK_WINDOWS_NATIVE_URL=http://127.0.0.1:19475` and `BRIDGE_BOTARK_WINDOWS_NATIVE_TOKEN_FILE=/etc/aianywhere-botark-relay/windows-token` after the Windows directory reports ready. Use `aianywhere-win-hop.service` when checking or stopping this route.
