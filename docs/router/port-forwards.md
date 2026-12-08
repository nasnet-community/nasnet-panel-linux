# 🔀 Port forwards

A port forward lets traffic from the internet reach one device on your local network: a NAS, a camera, a game server.

Forwards are on **Router** → **Port forwards**. The same tab holds [upstream port mapping](#upstream-port-mapping), which works in the opposite direction.

## Add a forward

Click **Add forward**:

| Field | Meaning |
|-------|---------|
| Accept on | **Any uplink**, or one uplink |
| Protocol | TCP or UDP |
| Outside port | The port people connect to from the internet |
| Device address | The device on your LAN, such as `10.77.0.5` |
| Port on the device | May differ from the outside port |
| Note, Active | A label for yourself, and an on/off switch |

A forward takes effect as soon as you save. It changes the firewall, not the addressing, so there is no 90-second confirmation. Replies leave by the uplink the request arrived on.

> 💡 Give the device a fixed address below the range the box hands out, so the forward keeps pointing at it.

## Rules

- One port per forward. For a range, or for both TCP and UDP, add more forwards.
- The device address must be inside the LAN subnet. The one exception is `127.0.0.1`, which forwards to the box itself.
- A port used by an enabled VPN inbound cannot be forwarded.
- Two active forwards cannot share a protocol and port on the same uplink. **Any uplink** counts as every uplink.
- A forward tied to an uplink that you later unassign is skipped until the uplink is back.

## Forwards that ask for confirmation

⚠️ Some forwards open a way into the box, so the panel asks you to type `CONFIRM`:

- the outside port is the panel's own port, which stops the panel answering there,
- the forward points at the panel's port or at SSH (port 22), which lets anyone on the internet try to log in.

## Upstream port mapping

When the box sits behind another router, such as an ISP modem, that router decides which ports reach the box. With **Upstream port mapping** on, the box asks it over NAT-PMP, PCP or UPnP to forward ports here.

It is off by default. Switch it on in the **Upstream port mapping** card.

What gets mapped:

- Every enabled VPN inbound port, by itself.
- Any **Extra ports** you add with **Add port**.
- Never the panel or SSH unless you add them yourself, which asks for `CONFIRM`.
- Never port-hopping ranges. Forward those by hand on the upstream router.

Mappings point at the box, never at devices on your LAN.

Each uplink shows a status:

| Status | Meaning |
|--------|---------|
| 🟢 Public address | The uplink already faces the internet. Nothing to ask for. |
| 🟢 Mapped / 🟡 Partly mapped | The upstream router opened all or some of the ports. |
| 🔴 No service | The upstream router answered nothing. Turn UPnP on there, or forward the ports by hand. |
| 🔴 Refused | Port mapping is turned off on the upstream router. |
| 🔴 Nested NAT | There is another router beyond the upstream one. Only your ISP can open this. |
| ⚪ Uplink down | Mappings are kept and renewed once the uplink is back. |

If the upstream router grants a different outside port than the one asked for, the card warns you. Hand out the address and port it shows, or free the port on the upstream router and click **Check again**.

Mappings are renewed while the panel runs and released when you turn the feature off.
