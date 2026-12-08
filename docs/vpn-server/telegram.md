# 🤖 Telegram bot

The bot is optional. It gives your users their subscriptions in Telegram, sends them reminders, and gives admins a few controls and alerts.

## Turn it on

The token and the on/off switch live only in the panel's `.env` file. Changing them needs a panel restart.

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Set these in `.env`:

   ```dotenv
   TELEGRAM_ENABLED=true
   TELEGRAM_BOT_TOKEN=123456:ABC...
   ADMIN_IDS=11111111,22222222
   ```

   `ADMIN_IDS` holds the numeric Telegram IDs of the admins, separated by commas.
3. Restart the panel.

**Settings** → **Telegram & alerts** → **Bot** then shows **Running as @yourbot**.

| Status | Meaning |
|--------|---------|
| 🟢 Running as @… | Working |
| 🟡 Connecting to Telegram… | Telegram is not reachable yet. The panel keeps retrying and works normally meanwhile. |
| 🔴 Telegram refused the token | Fix `TELEGRAM_BOT_TOKEN` and restart the panel. |
| ⚪ Turned off in .env | `TELEGRAM_ENABLED` is not `true`. |

The **Answering** switch on the same card pauses the bot without a restart. While it is off the bot ignores everyone, admins included.

### Polling or webhook

| `BOT_MODE` | How it works | Needs |
|------------|--------------|-------|
| `polling` (default) | The bot asks Telegram for new messages. | Nothing |
| `webhook` | Telegram calls the panel. | `WEBHOOK_URL`, an HTTPS address that reaches port 8081 on the panel's machine |

> 💡 Use polling unless you have a reason not to.

### If the server cannot reach Telegram

The bot uses the panel's outbound proxy when one is set in **Settings** and **Telegram** is ticked among its uses. Without one, the **Legacy proxy** fields on the Bot card take a SOCKS5 proxy. Proxy changes apply after a panel restart.

## What users can do

Users start the bot with `/start`. It speaks English and Persian (`/language`).

Under **My Subs** a user can, for each subscription:

- get a single config, all configs, or the subscription link,
- show a QR code,
- add WireGuard devices,
- rename it,
- regenerate its key, which replaces its links.

**Support** shows the text from **Settings** → **Support contact**. It is not a live chat.

### Reminders

Users get a message:

- 7, 3 and 1 days before a subscription ends, and when it ends,
- at 50, 75, 90 and 100 percent of their traffic.

A subscriber who has never used the bot can turn these on from their subscription page with **Connect Telegram**.

## What admins can do

Admins are the IDs in `ADMIN_IDS`. `/admin` opens the admin menu:

| Button | Does |
|--------|------|
| Admin Stats | Totals for users, subscriptions and traffic |
| Users, Accounts | Look up users and subscriptions, set or add traffic, set or extend the end date |
| Servers | Node status, inbounds and outbounds |
| TLS Certs | The same certificates as the [Domains page](./hosts-and-domains.md#domains) |
| Broadcast | A message to all users |

> 💡 Add nodes in the web panel rather than in the bot. Only the web panel gives you the install command.

## Alerts

**Settings** → **Telegram & alerts** also decides where admin alerts go and which events send one.

- **Alert channels**: Telegram (the chats in `ADMIN_IDS`), a Discord webhook, and a generic webhook with an optional signing secret.
- **Alert events**: servers going online or offline, Xray down or recovered, subscriptions created, renewed, cancelled or expired, panel updates, and more. Tick the ones you want.

See [Monitoring](../operate/monitoring.md) for alert rules.
