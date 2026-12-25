# Getting Started — Install NasNet Panel

**🇬🇧 English** · [🇮🇷 فارسی](./getting-started.fa.md)

A simple, step-by-step guide to get NasNet Panel running on your server. When you finish, you'll open the panel in your browser and log in as admin.

Pick **one** of the two paths below. If you're not sure, use **Option A**.

---

## Before you start

You need:

- ✅ A **64-bit Linux server** (`amd64` or `arm64`) — for example a fresh Ubuntu/Debian VPS. A **router** needs **Ubuntu 24.04**.
- ✅ **Root or `sudo` access** on that server (log in over SSH).
- ✅ Either a **domain name** pointed at the server (recommended — enables automatic HTTPS) **or** just the server's **IP address** (works over plain HTTP).
- ✅ One free port for the panel — default **`9761`** (open it in your firewall / provider panel).

That's it. The installer takes care of Docker, the database, and all secrets for you.

---

## Option A — Guided installer (easiest) ⭐

One command does everything and asks nothing: it generates all secrets and your admin password, writes the config, and starts the panel.

```bash
# On your router (the default)
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install

# On a VPS
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install --vpn-server
```

Run it as root, or as a user with sudo. Don't put `sudo` in front; the script asks for it when it needs it.

Before it changes anything, one screen shows your **panel address** and **password**. Press Enter to install. When it finishes it prints them again; open the address, log in as `admin`, and you're done. ✅

Want a domain with a real certificate? Add `--domain panel.example.com --email you@example.com` (DNS must already point at the server). See [Installation](./installation.md#guided-installer) for every option.

> Later, run `nasnet` anytime to **update**, **back up / restore**, **reconfigure**, or **uninstall** — all from the same menu.

---

## Option B — Docker Compose (manual)

Choose this if you already have **Docker** + the **Docker Compose** plugin and prefer to edit the config yourself.

```bash
# 1. Download the project
git clone https://github.com/nasnet-community/nasnet-panel-linux.git
cd nasnet-panel-linux

# 2. Create your config file
cp .env.example .env
```

**3. Generate two secrets.** Run these and copy each result:

```bash
# JWT secret (goes into JWT_SECRET_KEY)
openssl rand -hex 32

# Admin password hash (goes into ADMIN_PASSWORD_HASH)
htpasswd -nbBC 10 "" "your-password" | tr -d ':\n' | sed 's/$2y/$2a/'
```

**4. Edit `.env`** and set at least these five values:

| Key | Set it to |
|-----|-----------|
| `ADMIN_USERNAME` | The login name you want |
| `ADMIN_PASSWORD_HASH` | The hash from step 3 |
| `JWT_SECRET_KEY` | The random string from step 3 |
| `APP_BASE_URL` | `https://your-domain` **or** `http://your-ip:9761` |
| `DB_PASSWORD` | Any strong password for the database |

**5. Start it:**

```bash
docker compose up -d
docker compose logs -f app     # watch startup; Ctrl+C to stop watching
```

When the log shows the app is ready, open your `APP_BASE_URL` and log in. ✅

<details>
<summary><b>Prefer SQLite (no separate database)?</b></summary>

For a small setup you can skip PostgreSQL. In `.env` set:

```dotenv
DB_DRIVER=sqlite
DB_PATH=/app/data/nasnet_panel.db
```

Then start with the SQLite override file:

```bash
docker compose -f docker-compose.yml -f docker-compose.sqlite.yml up -d
```
</details>

---

## First login

1. Open your panel URL (from the installer, or your `APP_BASE_URL`).
2. Sign in with your **admin username** and **password**.
3. You're in! Next, set up your proxy and hand out subscriptions:
   - [Server & Xray](./nodes-and-agents.md) — turn on the proxy core and add inbounds.
   - [Subscriptions & Clients](./subscriptions-and-clients.md) — create users and share links.

---

## Keeping it running

- **Update:** `nasnet` → **Update**, or (Docker) `git pull && docker compose up -d --build`.
- **Back up first** — schema migrations run automatically on update. See [Backup & Restore](./backup-and-restore.md).
- **Uninstall:** `nasnet` → **Uninstall**, or (Docker) `./nasnet-tool.sh uninstall`. Your data is saved to `/var/backups/nasnet-panel` first, and a new install offers to use it.

---

## Something went wrong?

- Check the logs: `docker compose logs -f app` (or `nasnet` → view logs).
- See [Troubleshooting & FAQ](./troubleshooting-and-faq.md).
- Need a different setup (bare binary, systemd, offline server, build from source)? The full [Installation reference](./installation.md) covers every method.
