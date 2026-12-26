<div align="center">

<img src="docs/assets/readme/logo.png" alt="NasNet Panel" width="160" />

# NasNet Panel

**A web panel that turns a Linux machine into a router or a VPN server.**<br />
Go API + React web panel in a single program, installed with one command on a box at home or on a VPS.

[![CI](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/ci.yml/badge.svg)](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/ci.yml)
[![Release](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/release.yml/badge.svg)](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/release.yml)
[![Latest Release](https://img.shields.io/github/v/release/nasnet-community/nasnet-panel-linux?display_name=tag&sort=semver)](https://github.com/nasnet-community/nasnet-panel-linux/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Go](https://img.shields.io/badge/Go-1.27%2B-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![Router: Ubuntu 24.04](https://img.shields.io/badge/Router-Ubuntu%2024.04-E95420?logo=ubuntu&logoColor=white)](docs/installation.md)
[![VPN server: Debian or Ubuntu](https://img.shields.io/badge/VPN%20server-Debian%20%7C%20Ubuntu-A81D33?logo=debian&logoColor=white)](docs/installation.md)
[![Architectures](https://img.shields.io/badge/arch-amd64%20%7C%20arm64-2496ED)](https://github.com/nasnet-community/nasnet-panel-linux/releases)

English - [فارسی](README.fa.md)

[Website](https://www.joinnasnet.com) - [Features](#features) - [Screenshots](#screenshots) - [Install](#install) - [Documentation](#documentation) - [Development](#development) - [License](#license)

</div>

---

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/dashboard-dark.webp" />
  <img src="docs/assets/readme/dashboard-light.webp" alt="The NasNet Panel dashboard of a router" width="100%" />
</picture>

<a id="install"></a>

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

<a id="features"></a>

## ✨ What it does

<a id="screenshots"></a>

<table>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/setup-dark.webp" />
  <img src="docs/assets/readme/setup-light.webp" alt="The first screen of the setup wizard" width="100%" />
</picture>
<p align="center"><b>Setup</b><br />A wizard sets up the machine, step by step.</p>
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/devices-dark.webp" />
  <img src="docs/assets/readme/devices-light.webp" alt="The LAN page with the devices on the network" width="100%" />
</picture>
<p align="center"><b>Devices</b><br />Who is on your local network.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/wifi-dark.webp" />
  <img src="docs/assets/readme/wifi-light.webp" alt="The Wi-Fi page" width="100%" />
</picture>
<p align="center"><b>Wi-Fi</b><br />Your own Wi-Fi network, or Wi-Fi as an internet line.</p>
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/server-dark.webp" />
  <img src="docs/assets/readme/server-light.webp" alt="The dashboard of a VPN server with people on it" width="100%" />
</picture>
<p align="center"><b>VPN server</b><br />People and their usage on a rented server.</p>
</td>
</tr>
</table>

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

<a id="documentation"></a>

## 📚 Documentation

- 🚀 [Getting started](docs/getting-started.md) ([فارسی](docs/getting-started.fa.md))
- 📡 [Router](docs/router/overview.md)
- ☁️ [VPN server](docs/vpn-server/inbounds.md)
- 🛠️ [Updates](docs/operate/updates.md), [backups](docs/operate/backup.md), [HTTPS](docs/operate/tls.md) and [monitoring](docs/operate/monitoring.md)
- 🩺 [Troubleshooting](docs/operate/troubleshooting.md)
- ⚙️ [Configuration reference](docs/reference/configuration.md)

The full list is in [docs/](docs/README.md).

<a id="development"></a>

## 🧑‍💻 Development

Go, React, and a bash installer. See [Development](docs/development.md) to build and run from source, and [Architecture](docs/reference/architecture.md) for a map of the code.

<a id="license"></a>

## 📄 License

[AGPL-3.0](./LICENSE)
