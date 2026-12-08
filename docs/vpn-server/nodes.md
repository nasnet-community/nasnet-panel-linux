# 🖥️ Nodes

A node is a server whose Xray carries your users' traffic.

Every install has one **built-in node**. It runs inside the panel and needs no setup. The panel marks it with the **This router** badge. You can add more nodes: other Linux servers that run the NasNet agent, which the panel manages from one place.

Subscriptions are panel-wide. One subscription can have links on several nodes, and traffic on every node counts toward the same limit.

Nodes are on **Nodes** in the sidebar.

## Add a node

You need a Linux server (amd64 or arm64) and root access on it.

1. Click **Add node**.
2. Enter a **Name** and the **Node address** (an IP address or host name).
3. Choose **How the panel reaches it**:

   | Mode | Who connects | Open this port |
   |------|--------------|----------------|
   | Direct | The panel dials the node. Works when the panel is behind NAT. | The **Agent port** on the node, 9090 by default |
   | Reverse | The node dials the panel. Use it when the node is behind NAT. | The panel's port for reverse connections, 9091 by default |

4. Click **Add and deploy**. The **Deploy** dialog opens.
5. Run one of its commands on the node as root. It installs Xray and the agent.
6. Wait until the dialog shows **Connected**.

The dialog offers two ways to install:

- **One-line install**: a single command that downloads the script from the panel. It works once and expires after an hour. **New command** makes another. It is offered only when **Address for nodes** is an `https://` address (see below).
- **Paste script**: a self-contained script for a server that cannot reach the panel. Copy it as a one-liner or download `install.sh`. It carries the node's certificate and key, so ⚠️ keep it private.

> 💡 The script opens the agent port in `ufw` when ufw is active. Open it yourself in any other firewall, and in your provider's firewall.

### Settings a node depends on

Both are in **Settings**:

- **Address for nodes**: where nodes reach the panel. Empty uses the base URL. Set it when the base URL is a LAN address. One-line installs need `https://`. A self-signed panel certificate is fine, because the command pins it.
- **Reverse connections**: must be on for Reverse mode, with its **Port**. It takes effect after a panel restart.

## What gets installed on the node

| What | Where |
|------|-------|
| Agent | `/usr/local/bin/nasnet-agent`, service `nasnet-agent` |
| Agent config and certificates | `/etc/nasnet-agent/` |
| Xray | `/usr/local/bin/xray`, service `xray`. An Xray that is already installed is kept. |

On the node:

```bash
systemctl status nasnet-agent
journalctl -u nasnet-agent -f
```

## Node states

| State | Meaning |
|-------|---------|
| 🟢 Online | Connected and answering |
| ⚪ Never connected | Added, but the agent has not connected yet. Run the install command. |
| 🔴 Down | The panel lost it. The card says why and since when, and the panel keeps trying. |
| 🟡 In maintenance | You paused it. See [Maintenance](#maintenance-and-out-of-service). |

An online node can still show a problem line: **Xray not running**, **Config out of sync** (use **Push config**), **Agent update ready**, or high CPU, memory or disk.

## Everyday actions

On a node's page:

- **Restart Xray**, and under ⋮ **Stop Xray**, **Start Xray** and **Update geofiles…**.
- **Update agent** appears when the panel ships a newer agent. The built-in node updates with the panel.
- **Reinstall agent…** opens the Deploy dialog again.

On the Nodes page, **Select** several nodes to **Check connection**, **Push config**, **Update Xray**, **Update agent** or **Restart Xray** on all of them. Each node is handled on its own, so one failure does not stop the rest.

### Xray version

The gear next to the Xray version on a node's **Overview** opens the version list. The release this panel was tested with is marked **Tested**.

- Pick a release and confirm. Xray restarts, and connections may drop for a moment.
- The built-in node has **Follow the panel**: it runs the tested version and moves with each panel update. If you pick another version, it stays there until you choose **Follow the panel** again.
- An added node downloads the release from the panel, or from GitHub when that fails.

## Node settings

The **Settings** tab of a node:

| Section | What you can change |
|---------|---------------------|
| General | Name, address, country (the flag in users' apps), datacenter |
| Availability | **In service**, and the **Maintenance notice** |
| Connection | Connection mode, agent port, the node's SSH server and port |
| Logging | Xray log level, DNS logging, access-log capture |
| Monitoring | Starlink dish monitoring, which adds a **Starlink** tab |

Changes to how the panel reaches a node are made safely:

- **Agent port**: the node opens the new port beside the old one. The panel switches only once it connects there. Open the new port in your firewalls first.
- **Connection mode**: the agent restarts in the new mode. If the panel cannot reach it within a few minutes, it goes back by itself.
- **Address**: the panel switches only if the agent answers at the new address. Users' links use this address unless an inbound sets its own, so their apps need to refresh.

### Maintenance and out of service

- **Maintenance notice** shows a banner on users' subscription pages, with your own text if you enter one. Traffic is untouched.
- Turning **In service** off removes the node's users from Xray right away and takes its links out of their subscriptions. Xray keeps running, and turning it back on brings everyone back.

## Certificates between panel and nodes

The panel and each added node identify each other with certificates from the panel's own certificate authority. It is created with your first node. You manage it on **Certificates**.

- A node certificate lasts 12 months and is rotated automatically 30 days before it ends. Change that under **Settings** → **Agent certificates**.
- **Rotate** on a node's row does it now. The node stays up.
- **Strict mode** refuses revoked certificates and certificates that belong to another node. You can turn it on once every node shows as ready.
- **Revoke current certificate** cuts a node off in strict mode until you deploy it again. Rotating is usually what you want.

The built-in node has no certificate, so it is not listed.

## Delete a node

**Delete…** removes the node from the panel and uninstalls the agent from the server.

- A node that still has inbounds or accounts is not deleted. Choose **Migrate Accounts** to move them to another node first, or **Force Delete** to remove them with the node.
- Remove the node's outbound pools and [reverse tunnels](./tunnels.md#reverse-tunnels) first.
- The built-in node cannot be deleted.

## If something is wrong

| You see | Do this |
|---------|---------|
| The one-line install is greyed out | Set **Address for nodes** to an `https://` address, or use the paste script. |
| "Invalid or expired deployment token" | The command is over an hour old or was already used. Click **New command**. |
| The node stays on **Never connected** in Direct mode | Open the agent port in the node's firewall and at your provider. |
| The same in Reverse mode | Turn on **Reverse connections**, restart the panel, and check that the node can reach the address and port. |
| "The panel couldn't reach the node on port …" | A firewall blocks the new port. The node stays on the old one. |
| **Xray not running** | Open the node's **Logs** tab. Two inbounds on one port is a common cause. |
