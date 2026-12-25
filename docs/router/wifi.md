# 📶 Wi-Fi

A Wi-Fi radio does one of two jobs:

- **Access point**: it serves your own network, bridged into the [local network](./lan.md).
- **Uplink**: it joins someone else's network and uses it as an internet line.

A radio never does both at once. For both you need two radios, for example a USB Wi-Fi adapter next to the built-in one.

The job follows the role you give the radio on **Router** → **Ports**: **LAN** or **LAN member** makes it an access point, an uplink slot makes it an uplink. The settings are on **Router** → **Wi-Fi**, one card per radio.

## Serve an access point

You need the local network turned on, and a radio that supports access point mode. The card says what each radio can do.

1. On **Ports**, give the radio the **LAN** or **LAN member** role.
2. On **Wi-Fi**, fill in the card:

   | Field | Rules |
   |-------|-------|
   | Network name | 1 to 32 bytes. Names with "star", "starlink", "vpn" or "iran" in them are refused: everyone nearby can read the name. |
   | Passphrase | 8 to 63 characters, not a raw key of 64 digits. A network without a passphrase is not possible. |
   | Country | Required. Two letters, such as `IR`. Without it the radio may not transmit on most channels. |
   | Band | 2.4 GHz or 5 GHz, whichever the radio has. 6 GHz works only for joining a network. |
   | Channel | **Automatic**, or one from the list. It goes back to automatic when the country or band changes. |
   | Hide the network name | Clients have to type the name in. Not a security measure. |

3. Click **Turn on**, then **Keep these settings** within 90 seconds.

Wi-Fi clients land on the same network as wired devices: same addresses, DNS and routing. They appear under [Connected devices](./lan.md#connected-devices).

Good to know:

- One network name per box. With two radios it can run on 2.4 and 5 GHz at once.
- Security is not a setting. It is WPA3 transition mode, which WPA2 clients can still join, or plain WPA2 where the installed hostapd has no WPA3. The card says which.
- Channels that need radar detection, or that the country does not allow, are not offered. The card counts how many it hid.
- There is no guest network, no channel width setting and no MAC filter.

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
| "one access point name at a time…" | Another radio already runs a different name. Use the same name, or turn that one off first. |
| "Both bands need two free Wi-Fi cards…" | The second radio is missing, is used as a line, or lacks the other band. |
| "An access point needs a local network to bridge into." | Turn on the local network first. |
