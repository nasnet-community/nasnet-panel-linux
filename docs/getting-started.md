# 🚀 Getting started

**English** · [فارسی](./getting-started.fa.md)

One command installs NasNet Panel. It asks no questions, and at the end it shows you the panel's address and password.

First decide what the machine will be:

| | 📡 Router | ☁️ VPN server |
|---|--------|------------|
| What it does | Routes your home or office network: local network, Wi-Fi, several internet lines, and a VPN for everything that is not domestic | Runs Xray on a server and hands out subscriptions to users |
| Where it runs | A box on your own network | A VPS or dedicated server |
| System | Ubuntu 24.04 | Debian or Ubuntu |

Both need a 64-bit machine (amd64 or arm64), systemd, and root or sudo access.

## Install a router

> ⚠️ A router install takes over the machine's networking. Read [what changes on the machine](./router/overview.md#what-changes-on-the-machine) first if the box does anything else for you.

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install
```

## Install a VPN server

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install --vpn-server
```

To serve the panel on your own domain with a Let's Encrypt certificate, add the domain and an email address. The domain must already point at the server, and port 80 must be reachable from the internet:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install --domain panel.example.com --email you@example.com
```

## Running the command

- Run it as root, or as a user with sudo. **Don't put `sudo` in front.** The script asks for sudo when it needs it.
- Before anything changes, one screen shows the **panel address** and the **password**. Choose **Install** to go on.
- When it finishes it prints them again. They are also saved in `/usr/local/nasnet-panel/admin-credentials.env`.

The username is `admin`. The address looks like this:

| Role | Address |
|------|---------|
| Router | `https://<router address>:9761/<random path>` |
| VPN server | `https://<server address>:<random port>/<random path>` |

> 💡 On a VPN server, also open that port in your provider's firewall. The installer opens it only in `ufw` or `firewalld` on the server itself.

A router needs Ubuntu 24.04. On another system the installer stops before it changes anything and offers a VPN server instead. If you installed a router on a cloud server by mistake, it stops too and tells you to add `--vpn-server`.

## First login

Without a domain, the panel uses a certificate it made itself, so your browser warns on the first visit. The installer prints the certificate's SHA-256 fingerprint. Compare it with the one your browser shows, then continue.

Then:

- 📡 **Router**: open **Router** and follow [First setup](./router/overview.md#first-setup).
- ☁️ **VPN server**: add an [inbound](./vpn-server/inbounds.md), then create a [subscription](./vpn-server/subscriptions.md).

## Afterwards

Run `nasnet` on the machine for a menu: update, back up and restore, reset the admin password, view logs, uninstall. See [The nasnet command](./operate/cli.md).

```bash
nasnet config    # shows the panel address again
```

## If it fails

- The installer keeps your settings. Run the same command again to retry.
- Logs: `journalctl -u nasnet-panel -f`
- More in [Troubleshooting](./operate/troubleshooting.md). Other ways to install (Docker, offline, from source) are in [Installation](./installation.md).
