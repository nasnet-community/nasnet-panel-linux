# 🔒 Starlink Masking VPN Client

The router sends everything that is not domestic through a VPN. **Starlink Masking VPN Client** on the **WAN** tab holds your VPNs, with their role, ping and traffic.

Old links to the VPN page open this section.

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

- **Config or link**: paste a `wireguard://` or `wg://` link or the contents of a WireGuard `.conf` file, or choose the file.
- **By hand** (Advanced): click **Make a new key**, and give the public key it shows to your VPN server. Then fill in the server's address and port, your address in the VPN, and the server's public key.

A new VPN is off. Flip its switch to turn it on. That is a network change, so [keep it within 90 seconds](./overview.md#keep-or-revert).

Up to 8 VPNs can be on at once.

## Failover

With two or more VPNs on, one works and the others wait. Each has a role:

| Role | What it does |
|------|--------------|
| Primary | Carries all traffic while it is connected. Use your fastest and most reliable VPN. |
| Backup 1 | Takes over when the primary is down. |
| Backup 2 | Takes over when both the primary and Backup 1 are down. |
| Standby | Every VPN after those three. |

Turning on another VPN asks for its role. To change a role later, pick another one in the VPN's row: the two VPNs trade places at once. A VPN that you turn off and on again gets its old place back.

**When a VPN counts as down.** The router checks every VPN every 5 seconds, through the VPN itself. After 5 checks in a row without an answer the next role takes over. That takes 30 to 40 seconds.

**When it comes back.** A better role gets the traffic back once it has answered 12 checks and at least 2 minutes have passed since it went down. Moving breaks open connections, so the router doesn't hurry. If nothing else works, the first VPN that answers twice is used right away.

**NasNet VPN has servers of its own.** It looks for one that answers by itself, also while a backup works. That is not a failover: only the checks through the VPN count.

### Share the traffic instead

In Advanced, **How traffic uses these VPNs** has two other ways:

| Choice | Behaviour |
|--------|-----------|
| In order (default) | The roles above. |
| Share evenly | Every VPN carries a share. One connection stays on the VPN it started on. |
| Fastest first | The quickest VPN carries everything. Traffic moves only when another is clearly faster. |

Changing this applies at once. The roles are hidden while the VPNs share or race.

A router that had two or more VPNs sharing the traffic before this version keeps sharing.

## Traffic and ping

**Ping** is the time of the last checks through the VPN. **Traffic** counts download and upload since you added the VPN, or since you reset it. It survives a restart of the router. A power cut loses at most the last minute.

**Reset traffic counter** in the VPN's menu sets that number back to zero. Today's traffic and the charts on the dashboard stay as they are.

## Edit or delete

Both are in the menu at the end of the VPN's row, and both work while the VPN is on.

- A new name is saved at once. A new config makes the VPN connect again, so [keep it within 90 seconds](./overview.md#keep-or-revert) or the old config comes back.
- Deleting a VPN that is on hands its traffic to the next one. You can put it back for 90 seconds. Deleting the last one blocks foreign sites until you turn on another.
- After that, its config and keys are erased from the router. A VPN that was off is erased at once. Backups made earlier still have them, including the copy made before an update.
- The keys and servers of NasNet VPN are renewed by the router, so only its name can be changed. If you delete it, you can get it again later.

Foreign sites never go around the VPN during any of these changes.

## Pin a VPN to a line

With several Secondary lines, each tunnel is placed on a working line for you, and moved when that line fails. To keep a VPN on one line, set its line from **Automatic** to that line in Advanced. A pinned VPN stays on its line even while the line is down.

## When nothing is connected

The top of the section says why:

- **No VPN is on**: turn one on.
- **The line under it is down**: the VPNs have nothing to run over. Check the lines above.
- **It isn't working**: the line works but the VPN server doesn't reply. Check the config or the provider.

In each case foreign traffic is dropped until a VPN is back, and resumes by itself. The router sets a silent VPN up again every 2 minutes, and **Reconnect** does it now.
