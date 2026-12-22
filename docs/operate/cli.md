# ⌨️ The nasnet command

The installer puts a `nasnet` command on the machine. Run it for a menu that covers everyday upkeep:

```bash
nasnet
```

Move with the arrow keys, select with Enter, go back with `q` or Esc. It asks for sudo when needed.

> 💡 A Docker install has no `nasnet` command. Run `bash nasnet-tool.sh` from the folder you cloned.

## The menu

| Item | What is in it |
|------|---------------|
| Setup Wizard | **Change URLs**, **View Config** and other setup steps |
| Auto-Update (Release) | Updates the panel to the newest release |
| Update | For installs built from a git checkout: pull, rebuild, restart |
| Systemd Services | Status, logs, start, stop, enable at boot |
| Database | **Create Backup**, **Restore Backup**, **List Backups**, **Open DB Shell** |
| Monitoring | **Health Check**, **System Info**, **Disk Usage** |
| Security | **Reset Admin Password** |
| Maintenance | Clean old journal logs and old backups |
| Uninstall | Saves your data, then removes the panel. See [Uninstall](../installation.md#uninstall). |

The title shows the installed version, and says when a newer one is available.

## Common tasks

### Find the panel address again

```bash
nasnet config
```

It prints the login address with its random path, the username, the certificate fingerprint, and the configuration with secrets hidden.

### Reset the admin password

`nasnet` → **Security** → **Reset Admin Password**. Enter the new password twice, at least 6 characters. It works at once, with no restart.

### Update

```bash
nasnet auto-update
```

This is the same updater as **Settings** → **Updates** in the panel: it backs up the database, swaps the version, and puts the old one back if the new one does not come up healthy. See [Updates](./updates.md).

On a machine without internet access, update from an [offline bundle](../installation.md#offline-bundle):

```bash
nasnet auto-update --file nasnet-panel-offline-linux-amd64.tar.gz
```

### Back up and restore

`nasnet` → **Database** → **Create Backup** writes a file to `/usr/local/nasnet-panel/data/backups`.

To keep a copy somewhere else, this writes the database and `.env` to one file. It holds your secrets, so only root can read it:

```bash
nasnet backup --output nasnet-backup.tar.gz
```

**Restore Backup** replaces the current database with the one you pick, after you type `RESTORE`. It makes a safety backup first. See [Backup and restore](./backup.md).

### Logs and status

```bash
journalctl -u nasnet-panel -f      # follow the panel's log
systemctl status nasnet-panel
```

The same is under `nasnet` → **Systemd Services** → **View Logs** and **View Status**.

## Commands without the menu

| Command | Does |
|---------|------|
| `nasnet install [options]` | Installs, or re-runs the install with the saved settings |
| `nasnet auto-update` | Updates to the newest release. `--file BUNDLE.tar.gz` uses an offline bundle, `--yes` does not ask. |
| `nasnet backup --output FILE.tar.gz` | Saves the database and `.env` to a file |
| `nasnet check` | Says whether this machine can be a router, and what is installed, as JSON. Changes nothing. |
| `nasnet config` | Shows the address and configuration |
| `nasnet restore FILE` | Puts a database backup back. `--yes` skips the question. |
| `nasnet uninstall` | Saves the data, then removes the panel. `--yes` does not ask. See [Uninstall](../installation.md#uninstall). |
| `nasnet --help` | Lists commands and install options |

Add `--progress` to `install`, `auto-update`, `backup` or `uninstall` when a program runs them: nothing is asked, and each step prints a line starting with `@nasnet` and a JSON object.

The panel binary has a few commands of its own, at `/usr/local/nasnet-panel/bin/nasnet-panel`:

| Command | Does |
|---------|------|
| `nasnet-panel update check` | Looks for a newer release |
| `nasnet-panel update apply` | Updates. `--file bundle.tar.gz` uses an offline bundle. |
| `nasnet-panel update rollback` | Goes back to the version before the last update, within 7 days |
| `nasnet-panel hash-password <password>` | Prints a bcrypt hash for `.env` |
| `nasnet-panel net rollback` | Router: reverts the last network change that is still waiting |
