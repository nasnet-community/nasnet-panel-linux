# 📶 Wi-Fi

A Wi-Fi radio does one of two jobs:

- **Access point**: it serves your own network, bridged into the [local network](./lan.md).
- **Uplink**: it joins someone else's network and uses it as an internet line.

A radio never does both at once. For both you need two radios, for example a USB Wi-Fi adapter next to the built-in one.

The job follows the role you give the radio on **Router** → **Ports**: **LAN** or **LAN member** makes it an access point, an uplink slot makes it an uplink. The settings are on **Router** → **Wi-Fi**, one card per radio.

## The home Wi-Fi

You need the local network turned on, and a radio that supports access point mode. The setup wizard makes this network for you. To make or change it yourself:

1. On **Ports**, give the radio the **LAN** or **LAN member** role.
2. On **Wi-Fi**, fill in the card:

   | Field | Rules |
   |-------|-------|
   | Name | 1 to 32 bytes. Names that tell what the home uses, such as "Nasnet", "Starlink" or "VPN", are refused: everyone nearby can read the name. **Suggest another** makes one up. |
   | Password | 8 to 63 characters. A network without a password is not possible. |
   | Split across bands | Only with two radios. Off: 2.4 and 5 GHz share one name and each device picks the better one. On: each band has a name of its own, such as `Attic-2.4G` and `Attic-5G`. |
   | Band | Only with one radio: 2.4 GHz or 5 GHz, whichever it has. 6 GHz works only for joining a network. |
   | Hide the name | Devices have to type the name in. Not a security measure. |

3. Save, then keep the settings within 90 seconds. Otherwise the old ones come back.

Turning the home Wi-Fi off turns off every radio that serves the home, and the added networks with it.

## More networks

A radio can send several names at once. **Add a network** on the same page (Advanced view) gives each its own name, password and way out:

| Internet | What its devices use |
|----------|----------------------|
| Same as home | The lines and the VPN, like every other device at home. |
| VPN only | Only the VPN. While the VPN is down, this network has no internet. |
| Domestic only | Only the domestic line, never the VPN. Needs a domestic line, and has no internet while that line is down. |

Good to know:

- How many names fit depends on the radio. The page says when one can send only one name, or when it is full. The panel uses at most 8 per radio.
- An added network uses the radio of the home Wi-Fi, so it is on the air only while the home Wi-Fi is on in that band.
- Without **Guest**, an added network is the same [local network](./lan.md): same addresses, and its devices can reach everything at home.
- Adding, changing or removing one restarts Wi-Fi. Every device on it drops off for a few seconds.

### Guest networks

Turn on **Guest** for a network that visitors use. Its devices:

- get an address, DNS and the internet, by the type chosen above. The kill switch holds as for any other network.
- can't look up the names of your home's devices, the router or your [names at home](./dns.md#names-at-home). For a guest these don't exist.
- can't reach your home's devices, wired or wireless, and your home can't reach them.
- can't reach each other, also not across bands or two guest networks.
- can't open the panel, SSH or anything else on the router, on any of its addresses, nor a modem or other private network in front of it.

All guest networks share a bridge and addresses of their own, normally `10.79.0.x`. If your home or a line with a fixed address uses those, the panel takes another range. [Port forwards](./port-forwards.md) only go to home devices, never to guests.

In the devices list guests show as **Guest Wi-Fi**, by their maker or address: the name a guest device gives itself isn't used, so that it can't pose as one of yours. The home Wi-Fi itself can't be a guest network.

## What the panel decides itself

- **Security**: WPA3 transition mode, which WPA2 devices can still join, or plain WPA2 where the radio or the installed hostapd has no WPA3.
- **Channel**: picked by a scan when Wi-Fi is turned on or its band changes, then kept, also after a restart. Channels that need radar detection are never used. On 2.4 GHz it is always 1, 6 or 11.
- **Country**: always Panama (`PA`), whose rules leave every usual 2.4 and 5 GHz channel open without radar waits. Radios that manage their own country keep it. Your local rules may allow less power than Panama's.
- An update from an older version keeps the saved name, password and, where it is still allowed, the channel.

## Use Wi-Fi as an uplink

1. On **Ports**, give the radio an uplink slot.
2. On **Wi-Fi**, click **Scan** and pick a network, or type its name.
3. Enter the passphrase, or leave it empty for an open network, and click **Join**.
4. Click **Keep these settings** within 90 seconds.

The box gets its address from that network, and the uplink's health shows on the **Ports** tab like any other. It rejoins by itself after a reboot. **Leave** disconnects it.

Enterprise (802.1X) networks show up in a scan but cannot be joined: there is only a passphrase field.

## If something is wrong

| You see | Why |
|---------|-----|
| "No radios on this box" | No Wi-Fi hardware was found. A USB adapter shows up once plugged in. |
| "hostapd is not installed, so … cannot be an access point" | Install the `hostapd` package. The router installer normally does. |
| "radio … does not support access point mode" | The radio or its driver can only join networks. |
| "iwd is not installed, so … cannot join a network" | Install the `iwd` package. |
| "This router already has a Wi-Fi with this name." | Every network needs a name of its own. |
| "The Wi-Fi card can't send one more network." | The radio is full. Turn one network off, or use the other band. |
| "Turn on the home Wi-Fi on this band first." | Added networks use the radio of the home Wi-Fi. |
| "Both bands need two free Wi-Fi cards…" | The second radio is missing, is used as a line, or lacks the other band. |
| "An access point needs a local network to bridge into." | Turn on the local network first. |
