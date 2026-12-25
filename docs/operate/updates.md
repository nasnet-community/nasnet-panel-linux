# 🔄 Updates

The panel updates itself. It downloads a signed release, backs up the database, switches version, and goes back to the old version by itself if the new one does not come up healthy.

It is on **Settings** → **Updates**.

## Update

When a newer version exists, **Settings** shows **Update to …** at the top. On the **Panel version** card, click **Update…**, then:

- **Now**, or
- **At a time**, to schedule it. The default suggestion is the next 04:00.

> ⚠️ During an update the panel, the bot, subscription pages and this machine's Xray are down for about a minute. Other nodes keep serving users.

What happens, in order:

1. The release is downloaded, and its signature and every file are checked.
2. The database is backed up. The file appears in [Backups](./backup.md) as `pre_update_…`.
3. The new version is tested against your install before anything is replaced.
4. The panel switches version and restarts.
5. If the new version is not healthy within 2 minutes, the old one is put back.

You can close the tab. The update keeps going.

From a terminal, the same update is `nasnet auto-update`.

## Roll back

For 7 days after an update, **Roll back…** on the **Panel version** card returns to the previous version. The database stays as it is.

## Settings

| Setting | Meaning |
|---------|---------|
| Check automatically | Looks for a new release every 6 hours. **Check now** works either way. |
| Channel | **Stable**, or **Beta**, which includes prereleases |
| Mirror | A GitHub address prefix to try when github.com cannot be reached |

To download updates through a proxy, set one in **Settings** → **Panel** → **Outbound proxy** and tick **Panel updates**.

Admins get one Telegram message per new version, and one when an update finishes, fails or is skipped. Change that in **Settings** → **Telegram & alerts** → **Alert events**.

## A server without internet access

1. On another computer, download `nasnet-panel-offline-linux-<arch>.tar.gz` from the release page.
2. On the **Panel version** card, click **Upload…** and choose the file (up to 300 MB).
3. The panel checks the signature, then offers the update as usual.

Or copy the file to the server and run:

```bash
sudo /usr/local/nasnet-panel/bin/nasnet-panel update apply --file nasnet-panel-offline-linux-amd64.tar.gz
```

## Other parts

The **Other parts** card lists what does not update with the panel button:

- **Node agents**: update them from [Nodes](../vpn-server/nodes.md).
- **Xray** on each node: see [Xray version](../vpn-server/nodes.md#xray-version).
- **Geofiles**: they come with the panel. Nodes get them from the node's menu.

## Docker and source installs

Only an install made by the installer from release binaries updates itself. For the others, the card shows the command instead of a button:

| Install | Update with |
|---------|-------------|
| Docker | `git pull && docker compose pull && docker compose up -d` |
| Built from source | `sudo nasnet` → **Update** |

## If an update is refused

| Message | What to do |
|---------|-----------|
| **a network change is waiting for confirmation; confirm or revert it first** | Keep or revert the change on the **Router** page |
| **a backup or restore is running** | Wait for it to finish |
| **there's N MB free; the update needs M MB** | Free some disk space |
| **The panel doesn't run as root yet.** | Run `sudo nasnet` and accept the offer to switch it |
| **This isn't a signed NasNet release** / **This bundle is for …** | Download the right file for this server's architecture from the release page |
| The update ran, and the old version is back | The new version failed its health check, and the panel says why. Nothing was lost: the backup made before the update is in **Backups**. |
| A scheduled update was skipped | The panel was not running at that time. Schedule it again. |
