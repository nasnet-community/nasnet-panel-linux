# Installation

This guide covers every supported way to install **nasnet-panel**. Pick one:

- [Docker Compose](#docker-compose) — recommended; runs the app, database, and Prometheus together.
- [Guided installer (`nasnet-tool.sh`)](#guided-installer) — one command, no questions; systemd by default.
- [Prebuilt release binaries](#prebuilt-release-binaries) — drop-in binaries for `systemd`/manual setups.
- [Offline bundle](#offline-bundle) — release archive with PostgreSQL and Xray-core included.
- [Build from source](#build-from-source) — for contributors.

For how the panel supervises its local Xray-core process once it's up, see [Server & Xray](./nodes-and-agents.md).

---

## Prerequisites

- A 64-bit Linux server (`amd64` or `arm64`). A **router** needs **Ubuntu 24.04** with systemd-networkd, on the machine itself rather than in a container. The guided installer's **VPN server** needs Debian or Ubuntu with systemd.
- A domain name (recommended) so the panel can get an automatic TLS certificate. You can run on a bare IP over HTTP, but HTTPS is strongly preferred — secure cookies require it.
- One open inbound port for the panel (default **`9761`**), plus whatever ports your proxy inbounds will use.
- For Docker installs: **Docker Engine** and the **Docker Compose** plugin.

You will also need two generated secrets and an admin password hash (used by every install method):

```bash
# JWT secret (must be >= 32 characters)
openssl rand -hex 32

# Admin panel password hash (bcrypt)
htpasswd -nbBC 10 "" "your-password" | tr -d ':\n' | sed 's/$2y/$2a/'
```

---

## Docker Compose

The repository ships a `docker-compose.yml` that runs three services: the app (`nasnet_panel_backend`), **PostgreSQL 16** (`nasnet_panel_db`), and **Prometheus** (`nasnet_panel_prometheus`).

```bash
git clone https://github.com/nasnet-community/nasnet-panel-linux.git
cd nasnet-panel-linux

cp .env.example .env
# Edit .env — at minimum set:
#   ADMIN_USERNAME, ADMIN_PASSWORD_HASH, JWT_SECRET_KEY, APP_BASE_URL, DB_PASSWORD

docker compose up -d
docker compose logs -f app    # watch startup
```

When the `app` container reports healthy, open `APP_BASE_URL` (e.g. `http://your-ip:9761`) and log in with your admin credentials.

The app container exposes a readiness probe at **`/health/ready`**, which Compose uses for its health check.

### SQLite instead of PostgreSQL

For small single-server setups you can use SQLite and skip the database container. Set in `.env`:

```dotenv
DB_DRIVER=sqlite
DB_PATH=/app/data/nasnet_panel.db
```

Then start with the override file (it removes the Postgres dependency and mounts a SQLite volume):

```bash
docker compose -f docker-compose.yml -f docker-compose.sqlite.yml up -d
```

### Persisted data

Compose creates named volumes for `postgres_data`, `acme_data`, and `prometheus_data`, and bind-mounts `./data/backups` for database backups. Back these up before upgrades — see [Backup & Restore](./backup-and-restore.md).

---

## Guided installer

`nasnet-tool.sh` is an interactive terminal UI that wraps the whole lifecycle: it checks prerequisites, generates `.env` (secrets, admin hash, URLs, ports), and brings the service up in either **Docker** or **systemd** mode.

**No clone needed** — run it straight from GitHub:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install
```

Run it as root or as a user with sudo, without `sudo` in front: sudo can't read the `<(…)` part, and the script asks for it when it needs it. To read the script first, save it with `curl -fsSL … -o nasnet-tool.sh` and run `bash nasnet-tool.sh install`.

The install asks nothing. Out of the box it sets up a **router** with systemd, SQLite, release binaries, a self-signed HTTPS certificate, a random panel path and a generated admin password. One screen shows the panel address and the password before anything changes; press Enter to install. Options change the defaults:

| Option | What it does |
|---|---|
| `--vpn-server` | A VPN server instead of a router: the panel answers on the server's IP, on a random port |
| `--domain NAME --email ADDRESS` | A VPN server on `NAME` with a Let's Encrypt certificate |
| `--postgres` | PostgreSQL instead of SQLite |
| `--docker` | Run in Docker, built from source (VPN server only) |
| `--source` | Build from source instead of release binaries |
| `--router` | Install a router even where the box looks like a cloud server |
| `--yes` | Skip the review screen, for scripted installs |
| `--use-copy` | Install with the data the last uninstall saved |

A router needs Ubuntu 24.04, systemd-networkd and the machine's own network. The installer checks this before it touches anything; on another system it says what is missing and offers to install a VPN server instead. With `--yes`, or without a terminal, it stops with an error and prints the command for a VPN server.

A router install takes over the box's network, so it stops on what looks like a cloud server: a known cloud vendor in the hardware info, a cloud-init datasource, or a public IPv4 address right on the wired uplink. Rerun with `--vpn-server`, or with `--router` if it really is your router. A one-port home router behind a modem, or on PPPoE, passes.

Running `install` again keeps the saved settings and password. The password lives in `/usr/local/nasnet-panel/admin-credentials.env`; `nasnet` → *Security* → *Reset Admin Password* sets a new one. A reverse proxy or your own certificate files are set later with `nasnet reconfigure`.

The default systemd path (**Download release binaries**) fetches checksum-verified binaries from GitHub Releases and installs everything under `/usr/local/nasnet-panel` — no Go, Node, or repository on the box. It also installs itself as `/usr/local/bin/nasnet`, so afterwards you manage the panel by running **`nasnet`** from anywhere:

```bash
nasnet              # interactive menu
nasnet --help       # commands and paths
nasnet config       # show panel URL, login, and current settings
nasnet auto-update  # update to the latest release
```

`nasnet auto-update` runs the panel's own updater, the same one as **Settings → Updates** (see [Updates](./updates.md)), and the release refreshes the command itself. Uninstalling removes it.

The installer opens the panel's port in `ufw` or `firewalld` when either is active, and asks for `sudo` once at the start rather than midway through.

Docker mode and source builds need the repository; when picked from a standalone run the wizard offers to clone it to `~/nasnet-panel-linux` and continues from there. Running the script from an existing checkout works exactly as before:

```bash
git clone https://github.com/nasnet-community/nasnet-panel-linux.git
cd nasnet-panel-linux
./nasnet-tool.sh
```

From the menu you can **install**, **reconfigure**, **update**, **back up / restore**, and **uninstall**. The chosen deployment mode is recorded as `DEPLOY_MODE` in `.env` so later actions behave correctly.

> The tool auto-updates from GitHub Releases (`nasnet-community/nasnet-panel-linux`). Set a `GITHUB_TOKEN` in the environment if you hit API rate limits.

---

## Prebuilt release binaries

Each tagged release publishes static Linux binaries (no CGO) for `amd64` and `arm64`:

| Binary | Purpose |
|--------|---------|
| `nasnet-panel-linux-<arch>` | the panel (web panel embedded) |
| `nasnet-agent-linux-<arch>` | the node agent |
| `nasnet-tool-linux-<arch>` | the operations tool |
| `checksums.txt` | sha256 sums the installer verifies against |

Download from the [Releases page](https://github.com/nasnet-community/nasnet-panel-linux/releases), then run the panel with a `.env` file in the working directory:

```bash
chmod +x nasnet-panel-linux-amd64
cp .env.example .env       # then edit it
./nasnet-panel-linux-amd64 serve
```

Run it under `systemd` for production so it restarts on boot and on failure. The guided installer can generate the unit for you, or write your own that runs `nasnet-panel serve` with the `.env` loaded.

---

## Offline bundle

For servers without outbound internet access, releases also include an **offline bundle** (`nasnet-panel-offline-linux-<arch>`) that packages the panel together with a standalone **PostgreSQL** and the **Xray-core** binary, so you can install without pulling anything at runtime. Unpack it and run `sudo ./install.sh`; it takes `--vpn-server`, `--router`, `--postgres`, `--use-copy` and `--yes` like the guided installer.

---

## Build from source

You need **Go 1.26+**, **Node 22+**, and **pnpm**. The web panel is embedded into the Go binary via `go:embed`, so it must be built **before** `go build`.

```bash
make web        # build the admin panel (web-panel → dist)
make geofiles   # fetch the geoip/geosite data files for embedding
make build      # builds frontends + geofiles, then `go build -o main .`

./main serve
```

See the [Development guide](./development.md) for the full toolchain, protobuf generation, and tests.

---

## First login & next steps

1. Open `APP_BASE_URL` and sign in with `ADMIN_USERNAME` / your password.
2. Review **Settings** (some env values are also editable in the panel and stored in the database).
3. Check the local Xray core and push your inbounds — [Server & Xray](./nodes-and-agents.md).
4. Create clients and hand out subscription links — [Subscriptions & Clients](./subscriptions-and-clients.md).

## Updating

- **systemd installs:** **Settings → Updates** in the panel, or `sudo nasnet` → *Auto-Update*. Both back up the database, check the release's signature and put the old version back if the new one isn't healthy. See [Updates](./updates.md).
- **Docker:** `git pull` (or pull new images) and `docker compose up -d --build`.
- **Source builds:** `sudo nasnet` → *Update*.

Database schema migrations run automatically on startup.

## Uninstalling

Use `nasnet` → *Uninstall*, or `nasnet uninstall`. For Docker, run `./nasnet-tool.sh uninstall` in the project folder.

Your data is saved first, to a folder such as `/var/backups/nasnet-panel/20260131_120000` that only root can read: the database, `.env`, certificates and backups. If that fails, nothing is removed. The uninstaller shows the folder at the end and asks once more whether to delete the data too; press Enter to keep it. The next install on the machine offers to use it.

| Option | What it does |
|---|---|
| `--yes` | Ask nothing; the data is saved and kept |
| `--delete-data` | Delete the data as well, without saving a copy |

`docker compose down` also removes the containers; with `-v` it deletes the data volumes **without a copy**.
