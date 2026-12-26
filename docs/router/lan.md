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
2. A private address outside your own network (`10.x`, `172.16.x` to `172.31.x`, `192.168.x`) leaves by the domestic uplink too. Internet providers and some domestic sites use them. The Starlink dish at `192.168.100.1` stays on its own line, and private addresses behind a VPN, such as its DNS server, stay in that VPN.
3. Everything else goes through the [VPN](./vpn.md).

If no VPN tunnel is up, the traffic in step 3 is dropped. It never leaves through an uplink unprotected.

The sorting happens in the kernel, so restarting the panel does not interrupt browsing. Domain and geosite routing rules apply to VPN clients only, not to LAN devices.

Only the address counts, not the name. A `.ir` site that is hosted abroad, at Cloudflare for example, opens through the VPN.

### Domestic addresses

The box downloads the list of Iranian addresses two minutes after its first start, and a new one every 7 days at 12:00 in its own time zone. If it was off at that time, it does so after the next start. The download goes through the VPN. It asks NasNet first, and GitHub when NasNet has no good list. When both fail, the old one stays and the box tries again every hour.

NasNet gets the box's NasNet ID with that request, the same one as for a [NasNet VPN](./vpn.md). A build from source has no such ID and only uses GitHub.

In Advanced mode the **Domestic addresses** card has two buttons:

- **Update now** downloads the list at once. The weekly time stays the same.
- **Add** puts an address or a range of your own on it, for a domestic site that refuses the VPN. It works as soon as you save, and a new list doesn't remove it.

When the weekly download keeps failing, the card says so.

> ⚠️ Traffic to an address you add is not protected by the VPN. Add only what you know is domestic.

An address inside your own network, a range wider than `/8`, and a range with a DNS server for foreign sites in it are refused.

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
