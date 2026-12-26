# 🌐 WAN ports and health

The **Ports** tab is where you tell the router which port is which, set how each internet line gets its address, and see whether each line works.

It is on **Router** → **Ports**. For the meaning of the roles, see [Port roles](./overview.md#port-roles).

## Assign a port

Pick a role in the port's **Role** column. A review opens, and the change follows [Keep or revert](./overview.md#keep-or-revert).

- Assigning a Domestic or Secondary role opens the line's settings first (below).
- A slot that another port holds is greyed out and names its holder.
- A port that is unplugged keeps its role for when it returns.
- At least one uplink must stay assigned.

The table also warns you about a port: a radio shared with another interface, a USB 2.0 adapter (about 280 Mbit/s at most), or a device with no permanent hardware address.

## Line settings

Click **Configure** on a line.

### IP address

| Choice | Fill in |
|--------|---------|
| Automatic (DHCP) | Nothing. The network supplies the address and gateway. |
| Static IPv4 | **IPv4 address**, **Prefix length** (1 to 32) and **Gateway** |

If your ISP's gateway is outside your subnet, as with a /32 address, tick **Gateway outside this subnet** under **Advanced addressing**.

Each line needs its own subnet. Two lines on overlapping subnets are refused, so give a backup line's modem a different range.

### DNS

- A **Domestic** line looks up domestic names. **Use router defaults** uses `217.218.127.127`. **Use custom servers** takes one or two of your own.
- A **Secondary** line has no DNS setting. Foreign names are looked up inside the VPN.
- DNS servers offered by the ISP are never used.
- The [DNS](./dns.md) tab can choose other servers for the devices at home.

### Apply

**Review changes** shows saved settings next to the new ones. After **Apply changes** your connection may pause. Reconnect and click **Keep settings** within 90 seconds.

> 💡 If you changed a static address, the panel itself may have moved. Use the **Open panel at the new address** link and keep the settings there. You may need to sign in again.

PPPoE, VLAN creation, IPv6 and MTU are not in the editor. A cellular line is not configured here either.

## Health

The **Uplink health** strip above the tabs tests every line each 5 seconds, in three steps:

| Step | Asks |
|------|------|
| Carrier | Is the cable or link up? |
| Gateway | Does the upstream router answer? |
| Internet | Do the check servers answer? |

| Verdict | Meaning |
|---------|---------|
| 🟢 online | All three pass |
| 🟡 degraded | Works, but slow or losing packets. The line stays in use. |
| 🔴 no internet | The gateway answers, the check servers don't |
| 🔴 no gateway | The upstream router does not answer |
| 🔴 no carrier | No cable or link |
| ⚪ waiting | Not tested yet |

A line is not dropped on one bad test. It takes a few failures in a row to go down, and a run of passes plus a short settling time to come back, so a flapping line does not bounce your traffic.

**Details** on a line shows its last 15 minutes, addresses, data used and recent events.

### Check servers

**Checks** sets which servers a line is tested against: up to four, each a TCP connection or a DNS lookup, by numeric IPv4 address. You can set them for all Domestic lines, all Secondary lines, or one line.

Defaults are two DNS servers for Domestic lines (`217.218.155.155`, `178.22.122.100`) and `1.1.1.1` and `8.8.8.8` on port 443 for Secondary lines.

Under **Advanced** you set when a line counts as slow: the share of failed checks, and the answer time (300 ms for Domestic, 800 ms for Secondary by default).

### Force a line

Each line has **auto**, **force up** and **force down**. Forcing overrides the tests until you set it back to **auto**. Use **force down** to take a line out while you work on it.

## Failover

**When a Domestic line fails**, its traffic moves to:

1. the next working Domestic line, in slot order,
2. otherwise the VPN, unless you [turned that off](./overview.md#when-the-domestic-line-is-down),
3. otherwise nowhere, until a line returns.

The strip shows what a line is riding meanwhile, and traffic moves back by itself once the line passes its tests again.

**When a Secondary line fails**, its VPN tunnels move to another working Secondary line, unless you pinned a tunnel to that line ([VPN](./vpn.md#pin-a-vpn-to-a-line)).

**When a VPN fails**, the next one takes over by its role. See [failover between VPNs](./vpn.md#failover).

## Starlink Masking VPN Client

The VPNs live on this page too, under the lines: [Starlink Masking VPN Client](./vpn.md).

## Starlink

- Put the dish in bypass mode. The panel warns when a line gets an address in `100.64.0.0/10`.
- `192.168.100.0/24` is kept for the dish, so it cannot be your local network.
