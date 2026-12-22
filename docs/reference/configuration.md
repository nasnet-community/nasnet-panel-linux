# ⚙️ Configuration

The panel reads its configuration from two places:

- **`.env`**, a file in the install folder (`/usr/local/nasnet-panel/.env`). The installer writes it.
- **Settings** in the panel, stored in the database.

Most things you would change are in **Settings**. This page is for the rest, and for knowing which of the two wins.

After editing `.env`, restart the panel: `sudo systemctl restart nasnet-panel`.

## Which one wins

| Kind | Values | Change it |
|------|--------|-----------|
| Only in `.env` | Database, `JWT_SECRET_KEY`, `APP_PORT`, Telegram on/off and token, `ADMIN_IDS`, `ADMIN_USERNAME` | Edit `.env`, restart |
| `.env` sets the first value, Settings owns it after | `APP_BASE_URL`, `SUB_PANEL_URL`, `AGENT_HUB_URL`, `APP_PANEL_BASE_PATH`, `LOG_LEVEL`, session lengths | **Settings**. Later edits to `.env` are ignored. |
| A value saved in Settings overrides `.env` | Admin password, HTTPS mode and certificates, Let's Encrypt, Telegram proxy, metrics sign-in | **Settings**, then restart |

> 💡 If an edit to `.env` seems to do nothing, the value probably lives in **Settings** now.

Rows in **Settings** that come from `.env` are shown read-only with an `.env` tag.

## The Settings page

| Section | What is there |
|---------|---------------|
| Service | Maintenance mode, the subscription page, support contact |
| Telegram & alerts | The bot, alert channels, which events send an alert |
| Panel | Addresses, HTTPS, reverse connections, outbound proxy, logging |
| Updates | The panel's version and update settings |
| Router | Failover, and links to the uplink checks |
| Nodes | How the panel talks to nodes and watches Xray |
| Security | The admin password and session length |
| Data | Backups, and how long history is kept |

## Variables

### Address

| Variable | Default | Meaning |
|----------|---------|---------|
| `APP_PORT` | `9761` | The panel's port. HTTP and HTTPS share it. |
| `APP_BASE_URL` | empty | The panel's public address. Used in subscription links and node install scripts. Let's Encrypt takes its domain from this value in `.env`. |
| `APP_PANEL_BASE_PATH` | empty | The path the panel lives under, such as `/x7k2p9`. Starts with `/`, does not end with `/`. |
| `SUB_PANEL_URL` | empty | Where browser visits to a subscription link are sent |
| `AGENT_HUB_URL` | empty | The address nodes use to reach the panel. Empty uses the base URL. |

### HTTPS

| Variable | Default | Meaning |
|----------|---------|---------|
| `TLS_SELF_SIGNED` | `false` | The panel makes its own certificate. The installer turns this on when there is no domain. |
| `ACME_ENABLED` | `false` | Get a Let's Encrypt certificate. Needs `ACME_EMAIL` and an `https://` `APP_BASE_URL`. |
| `ACME_EMAIL` | empty | Your address for Let's Encrypt |
| `ACME_STAGING` | `false` | Use Let's Encrypt's test servers |
| `ACME_CACHE_DIR` | `./data/acme` | Where certificates are kept |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | empty | Your own certificate and key. Set both. |
| `JWT_COOKIE_SECURE` | `false` | Send login cookies over HTTPS only |

> 💡 An `https://` address alone does not turn HTTPS on. One of the three modes above does. See [Panel HTTPS](../operate/tls.md).

### Database

