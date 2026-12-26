# 📡 Router

Installed as a router, NasNet Panel makes a Linux box the router of your home or office. It takes over the box's networking, serves your devices on a local network, and sends each connection out through the right internet line.

This page explains the idea and the first setup. The other pages cover one tab each:

- 🌐 [WAN ports and health](./wan.md)
- 🏠 [Local network](./lan.md)
- 🔎 [DNS](./dns.md)
- 📶 [Wi-Fi](./wifi.md)
- 🔒 [Starlink Masking VPN Client](./vpn.md)
- 🔀 [Port forwards](./port-forwards.md)

## The idea

The router works with two kinds of internet line:

- A **Domestic** line carries traffic to domestic destinations, directly.
- A **Secondary** line carries only VPN tunnels. Everything that is not domestic goes through those tunnels.

"Domestic" means Iran: a list of Iranian address ranges. It updates itself every week. Names ending in `.ir` are looked up over the Domestic line, but the address decides where a site goes.

The Secondary line never carries your traffic in the open. With no VPN connected, traffic for foreign destinations is dropped, not sent unprotected. This cannot be switched off.

## Port roles

Every network port gets one role on **Router** → **Ports**:

| Role | For | How many |
|------|-----|----------|
| Domestic 1 to 4 | Lines for domestic traffic. 2 to 4 are backups, used in order when the ones before fail. | One port each |
| Secondary 1 to 4 | Lines that carry the VPN tunnels | One port each |
| LAN | The port your switch or access point plugs into | One |
| LAN member | More sockets on the same local network | Any number |
| Management | A spare port that always reaches the panel, at `192.168.99.1` | One |

A phone tether or cellular modem can only be an uplink. A Wi-Fi radio can be an uplink or serve the local network ([Wi-Fi](./wifi.md)).

## What you need

- **Ubuntu 24.04**, on the machine itself. The router does not run in a container.
- Three network ports for the full setup: a Domestic line, a Secondary line and a LAN port. A USB Ethernet or Wi-Fi adapter counts.
- A WireGuard VPN to connect through.

With only two ports you choose: two lines and no local network, or one line and a local network. Everything is IPv4 only.

## First setup

1. Install the panel ([Getting started](../getting-started.md)) and open the address the installer prints.
2. Open **Router** → **Ports**. Give the port your ISP plugs into **Domestic 1**, your other line **Secondary 1**, and the port for your devices **LAN**.
3. Each change shows a review first. Click **Apply**, then **Keep these settings** (see below).
4. Open **Local network** and switch it on ([Local network](./lan.md)).
5. On **WAN**, under **Starlink Masking VPN Client**, add your WireGuard VPN ([VPN](./vpn.md)).

Until step 2 is done the page shows **Finish setup**, and the box's networking is left as it was.

## Keep or revert

A wrong network setting can cut you off from the box, so every network change works the same way:

1. You see a **review** of what will change before anything is applied.
2. After **Apply** you have **90 seconds** to click **Keep these settings**.
3. If you don't, the box puts the previous settings back by itself.

> 💡 **Lost access after a change? Do nothing.** Within about two minutes the box is back where it was. The revert is done by a separate timer, not the panel, so it works even when the panel is stuck or unreachable.

Only one change can wait at a time. A bar at the top of the Router page shows the countdown, with **Keep these settings** and **Revert now**.

Some changes are riskier and ask you to type `CONFIRM` first, such as running with no local network or [closing the box](./lan.md#close-the-box) to the internet.

Port forwards, VPN order and health-check settings apply at once, without the countdown.

## What changes on the machine

> ⚠️ **Know this before you install on a box you rely on.** The router takes over its networking:

- The installer adds `nftables`, `dnsmasq`, `hostapd`, `iw`, `iwd`, `ethtool` and `conntrack`, and stops the `dnsmasq`, `hostapd` and `iwd` services so the panel can run them.
- Your first network change hands networking to the panel: netplan files move to `/etc/netplan.disabled`, cloud-init networking is turned off and NetworkManager is masked.
- IPv6 is turned off.

## Traffic flow

**Router** → **Traffic Flow** draws how traffic moves through the box right now, and answers "where would this go?".

- **Trace**: enter an IP address or a name and pick a source. The answer is one of: delivered through the VPN, delivered over the domestic uplink, or dropped.
- A strip at the top says whether the kernel matches the configuration, and names what differs when it does not.
- **Live connections** lists the 50 busiest connections and which way each one went.
- **Export** downloads a bundle for debugging.

## When the domestic line is down

By default, domestic traffic uses the VPN while every domestic line is down. Sites then see a foreign address. If your domestic services refuse foreign addresses, turn off **Settings** → **Router** → **Failover** → **Domestic over the VPN**. Domestic traffic then waits for the line to return.
