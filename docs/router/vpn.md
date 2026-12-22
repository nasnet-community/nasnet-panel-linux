# 🔒 VPN

The router sends everything that is not domestic through a VPN. The **VPN** tab holds your VPNs and decides how traffic uses them.

It is on **Router** → **VPN**.

> ⚠️ **Until a VPN is on and answering, foreign sites do not open** from your local network. That is by design: the Secondary line never carries traffic in the open.

## What works

WireGuard, and only plain WireGuard. A config is refused when it:

- runs shell commands (`PreUp`, `PostUp`, `PreDown`, `PostDown`),
- needs a userspace client, such as WARP or AmneziaWG configs with `reserved` (`reserved=0,0,0` changes nothing and is fine),
- has more than one peer,
- has no IPv4 address.

A VPN must carry everything (`0.0.0.0/0` in its allowed IPs) to be turned on. IPv6 entries are ignored.

## Add a VPN

Click **Add a VPN** and give it a name.

- **Paste or upload**: paste a `wireguard://` or `wg://` link or the contents of a WireGuard `.conf` file, or upload the file. The dialog shows what it read and where it connects to.
- **Enter by hand**: click **Generate** for a private key, and give the public key it shows to your VPN server. Then fill in your address in the tunnel, the server's address and port, and the server's public key.

A new VPN is off. Flip its switch to turn it on. That is a network change, so [keep it within 90 seconds](./overview.md#keep-or-revert).

Up to 8 VPNs can be on at once. To edit or delete a VPN, turn it off first.

## Several VPNs

With more than one VPN on, **How traffic uses these VPNs** appears:

| Choice | Behaviour |
|--------|-----------|
| Share evenly (default) | Every VPN carries a share. One connection stays on the VPN it started on. |
| In order | The first VPN carries everything. If it stops answering, the next takes over and hands back when the first returns. Drag to set the order. |
| Fastest first | The quickest VPN carries everything. Traffic moves only when another is clearly faster. |

Changing this applies at once.

Each row shows a state:

| State | Meaning |
|-------|---------|
| 🟢 carrying | Traffic is going through it |
| 🔵 next up / standby | Ready, waiting its turn |
| 🔴 not answering | On, but the server is silent |
| 🟡 checking | Just turned on |
| ⚪ off | Not in use |

Open a row for its last handshake, traffic, endpoint and any problem.

## Pin a VPN to a line

With several Secondary lines, each tunnel is placed on a working line for you, and moved when that line fails. To keep a VPN on one line, set its uplink from **Automatic** to that line. A pinned VPN stays on its line even while the line is down.

## When nothing is connected

The tab says why:

- **Nothing goes out over the secondary uplink until a VPN is turned on.**
- **Every secondary uplink is down**: the VPNs have nothing to run over. Check the lines on the **Ports** tab.
- **None of the pool's VPNs are answering**: the lines work but the VPN servers don't reply. Check the config or the provider.

In each case foreign traffic is dropped until a VPN is back, and resumes by itself.

Turning off the last VPN warns you about the same thing.