| Variable | Default | Meaning |
|----------|---------|---------|
| `DB_DRIVER` | `postgres` | `sqlite` or `postgres`. The installer writes `sqlite` unless you pass `--postgres`. |
| `DB_PATH` | `./data/nasnet_panel.db` | The SQLite file |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL_MODE` | `localhost`, `5432`, `postgres`, `postgres`, `nasnet_panel`, `disable` | The PostgreSQL connection |

### Login

| Variable | Default | Meaning |
|----------|---------|---------|
| `ADMIN_USERNAME` | `admin` | The login name |
| `ADMIN_PASSWORD_HASH` | empty | A bcrypt hash of the password, **in single quotes**: `ADMIN_PASSWORD_HASH='$2a$10$…'` |
| `JWT_SECRET_KEY` | empty | Required. A long random string, for example from `openssl rand -hex 32`. |
| `JWT_ACCESS_EXPIRY`, `JWT_REFRESH_EXPIRY` | `60` minutes, `168` hours | Session lengths, until changed in **Settings** → **Security** |

A password changed in the panel is stored in the database and wins over the hash in `.env`. To reset a lost password, use [`nasnet`](../operate/cli.md#reset-the-admin-password).

### Telegram

| Variable | Default | Meaning |
|----------|---------|---------|
| `TELEGRAM_ENABLED` | `false` | Start the bot |
| `TELEGRAM_BOT_TOKEN` | empty | The token from @BotFather. Required when the bot is on. |
| `ADMIN_IDS` | empty | Telegram user IDs of the bot's admins, separated by commas |
| `BOT_MODE` | `polling` | `polling` or `webhook` |
| `WEBHOOK_URL` | empty | Required in webhook mode |

See [Telegram bot](../vpn-server/telegram.md).

### Logging and metrics

| Variable | Default | Meaning |
|----------|---------|---------|
| `LOG_LEVEL` | `debug` | `debug`, `info`, `warn` or `error`. The installer writes `info`. |
| `LOG_FORMAT` | `text` | `text` or `json` |
| `METRICS_ENABLED` | `false` | Whether metrics are on in a new install. After that the switch in **Settings** decides. |
| `METRICS_PATH` | `/metrics` | Where they are served |
| `METRICS_USERNAME`, `METRICS_PASSWORD` | empty | A sign-in for the metrics. Without both, only this machine can read them. |
| `METRICS_SCRAPE_PASSWORD_FILE` | empty | Set by `docker-compose.yml`: a password the panel makes for the bundled Prometheus |

See [Monitoring](../operate/monitoring.md).

### Nodes and Xray

| Variable | Default | Meaning |
|----------|---------|---------|
| `HUB_ENABLED` | `false` | Accept [reverse connections](../vpn-server/nodes.md) from nodes. While this is `true`, the switch in **Settings** cannot turn it off. |
| `HUB_LISTEN_ADDR` | `:9091` | The port for reverse connections |
| `XRAY_BINARY_PATH` | `/usr/local/bin/xray` | The Xray the built-in node runs |
| `XRAY_CONFIG_PATH` | `/usr/local/etc/xray/config.json` | Its configuration file |

### Other

| Variable | Default | Meaning |
|----------|---------|---------|
| `BACKUP_DIR` | `./data/backups` | Where backups are written |
| `CORS_ORIGINS` | empty | Other web origins allowed to call the API, separated by commas |
| `APP_ENV` | `development` | `production` adds startup warnings about insecure cookies and open metrics |

Relative paths are relative to the install folder.

### Router role

The router role is not set in `.env`. The installer puts `NASNET_ROUTER_MODE=1` in the systemd service. To change role, run the installer again with `--router` or `--vpn-server`.

| Variable | Default | Meaning |
|----------|---------|---------|
| `NASNET_DEVICE_ID` | empty | For testing only. Gets the NasNet VPN of this device ID instead of the router's own. Two routers with the same ID share one tunnel address and break each other's connection |

## Ports

| Port | Used by | When |
|------|---------|------|
| `APP_PORT` | The panel | Always |
| 80 | Let's Encrypt checks | While a certificate is issued or renewed |
| 9091 | Nodes dialling in | Reverse connections on |
| 9090 | The panel dialling a node | On each node added in Direct mode |
| 8081 | Telegram webhook | `BOT_MODE=webhook` |
| Your inbound ports | Xray | As you configure them |

## If the panel does not start

Configuration mistakes stop the panel with a clear line in the log (`journalctl -u nasnet-panel -n 50`):

| Message | Fix |
|---------|-----|
| `JWT secret key is required (JWT_SECRET_KEY)` | Set it |
| `ADMIN_PASSWORD_HASH must be a complete bcrypt hash; put the value in single quotes…` | Put the hash in single quotes |
| `Telegram bot token is required when Telegram is enabled` | Set the token, or `TELEGRAM_ENABLED=false` |
| `ACME_EMAIL is required…` / `APP_BASE_URL must be an HTTPS URL with a hostname…` | Complete the Let's Encrypt settings |
| `local TLS requires both TLS_CERT_FILE and TLS_KEY_FILE` | Set both, or neither |
| `Cannot initialize requested TLS; refusing to start plain HTTP` | The certificate could not be loaded or issued. See [Panel HTTPS](../operate/tls.md). |
| `panel base path must start with /` | Fix `APP_PANEL_BASE_PATH` |
