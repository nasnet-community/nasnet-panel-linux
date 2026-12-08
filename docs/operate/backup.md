# 💾 Backup and restore

A backup is a copy of the panel's **database**: users, subscriptions, nodes, settings and history.

> ⚠️ **A backup does not include `.env`** or certificate files you supplied yourself. Keep a copy of `/usr/local/nasnet-panel/.env` somewhere safe as well.

## Back up now

Open **Settings** → **⋯** → **Backups**, and click **Create Backup Now**.

The backup appears under **Backup History**, where you can **Download** it. Files are kept on the server in `/usr/local/nasnet-panel/data/backups`.

## Scheduled backups to Telegram

**Settings** → **Data** → **Backups**:

| Setting | Meaning |
|---------|---------|
| Scheduled | Turns it on |
| Every | Hours between backups. Default 24. |
| Keep | Copies to keep on the server. Default 7. 0 keeps all. |
| Send to | A Telegram chat ID. Empty sends to the bot's admins (`ADMIN_IDS`). |
| Passphrase | Encrypts the file that is sent. Required. |

Each run writes a backup on the server and sends an encrypted, compressed copy on Telegram. The message includes the command to decrypt it:

```bash
age -d backup_….sql.gz.age | gunzip > backup_….sql
```

Good to know:

- The bot must be running. See [Telegram bot](../vpn-server/telegram.md).
- Telegram refuses files over 50 MB. A larger backup stays on the server and the admins are told.
- ⚠️ Changing the passphrase does not change files already sent. Keep old passphrases.
- A bot admin can ask for a backup at any time with `/backup`.

## Restore

On the **Database Backup** page, click the restore icon on a backup, or drop a backup file on **Restore from Backup** (up to 500 MB). Type `RESTORE` to confirm.

- ⚠️ A restore **replaces everything** in the database.
- The panel makes a safety backup first (`pre_restore_…`).
- The panel restarts afterwards.

A backup restores only onto the same kind of database it came from, SQLite or PostgreSQL.

After a restore, the addresses, HTTPS settings and ports from this server's `.env` are applied again, so a backup moved to another server works at that server's address. Check **Settings** → **Panel** afterwards: **Reverse connections** and **Prometheus** may need switching back on.

## From the terminal

`nasnet` → **Database** has **Create Backup**, **List Backups** and **Restore Backup**. See [The nasnet command](./cli.md).

On a SQLite install, backups made there are `.db` files. They are restored from the same menu, and do not show on the panel's page.

## Move to another server

1. Install the same version on the new server, with the same database type.
2. Download a backup from the old panel.
3. Restore it on the new panel.
4. Open [Nodes](../vpn-server/nodes.md) and check that each node comes back online. Nodes that dial in to the panel (Reverse) keep dialling the old address: keep the same domain, or reinstall their agent.

## Settings export

**Settings** → **⋯** → **Export settings** downloads the settings alone, with secrets hidden. **Import settings…** shows what would change before applying. It is a way to copy settings between panels, not a backup.
