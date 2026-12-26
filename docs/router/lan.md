# 🏠 Local network

The **Local network** tab turns the box into the router for your devices. Ports you put on the LAN join one network. The box hands out addresses on it, answers DNS and sorts each connection to the right line. Nothing is installed on the devices.

It is on **Router** → **Local network**.

## Put ports on the LAN

Ports get their job on the **Ports** tab, not here:

- **LAN**: the port your switch or access point plugs into. Only one port holds it.
- **LAN member**: another socket on the same network, used instead of a switch.

Ethernet ports, VLANs, bonds and Wi-Fi radios (as an [access point](./wifi.md)) can be on the LAN. Tethered phones and cellular modems can only be uplinks.

## Turn it on

Open **Local network**, switch on **Serve the local network** and check the fields:

| Field | Default | Notes |
|-------|---------|-------|
| Address and prefix | `10.77.0.1/24` | The box's own address on the LAN. Avoid `192.168.1.0/24`: most ISP routers already use it. |
| First / Last address handed out | `10.77.0.100` to `10.77.0.200` | Addresses below the range stay free for devices you address by hand. |
| Lease length (hours) | 12 | |
| Close the box to unsolicited traffic | Off | See [Close the box](#close-the-box). |

Click **Review and apply**, then **Keep these settings** within 90 seconds. If you don't, the change reverts by itself. See [Keep or revert](./overview.md#keep-or-revert).

> 💡 Assign a domestic uplink on the **Ports** tab first. Until the box has an uplink it does not hand out addresses.

Once the LAN is on, the tab shows the connected devices, and the form moves behind the **Settings** button.

Some address ranges are refused, with the range named in the error: `100.64.0.0/10` and `192.168.100.0/24` (used by Starlink), loopback, link-local and multicast ranges, the management subnet, and any static address of an uplink.

## How traffic is sorted

Every connection from a LAN device is sorted by where it is going:

1. An address in the domestic list leaves by the domestic uplink.
2. An address that a `.ir` name resolved to leaves by the domestic uplink too.
3. Everything else goes through the [VPN](./vpn.md).

If no VPN tunnel is up, the traffic in step 3 is dropped. It never leaves through an uplink unprotected.

The sorting happens in the kernel, so restarting the panel does not interrupt browsing. The address list refreshes itself weekly. Domain and geosite routing rules apply to VPN clients only, not to LAN devices.

Step 2 needs a dnsmasq build with `--nftset`. The tab shows **Active** or **Unavailable** for it. Without it, step 1 still covers the traffic.

### DNS

Devices use the box as their resolver, also when they have another DNS server set.

- Names ending in `.ir` or `.ایران` are looked up through the domestic uplink, at that uplink's resolver.
- Every other name is looked up through the VPN tunnels, at the tunnel's own DNS server, or `1.1.1.1` when it has none.

Other servers, names for your own devices and ad blocking are on the [DNS](./dns.md) tab.

## Connected devices

The **Connected devices** card lists everything on the LAN and refreshes every 10 seconds.

| Column | Shows |
|--------|-------|
| Device | The name you gave it, else the name the device asked for, else its maker, else its MAC address |
| Address | Its IP address. A device you addressed by hand is listed too. |
| MAC address, Made by | The hardware address and who registered its prefix |
| Plugged into | The LAN port it is behind. Everything behind a switch shows that switch's port. |
| Last seen | When it last sent anything, or **Not connected** |

A device shows up as soon as it sends anything. One that leaves keeps showing as connected for about five minutes, which is how long the box remembers it.

Click the pencil to name a device. A name can be 63 characters, in any script, and an empty name removes it. Renaming is the only action: there is no block and no per-device routing.

A device with a randomized MAC address cannot be named. It gets a new address each time it joins, so the name would not stay attached. Turn off the private or random address option for this network on the device if you want to name it.

Only your names are stored. The list is rebuilt on each refresh and there is no history.

## Close the box

**Close the box to unsolicited traffic** drops anything arriving on an uplink that isn't the panel, a VPN inbound or a port forward. It is off by default, and turning it on asks you to type `CONFIRM`.

> ⚠️ **SSH on an uplink is not kept open for you.** If that is how you reach the box, first add a [port forward](./port-forwards.md) to `127.0.0.1` port 22.

Pings, the LAN side and the management port stay open.

## Limits

- IPv4 only.
- No fixed DHCP leases. Give a device an address below the handed-out range by hand instead.
- One LAN. [Added Wi-Fi networks](./wifi.md#more-networks) share it, except [guest networks](./wifi.md#guest-networks), which are kept apart.

## If something is wrong

| You see | Do this |
|---------|---------|
| "No dnsmasq service is installed…" | Install the `dnsmasq` package. `dnsmasq-base` alone is not enough. |
| "dnsmasq is installed but not running…" | Run `journalctl -u dnsmasq` on the box. |
| Devices get an address but foreign sites don't open | Check **Starlink Masking VPN Client** on the **WAN** tab. With no tunnel up, foreign traffic is dropped. |
| "Settle the change waiting above first." | Another change is waiting for **Keep these settings** or **Revert now**. |
