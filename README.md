# NasNet Panel

**English** · [فارسی](./README.fa.md)

NasNet Panel turns a Linux machine into a router or a VPN server, and gives you a web panel to run it.

![NasNet Panel dashboard](docs/assets/panel-dashboard.png)

## 🚀 Install

One command. It asks no questions, and shows you the panel's address and password before it changes anything.

📡 **A router**, on a box in your own network (Ubuntu 24.04):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install
```

Rather not type commands? The [installer app](docs/installation.md#from-your-computer) for macOS, Windows and Linux sets up the router from your computer.

☁️ **A VPN server**, on a VPS (Debian or Ubuntu):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install --vpn-server
```

> 💡 Run it as root or as a user with sudo, without `sudo` in front.

[Getting started](docs/getting-started.md) walks through the rest, and [Installation](docs/installation.md) covers domains, Docker and offline installs.

## ✨ What it does

### 📡 As a router

- 🌐 Takes several internet lines, checks each one every few seconds, and fails over when one goes down.
- 🔒 Sends domestic traffic out through your domestic line, and everything else through a WireGuard VPN. If the VPN is down, that traffic waits. It never leaves in the open.
- 🏠 Runs your local network: addresses, DNS, and a list of connected devices.
- 📶 Serves Wi-Fi as an access point, or uses Wi-Fi as an internet line.
- 🔀 Forwards ports to devices on your network.
- ⏪ Undoes any network change you do not confirm within 90 seconds, so a mistake cannot lock you out.

Start with the [router overview](docs/router/overview.md).

### ☁️ As a VPN server

- 🚪 Runs Xray with VLESS, VMess, Trojan, Shadowsocks, Hysteria2 and WireGuard inbounds, over TLS or REALITY, from ready-made templates.
- 👥 Hands out subscriptions with a data limit and an end date. Each customer gets one link, and a page to follow their usage.
- 🖥️ Manages many servers from one panel. Add a node with one command.
- 🧭 Routes traffic with rules, balancers and subscription pools.
- 🚇 Offers SSH and MTProto tunnels beside Xray.
- 🤖 Comes with an optional Telegram bot for customers and admins.

Start with [inbounds](docs/vpn-server/inbounds.md) and [subscriptions](docs/vpn-server/subscriptions.md).

### 🧰 In both roles

- 🔄 Updates itself, and goes back to the old version if the new one is not healthy.
- 💾 Backs up its database, on a schedule and encrypted to Telegram if you like.
- 🔔 Alerts you on Telegram, Discord or a webhook.
- 📊 Keeps an audit log, and can serve Prometheus metrics.

> 💡 After the install, run `nasnet` on the machine for updates, backups, logs and a password reset.

## 📚 Documentation

- 🚀 [Getting started](docs/getting-started.md) ([فارسی](docs/getting-started.fa.md))
- 📡 [Router](docs/router/overview.md)
- ☁️ [VPN server](docs/vpn-server/inbounds.md)
- 🛠️ [Updates](docs/operate/updates.md), [backups](docs/operate/backup.md), [HTTPS](docs/operate/tls.md) and [monitoring](docs/operate/monitoring.md)
- 🩺 [Troubleshooting](docs/operate/troubleshooting.md)
- ⚙️ [Configuration reference](docs/reference/configuration.md)

The full list is in [docs/](docs/README.md).

## 🧑‍💻 Development

Go, React, and a bash installer. See [Development](docs/development.md) to build and run from source, and [Architecture](docs/reference/architecture.md) for a map of the code.

## 📄 License

[AGPL-3.0](./LICENSE)
