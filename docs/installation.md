# 📦 Installation

[Getting started](./getting-started.md) covers the usual install. This page has every option, what ends up on the machine, and the other ways to install.

## From your computer

You can set up a router without typing commands. **NasNet Panel Linux Installer** is an app that connects to the machine over SSH and runs the installer on this page for you.

| Your computer | Download |
|---------------|----------|
| macOS 13 or newer | [nasnet-panel-linux-installer-macos.dmg](https://github.com/nasnet-community/nasnet-panel-linux/releases/latest/download/nasnet-panel-linux-installer-macos.dmg) |
| Windows 10 or 11 | [nasnet-panel-linux-installer-windows.exe](https://github.com/nasnet-community/nasnet-panel-linux/releases/latest/download/nasnet-panel-linux-installer-windows.exe) |
| Linux (amd64) | [nasnet-panel-linux-installer-linux.tar.gz](https://github.com/nasnet-community/nasnet-panel-linux/releases/latest/download/nasnet-panel-linux-installer-linux.tar.gz) |

1. Start the app.
2. Enter the machine's address, and a user with its password or SSH key. The user must be root or able to use sudo.
3. The app checks the machine and says what would stop an install. Then it installs, and shows the panel's address and password.

> 💡 The first start brings up a warning, because no Apple or Microsoft certificate signs the app. On macOS, open **System Settings** → **Privacy & Security** and choose **Open Anyway**. On Windows, choose **More info** → **Run anyway**. On Linux the app needs WebKitGTK: `sudo apt install libwebkit2gtk-4.1-0`.

Good to know:

- The machine needs **Ubuntu 24.04** and SSH access. The app installs the router role only.
- If the machine cannot reach GitHub, the app downloads the [offline bundle](#offline-bundle) on your computer and copies it over.
- On a machine that already has the panel, the app offers to update or uninstall it. Before an uninstall it saves the database and `.env` to your computer. The [copy an uninstall makes](#uninstall) stays on the machine too.
- If an install stopped halfway, connect again and the app picks it up.

## The installer

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install [options]
```

| Option | Effect |
|--------|--------|
| (none) | A router, with SQLite, release binaries and HTTPS on a self-made certificate |
| `--vpn-server` | A VPN server instead of a router |
| `--router` | A router even where the box looks like a cloud server |
| `--domain NAME` | Serve the panel on NAME with a Let's Encrypt certificate. VPN server only. Needs `--email`. |
| `--email ADDRESS` | Your address for Let's Encrypt |
| `--postgres` | PostgreSQL instead of SQLite |
| `--docker` | Run in Docker, with the finished image. VPN server only. |
| `--source` | Build on the machine instead of downloading release binaries |
| `--offline` | Install from an [offline bundle](#offline-bundle) |
| `--yes` | Skip the review screen |
| `--use-copy` | Install with the data the last uninstall saved |
| `--progress` | Ask nothing, and print progress lines a program can read |

Requirements:

- Linux on amd64 or arm64, with systemd and `apt-get` (Debian or Ubuntu).
- A router needs **Ubuntu 24.04**, on the machine itself and not in a container, with systemd-networkd running. The installer checks this before it touches anything. Elsewhere it says what is missing and offers to install a VPN server instead; with `--yes` or without a terminal it stops with an error and prints that command.
- Internet access to GitHub during the install, unless you use the offline bundle.

To see whether a machine is ready for a router, without changing anything on it, run `bash nasnet-tool.sh check` as root with the script saved to a file as below. It prints a JSON report, with whatever would stop the install under `problems`.

> 💡 **Why no `sudo` in front:** `sudo` cannot read `<(…)`. Run the line as it is, and the script calls sudo itself.

To use a file instead:

```bash
curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh -o nasnet-tool.sh
bash nasnet-tool.sh install
```

### The cloud-server check

A router install takes over the machine's networking, which would cut a rented server off. So without `--router` the installer stops when the box reports a cloud provider's hardware, runs under cloud-init, or holds a public IP address on its main interface. It then prints the command for a VPN server.

### Running it again

Running `install` again keeps your settings, secrets and password, and fills in only what is missing. A failed install offers to retry on the spot.

Switching between SQLite and PostgreSQL, or between systemd and Docker, is refused. That needs a data migration.

## What ends up on the machine

| Path | What |
|------|------|
| `/usr/local/nasnet-panel/` | Everything the panel owns |
| `…/bin/nasnet-panel` | The panel, with the web panel inside |
| `…/.env` | Configuration |
| `…/admin-credentials.env` | The generated login, in plain text, readable by root only |
| `…/data/nasnet_panel.db` | The SQLite database |
| `…/data/backups/` | Backups |
| `/usr/local/bin/nasnet` | [The nasnet command](./operate/cli.md) |
| `/usr/local/bin/xray` | Xray-core, at the version the panel was tested with |
| `nasnet-panel.service` | The systemd service. It runs as root. |

A router also gets a few network packages and a timer that reverts unconfirmed network changes. See [What changes on the machine](./router/overview.md#what-changes-on-the-machine).

Downloaded binaries are checked against the release's SHA-256 checksums.

## Address, port and HTTPS

Every install gets a random 6-character path, so the panel is at `https://address:port/path`.

| Install | Address | Port | Certificate |
|---------|---------|------|-------------|
| Router | The router's own address | 9761 | Made by the panel (self-signed) |
| VPN server | The server's public IP | Random, 10000 to 60000 | Made by the panel (self-signed) |
| VPN server with `--domain` | Your domain | Random, 10000 to 60000 | Let's Encrypt |

> ⚠️ With `--domain`, the certificate is fetched when the panel starts. If that fails the panel does not start, so make sure the domain points at the server and port 80 is open.

`nasnet config` shows the address, the username and the certificate fingerprint at any time. To change how the panel is served later, see [Panel HTTPS](./operate/tls.md).

## Database

SQLite is the default and needs nothing. `--postgres` installs PostgreSQL on the machine if it is missing and creates a `nasnet_panel` database and role with a generated password.

## Docker

Docker runs the **VPN server** role only. It downloads the finished panel of the latest release, for amd64 and arm64. The installer does it for you with `--docker`, or do it by hand:

```bash
git clone https://github.com/nasnet-community/nasnet-panel-linux.git
cd nasnet-panel-linux
cp .env.example .env
```

Set three values in `.env`:

| Key | Value |
|-----|-------|
| `JWT_SECRET_KEY` | The output of `openssl rand -hex 32` |
| `ADMIN_PASSWORD_HASH` | A bcrypt hash of your password, **inside single quotes** |
| `DB_PASSWORD` | A strong password for the database |

Make the hash like this (`htpasswd` is in the `apache2-utils` package):

```bash
htpasswd -nbBC 10 "" "your-password" | tr -d ':\n' | sed 's/$2y/$2a/'
```

> ⚠️ Write it as `ADMIN_PASSWORD_HASH='$2a$10$…'`. Without the single quotes Docker Compose eats the `$` signs and the panel refuses to start.

Start it:

```bash
docker compose up -d                                                        # PostgreSQL
docker compose -f docker-compose.yml -f docker-compose.sqlite.yml up -d     # or SQLite
```

Open `http://your-server:9761` and log in as `admin`.

Good to know:

- Only the panel port is published. Add the ports of your inbounds under `ports:` in `docker-compose.yml`.
- This start is plain HTTP. For HTTPS see [Panel HTTPS](./operate/tls.md). A Let's Encrypt certificate also needs `-f docker-compose.acme.yml`, which publishes port 80.
- Data lives in named volumes: `postgres_data` (or `sqlite_data`), `backups_data`, `acme_data`, `xray_config`, `metrics_password` and `prometheus_data`.
- Prometheus starts alongside, on port 9090 of the host itself (`127.0.0.1`). See [Prometheus](./operate/monitoring.md#prometheus).
- Update with `git pull && docker compose pull && docker compose up -d`.
- To stay on one version, set `PANEL_VERSION` in `.env`, for example `PANEL_VERSION=v1.4.0`.
- To build the panel yourself, add `-f docker-compose.build.yml` and `--build`. This needs a GitHub token with `read:packages` in `NODE_AUTH_TOKEN`, because the panel's design package can't be downloaded without one.

## Offline bundle

For a machine that cannot reach GitHub, each release has `nasnet-panel-offline-linux-<arch>.tar.gz`. It holds the panel, Xray, the node agents, a PostgreSQL runtime, and the Ubuntu 24.04 packages a router needs. A freshly installed Ubuntu 24.04 needs no internet at all.

Download the one for your architecture (`uname -m`: `x86_64` is amd64, `aarch64` is arm64), copy it over, then:

```bash
tar -xzf nasnet-panel-offline-linux-amd64.tar.gz
cd nasnet-panel-offline-linux-amd64
sudo ./install.sh
```

`install.sh` checks the bundle and the machine, copies the files and starts the installer for a **router**.

| Option | Effect |
|--------|--------|
| `--yes` | Ask nothing |
| `--vpn-server` | A VPN server instead of a router |
| `--router` | A router even where the box looks like a cloud server |
| `--postgres` | PostgreSQL instead of SQLite |
| `--use-copy` | Install with the data the last uninstall saved |
| `--progress` | Ask nothing, and print progress lines a program can read |
| `--update` | Update the installed panel from this bundle |
| `--rollback` | Go back to the version before the last `--update` |

Offline installs differ in a few ways:

- Missing system packages come from the bundle, not from the internet. They are for **Ubuntu 24.04** only. On another system, install `curl`, `openssl`, `sqlite3` and `apache2-utils` beforehand.
- Let's Encrypt cannot work without internet. Use the self-made certificate.
- Update later with `sudo ./install.sh --update` from a newer bundle, or upload the bundle in **Settings** → **Updates** ([Updates](./operate/updates.md)).

## From source

`--source` installs the toolchains and builds on the machine. To build by hand, see [Development](./development.md).

## Uninstall

`nasnet` → **Uninstall**, or `nasnet uninstall`, then type `UNINSTALL`. For Docker, run `./nasnet-tool.sh uninstall` in the project folder.

Your data is saved first, to a folder such as `/var/backups/nasnet-panel/20260131_120000` that only root can read: the database, `.env`, certificates and backups. If that fails, nothing is removed. The uninstaller shows the folder at the end and asks once more whether to delete the data too; press Enter to keep it. The next install on the machine offers to use it.

To have a copy on another machine as well, run `nasnet backup --output ~/nasnet-backup.tar.gz` first and move that file.

| Option | Effect |
|--------|--------|
| `--yes` | Ask nothing; the data is saved and kept |
| `--delete-data` | Delete the data as well, without saving a copy |

> ⚠️ `docker compose down -v` deletes the data volumes **without a copy**.

On a router, a network change nobody kept yet is undone first. The home then runs on with the lines, VPNs and Wi-Fi it has, but nothing switches to a backup any more. After the next restart the router passes no traffic until a panel is installed again: without the panel's rules it would leave the home open. The Wi-Fi's settings stay in `/etc/hostapd`, and Xray and the installed packages stay too.
