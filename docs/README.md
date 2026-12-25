# 📚 Documentation

NasNet Panel runs a Linux machine as a **router** or as a **VPN server**. Pick the part that matches your install.

## 🚀 Start here

- 🚀 [Getting started](./getting-started.md) ([فارسی](./getting-started.fa.md)): install, first login
- 📦 [Installation](./installation.md): the installer app, every option, Docker, offline, uninstall

## 📡 Router

- 📡 [Overview](./router/overview.md): the idea, port roles, first setup, keep or revert
- 🌐 [WAN ports and health](./router/wan.md): internet lines, health checks, failover
- 🏠 [Local network](./router/lan.md): LAN ports, DHCP, connected devices
- 🔎 [DNS](./router/dns.md): DNS servers, names at home, ad blocking
- 📶 [Wi-Fi](./router/wifi.md): access point, or Wi-Fi as an uplink
- 🔒 [Starlink Masking VPN Client](./router/vpn.md): WireGuard VPNs, their roles and failover
- 🔀 [Port forwards](./router/port-forwards.md): reach a device from outside

## ☁️ VPN server

- 🚪 [Inbounds](./vpn-server/inbounds.md): how users connect
- 🏷️ [Hosts and domains](./vpn-server/hosts-and-domains.md): the addresses in links, and certificates
- 🧭 [Outbounds and routing](./vpn-server/routing.md): where traffic leaves, rules, balancers, DNS
- 👥 [Users and subscriptions](./vpn-server/subscriptions.md): hand out access
- 🖥️ [Nodes](./vpn-server/nodes.md): add more servers
- 🚇 [Tunnels](./vpn-server/tunnels.md): SSH, MTProto and reverse tunnels
- 🤖 [Telegram bot](./vpn-server/telegram.md)

## 🛠️ Operate

- ⌨️ [The nasnet command](./operate/cli.md)
- 🔄 [Updates](./operate/updates.md)
- 💾 [Backup and restore](./operate/backup.md)
- 🔐 [Panel HTTPS](./operate/tls.md)
- 📊 [Monitoring](./operate/monitoring.md): alerts, access history, audit log, metrics
- 🩺 [Troubleshooting](./operate/troubleshooting.md)

## 📖 Reference

- ⚙️ [Configuration](./reference/configuration.md): `.env`, settings, ports
- 🏗️ [Architecture](./reference/architecture.md)
- 🧑‍💻 [Development](./development.md): build and run from source
- 🚢 [Releasing](./releases/README.md)

## How to read the signs

| Sign | Means |
|------|-------|
| ⚠️ | Can cost you data, access or uptime. Read before you act. |
| 💡 | A tip that saves time or avoids a common snag |
| 🟢 🟡 🔴 ⚪ | Working, needs attention or waiting, failing, off |
