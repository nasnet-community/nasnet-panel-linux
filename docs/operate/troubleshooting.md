# 🩺 Troubleshooting

Start with the symptom. Most pages also end with their own table of messages and fixes.

## First checks

```bash
systemctl status nasnet-panel          # is it running?
journalctl -u nasnet-panel -n 50       # what did it say last?
nasnet config                          # the panel's address and settings
```

`nasnet` → **Monitoring** → **Health Check** tests the panel, the database and the service in one go.

## I can't open the panel

| Check | How |
|-------|-----|
| The full address | `nasnet config` prints it. It includes a port and a random path, such as `https://192.168.99.1:9761/x7k2p9`. Without the path you get nothing. |
| The service | `systemctl status nasnet-panel`. If it keeps restarting, see [The panel does not start](#the-panel-does-not-start). |
| The firewall | On a VPN server, open the panel's port in your provider's firewall as well as on the server. |
| The browser warning | Expected with a self-made certificate. Compare the fingerprint and continue. See [Panel HTTPS](./tls.md#self-signed). |
| A router, after a network change | A change you did not keep is undone after 90 seconds. Wait, then reload. See [Keep or revert](../router/overview.md#keep-or-revert). |

> 💡 On a router, the **Management** port always works: plug a cable into it and open `https://192.168.99.1:9761/<path>`.

## I can't log in

- **Forgot the password**: on the server, run `nasnet` → **Security** → **Reset Admin Password**. It works at once.
- **Never changed it**: the generated password is in `/usr/local/nasnet-panel/admin-credentials.env`.
- **Too many failed attempts**: five wrong tries lock the login for 5 minutes. Wait.
- **Everyone was logged out**: changing or resetting the admin password ends every other login, and so does restoring a backup with another password.
- **"requests from other websites are refused"**: the panel only takes logged-in requests from its own pages. Behind a reverse proxy that changes the `Host` header, set **Base URL** in **Settings** → **URLs & endpoints** to the address you open, or pass `Host` on.
- **Editing the password in `.env` did nothing**: a password changed in the panel is stored in the database and wins. Use the reset above.

The username is `admin` unless you changed `ADMIN_USERNAME`.

## The panel does not start

The log says why. The common lines:

| Log line | Fix |
|----------|-----|
| `ADMIN_PASSWORD_HASH must be a complete bcrypt hash…` | Put the hash in single quotes in `.env` |
| `JWT secret key is required` | Set `JWT_SECRET_KEY` |
| `Failed to connect to database` | Start the database, or fix `DB_*` in `.env` |
| `Cannot initialize requested TLS; refusing to start plain HTTP` | A certificate could not be loaded or issued. See [Panel HTTPS](./tls.md#if-the-panel-does-not-come-back). |
| `address already in use` | Another program holds the panel's port |
| `router mode requires Ubuntu 24.04` | The router role runs only on Ubuntu 24.04. Reinstall with `--vpn-server`, or use Ubuntu 24.04. |
| `router mode is unsupported in a container` | Install the router on the machine itself |
| `systemd-networkd is not running` | `sudo systemctl enable --now systemd-networkd` |

More in [Configuration](../reference/configuration.md#if-the-panel-does-not-start).

## The install did not finish

**Installation is incomplete: the backend or public panel URL could not be verified** means the panel was installed but did not answer at its address. The last log lines are printed under the message.

- With `--domain`: the domain must point at the server and port 80 must be open.
- On a VPN server: open the port in the provider's firewall.

Your settings are kept. Fix the cause and run the same install command again.

**A router needs Ubuntu 24.04** means the machine runs something else, and nothing was changed. Install Ubuntu 24.04, or a VPN server with `--vpn-server`.

**This looks like a cloud server** means you ran the default (router) install on a rented server. Add `--vpn-server`.

## Router

| Problem | Page |
|---------|------|
| A line shows as down, or failover does not happen | [WAN ports and health](../router/wan.md) |
| Devices get no address, or no internet | [Local network](../router/lan.md) |
| Foreign sites do not open | [VPN](../router/vpn.md#when-nothing-is-connected) |
| Wi-Fi does not start or connect | [Wi-Fi](../router/wifi.md) |
| A port forward does not answer | [Port forwards](../router/port-forwards.md) |

**Router** → **Traffic Flow** shows where traffic is going right now, and is the quickest way to see which part is broken.

## VPN server

| Problem | Look at |
|---------|---------|
| A node is offline or will not connect | [Nodes](../vpn-server/nodes.md#if-something-is-wrong) |
| An inbound will not save, or its REALITY check fails | [Inbounds](../vpn-server/inbounds.md) |
| A user's app says the subscription is not found | The subscription is not active, or the link was regenerated. See [Statuses](../vpn-server/subscriptions.md#statuses). |
| A user imports the link but nothing connects | The address in the link. Check the [host](../vpn-server/hosts-and-domains.md) of that inbound, and that the inbound's port is open on the node. |
| The link has the wrong address | Set **Base URL** in **Settings** → **URLs & endpoints** |
| Traffic leaves through the wrong exit | [Outbounds and routing](../vpn-server/routing.md#if-something-is-wrong) |
| The bot does not answer | [Telegram bot](../vpn-server/telegram.md) |
| **Access Logs** is empty | Turn on **Access-log capture** for the node. See [Monitoring](./monitoring.md#access-logs-and-history). |

## A setting does not apply

- Some settings need a restart. **Settings** shows **Restart pending** at the top. Click **Restart server**.
- An edit to `.env` that does nothing usually means the value lives in **Settings** now. See [Which one wins](../reference/configuration.md#which-one-wins).

## Updates

See [If an update is refused](./updates.md#if-an-update-is-refused).

## Asking for help

Open an issue at [github.com/nasnet-community/nasnet-panel-linux](https://github.com/nasnet-community/nasnet-panel-linux/issues) with:

- the version (top of **Settings**, or the title of the `nasnet` menu),
- the role (router or VPN server) and the system,
- what you did and what you saw,
- the last lines of `journalctl -u nasnet-panel -n 100`.

> ⚠️ Remove passwords, tokens and subscription links before posting.
