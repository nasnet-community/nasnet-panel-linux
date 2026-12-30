# 🏗️ Architecture

A short map of how NasNet Panel is put together, for people who run it and want to know what is on the machine, and for people who work on the code.

## One program

The panel is one Go program, `nasnet-panel`. It contains:

- the web panel (a React app, built into the binary),
- the REST API the web panel talks to,
- the Telegram bot, when enabled,
- a built-in node: the panel starts and manages Xray on its own machine,
- on a router, the code that manages the machine's network.

It keeps everything in one database, SQLite or PostgreSQL. Tables are created and updated when the panel starts.

## Two roles

The same program runs in both roles. The installer sets the role in the systemd service.

| | VPN server | Router |
|---|-----------|--------|
| Runs as | `nasnet-panel.service`, as root | The same, with network capabilities |
| Starts | Xray | Xray |
| Also manages | | Network interfaces, firewall, DHCP and DNS, Wi-Fi, WireGuard |
| Extra unit | | `nasnet-netrollback.timer`, which reverts network changes you did not keep |

On a router the panel does not replace the system's network tools. It writes their configuration and restarts them:

| Job | Tool |
|-----|------|
| Addresses and routes | systemd-networkd |
| Firewall, NAT and traffic sorting | nftables |
| DHCP and DNS for the local network | dnsmasq |
| Wi-Fi access point | hostapd |
| Wi-Fi as an uplink | iwd |
| VPN | WireGuard in the kernel |

See [Router overview](../router/overview.md) for what this means in practice.

## Nodes

A node is a server that runs Xray for your users. The panel's own machine is the built-in node. Others run a small program, `nasnet-agent`, which starts Xray and takes orders from the panel.

```
                 ┌──────────────────────────┐
  browser  ───►  │  nasnet-panel            │
  Telegram ───►  │  API · web panel · bot   │
                 │  built-in node ─► Xray   │
                 └───────┬──────────▲───────┘
                 Direct  │          │  Reverse
               port 9090 ▼          │  port 9091
                 ┌──────────────┐  ┌┴─────────────┐
                 │ nasnet-agent │  │ nasnet-agent │
                 │   ─► Xray    │  │   ─► Xray    │
                 └──────────────┘  └──────────────┘
```

- **Direct**: the panel connects to the node.
- **Reverse**: the node connects to the panel. This works for nodes behind NAT.

Both use gRPC with certificates on both sides. The panel is its own certificate authority for this. There is no unencrypted mode.

For each node, the panel builds a complete Xray configuration from the database and sends it. The node tests it before using it, so a bad configuration is refused and the old one stays. See [Nodes](../vpn-server/nodes.md).

## Background work

| Every | Work |
|-------|------|
| 5 seconds | Collect traffic from nodes. On a router, check each uplink. |
| 30 seconds | Expire subscriptions by date and by data, send notices |
| 60 seconds | Reconcile nodes and users, renew certificates |
| 6 hours | Clean up old history, check for a panel update |

Alerts, scheduled backups and node installs run from the same scheduler.

## Web addresses

| Path | What |
|------|------|
| `<panel path>/` | The web panel |
| `<panel path>/api/v1/…` | The API |
| `/sub/<key>` | Subscription links and the customer's page |
| `/health`, `/health/ready` | Health checks |
| `/metrics` | Prometheus metrics, when enabled |

Subscription links, health checks and metrics sit outside the panel path on purpose, so customers and monitoring never need to know it.

The web panel receives live updates from the API over a server-sent event stream.

## The code

| Folder | What |
|--------|------|
| `cmd/` | Entry points: the panel's commands, `cmd/node-agent` (the agent) |
| `internal/` | Features, one folder each: `subscription`, `node`, `network` (router), `update`, `setting`, … |
| `pkg/` | Shared libraries: Xray configuration, nftables, scheduler, database |
| `transport/` | The HTTP server and the Telegram bot |
| `config/` | Reading and checking `.env` |
| `proto/` | The gRPC definitions between panel and agent |
| `web-panel/` | The React app |
| `nasnet-tool.sh` | The installer and the `nasnet` command |
| `graphical-installer/` | The installer app for macOS, Windows and Linux, a Go module of its own. It runs `nasnet-tool.sh` over SSH. |

Each feature in `internal/` has the same layers: `delivery` (HTTP or Telegram handlers) → `usecase` (the logic) → `repository` (the database) → `domain` (the types).

`cmd/remote-nodes` and `cmd/remote-nodes-bridge` are a separate plugin for MikroTik routers. They are built and released on their own and are not part of the panel. When NASNET Panel passes `NASNET_PANEL_URL` and `NASNET_PANEL_TOKEN` to the container, the plugin sends the panel a notification when the domestic link or the VPN is down, or when a node can't be reached, has no tunnel or keeps crashing. Without either variable it sends nothing.
