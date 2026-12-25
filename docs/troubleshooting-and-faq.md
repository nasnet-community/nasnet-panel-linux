# Troubleshooting & FAQ

## Troubleshooting

### I can't log into the panel
- `ADMIN_PASSWORD_HASH` must be a **bcrypt** hash, not a plaintext password. Generate it with:
  ```bash
  htpasswd -nbBC 10 "" "your-password" | tr -d ':\n' | sed 's/$2y/$2a/'
  ```
- Confirm `ADMIN_USERNAME` matches what you're typing.
- After changing `.env`, **restart** the panel.

### The panel loads over HTTP but login/cookies don't stick
- Secure cookies need HTTPS. Either enable ACME, provide a certificate, or run behind a TLS-terminating proxy, then set `JWT_COOKIE_SECURE=true` and `JWT_COOKIE_DOMAIN`.
- If you're on a bare IP for testing, set `JWT_COOKIE_SECURE=false` and leave `JWT_COOKIE_DOMAIN` empty. See [TLS, ACME & Domains](./tls-acme-and-domains.md).

### The Telegram bot won't start
- The panel logs the bot error and keeps running — find the error in the panel logs.
- Verify `TELEGRAM_ENABLED=true` and that `TELEGRAM_BOT_TOKEN` is correct.
- If the panel's network can't reach the Telegram API, configure the SOCKS5 proxy variables (`TELEGRAM_PROXY_*`). See [Telegram](./telegram.md).
- In webhook mode, `WEBHOOK_URL` must be a reachable public HTTPS URL.

### ACME / Let's Encrypt fails to issue a certificate
- DNS for the domain in `APP_BASE_URL` must resolve to this server, and the ACME challenge must reach it.
- Set `ACME_STAGING=true` to test without hitting Let's Encrypt **rate limits**, then switch to production once it works.
- Make sure `ACME_EMAIL` is set — issuance is disabled without it.
- The `acme_data` volume must be writable and persistent.

### Metrics endpoint returns nothing
- **404:** metrics are off. Turn them on in Settings → Logging & metrics.
- **403:** without a metrics user and password only this machine can read them. See [Monitoring & Alerting](./monitoring-and-alerting.md).
- **401:** your scraper must send the metrics user and password as basic auth.

### "requests from other websites are refused"
- The panel only takes logged-in requests from its own pages. If you open it through a reverse proxy that changes the `Host` header, set `APP_BASE_URL` to the address you open, or pass `Host` on (see [TLS, ACME & Domains](./tls-acme-and-domains.md)). A frontend on another address goes in `CORS_ORIGINS`.

### Everyone was logged out
- Changing or resetting the admin password ends every other login, and so does restoring a backup with another password. Log in again.

### A subscription link returns empty / clients show no servers
- Check the subscription isn't **expired** or **over its data limit**.
- Ensure inbounds are configured and that Xray-core is **running** — if Xray is down or has no inbounds, the link has no servers to return. See [Server & Xray](./nodes-and-agents.md).
- Confirm `APP_BASE_URL` is correct — it's the base for the `/sub/{key}` link.

### Database / migration errors on startup
- Migrations run automatically on boot; the logs will name the failing step.
- For PostgreSQL, verify `DB_*` connection settings and that the database is reachable and healthy.
- **Restore from a backup** if a migration leaves the database in a bad state — and report the issue.

## FAQ

**PostgreSQL or SQLite — which should I use?**
PostgreSQL is the default and recommended for production. SQLite is great for trials and lightweight deployments (set `DB_DRIVER=sqlite`).

**Do I have to use Telegram?**
No. The bot is optional (`TELEGRAM_ENABLED=false`). The web panel and subscription links work without it.

**Can I run without a domain?**
Yes for testing (plain HTTP on an IP), but secure cookies require HTTPS — use a domain for production.

**What's the default port?**
`9761` (`APP_PORT`).

**Where is my data stored?**
In PostgreSQL or the SQLite file (`DB_PATH`). Backups go to `BACKUP_DIR`. ACME certificates live in `ACME_CACHE_DIR`. In Docker these are named volumes / bind mounts.

**How do I update safely?**
Take a backup, deploy the new binary/image, restart. Migrations apply automatically. See [Installation → Updating](./installation.md#updating).

**Where's the metrics catalog?**
The full list of Prometheus metrics is in [`pkg/metrics/METRICS.md`](../pkg/metrics/METRICS.md).

---

Still stuck? Open an issue at [github.com/nasnet-community/nasnet-panel-linux/issues](https://github.com/nasnet-community/nasnet-panel-linux/issues) with your panel logs (redact secrets) and a description of what you expected.
