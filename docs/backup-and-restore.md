# Backup & Restore

This page covers protecting your data with backups and restoring them.

## Backups

The panel can produce database backups into `BACKUP_DIR` (default `./data/backups`, bind-mounted in Docker). Backups work for both PostgreSQL and SQLite.

You can create and download backups from:

- the **panel** (Settings / Backups area), and
- the **Telegram bot** (admin backup command).

**Always take a backup before upgrading**, since schema migrations run automatically on startup.

> In Docker, make sure the `./data/backups` bind mount (and your database volume) are included in your host-level backup routine so they survive a server loss.

## Restore

Three ways: the panel's **Backup** page, `nasnet` → *Database* → *Restore*, or `nasnet restore FILE` (`--yes` skips the question).

All of them work the same way:

1. The file is checked first: the right type, readable, complete, and from a NasNet panel. A file that fails changes nothing.
2. The current data is saved as `pre_restore_…` next to your other backups.
3. The backup goes in as a whole or not at all, and the panel starts on it.
4. If anything fails, the old data comes back by itself, and the message says so.

A backup with another admin password logs everyone out; log in with the password from the backup.

- For **SQLite**, a restore swaps the database file and the process restarts. Because a restored database may carry deployment-specific settings (URLs, ports, tokens) from a *different* server, the panel drops a reseed marker and, on the next start, re-applies your local environment settings over the restored values — so your current `.env` wins for deployment-specific keys. This prevents a restored backup from pointing your panel at the wrong URL.
- For **PostgreSQL**, the backup is a plain SQL dump, as the panel and `pg_dump` without `-F` make it. It is loaded in one transaction. `pg_restore` formats aren't supported.

## After an uninstall

Uninstalling saves the database, `.env`, certificates and backups to `/var/backups/nasnet-panel/DATE`, readable by root only. The next install on the machine offers to use them; in a script, add `--use-copy`. Delete the folder when you no longer need it.

After any restore, verify your `APP_BASE_URL` and admin credentials.

## Disaster-recovery checklist

- [ ] Database backups are produced regularly and copied **off** the server.
- [ ] The `acme_data` volume (issued certificates) is backed up, or you can re-issue.
- [ ] Your `.env` (secrets: `JWT_SECRET_KEY`, `DB_PASSWORD`, admin hash) is stored securely.
- [ ] You've tested a restore at least once on a throwaway host.
