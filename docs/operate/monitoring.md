# 📊 Monitoring

Where to look when you want to know what the panel and its nodes are doing.

| Page | Answers |
|------|---------|
| **Dashboard** | Is everything up? Traffic, users online, activity |
| **Nodes** → a node → **Overview** | One node's load, Xray state and uptime |
| **Alerts** | What should wake me up |
| **Access Logs**, **Access History** | Which sites a subscription reached |
| **Audit Log** | Which admin did what |

## Alerts

Alerts are sent to the bot's admins on Telegram, and to Discord or a webhook if you add one.

### Rules

The **Alerts** page lists five rules. Flip a rule's switch to turn it on.

| Rule | Fires when | On by default |
|------|-----------|---------------|
| Node offline | A node has been unreachable for 3 minutes | ❌ No |
| Xray crash loop | Xray crashed 5 times in 5 minutes | ❌ No |
| High CPU | CPU is over 90% for 5 minutes | ❌ No |
| High disk | A disk is over 90% full | ❌ No |
| Reverse tunnel down | A reverse tunnel has been down for 3 minutes | ✅ Yes |

**Threshold** changes a rule's numbers and its cooldown, the minimum time between repeats. **Test** sends a test alert. A node you put in maintenance or disabled does not fire.

When the problem ends, a "Recovered" message follows. **Recent Events** lists the last 100.

### Channels

**Settings** → **Telegram & alerts**:

- **Alert channels**: Telegram goes to the admins in `ADMIN_IDS`. Add a **Discord** webhook address or your own **Webhook** address here. A **Signing secret** signs each webhook delivery with HMAC-SHA256, in the `X-Signature-256` header.
- **Alert events**: a grid of events and channels. Tick what each channel should receive.

> ⚠️ Rule alerts arrive under the event **System alert**. It is ticked for Telegram by default and **not** for Discord or Webhook, so tick it there after adding one.

Other events you can send: server online and offline, Xray down and recovered, subscription created, renewed, cancelled and expired, new user, and panel updates.

Telegram alerts need the [bot](../vpn-server/telegram.md) running.

### When Xray keeps crashing

**Settings** → **Nodes** → **Xray monitoring** decides when repeated crashes count as a crash loop (**Crash loop at**, default 3) and holds **Auto-disable**, which is off by default.

## Access logs and history

Both show which destinations a subscription connected to. Both need **Access-log capture** switched on for the node: open the node → **Settings** → **Xray logging**. It is off by default.

| | Access Logs | Access History |
|---|-------------|----------------|
| Shows | The most recent connections, live | Hourly summaries |
| Kept | On the node, in memory | In the panel, 30 days by default |
| Delay | None | An hour appears about 90 minutes later |
| Use it to | Watch what is happening now | Find who reached a domain or address, or review one subscription |

In **Access History**, search for a domain or address, or pick a subscription. Narrow by time range and node.

Change how long history is kept in **Settings** → **Data** → **Retention**.

## Audit log

**Audit Log** records admin actions: logins, password changes, settings changes, subscription changes, bans, backups and restores, and panel updates. Each entry has the time, the actor, the action and the address it came from.

Entries are kept 90 days by default.

## Logs

```bash
journalctl -u nasnet-panel -f            # follow
journalctl -u nasnet-panel -n 100        # the last 100 lines
journalctl -u nasnet-panel -p err -n 50  # errors only
```

Set how much the panel logs in **Settings** → **Panel** → **Logging & metrics** → **Log level**. It applies at once.

A node's Xray log is on the node's **Logs** tab.

## Health checks

For an uptime monitor:

| Address | Returns |
|---------|---------|
| `/health` | `{"status":"ok"}` when the panel is running |
| `/health/ready` | The same, and checks the database. 503 when it is unreachable. |

Both sit at the root of the site, outside the panel path. With a self-made certificate they answer over plain HTTP as well.

## Prometheus

The panel can serve metrics at `/metrics`. Turn them on in **Settings** → **Panel** → **Logging & metrics** → **Prometheus**. They are off by default, and the switch works at once.

**Without a metrics user and password, only the panel's own machine can read them**, for example `curl -k https://127.0.0.1:9761/metrics`. Requests that come through a reverse proxy don't count as this machine. To read them from elsewhere, set **Metrics user** and **Metrics password** on the same card, then restart the panel.

> 💡 If your proxy adds no forwarding headers and rewrites `Host` to `127.0.0.1`, don't let it pass `/metrics`, or set a password.

Metric names start with `nasnet_`. They cover HTTP requests, users and subscriptions, each node's CPU, memory, disk, connections and traffic, certificate expiry, and the database.

A Docker install starts a Prometheus container alongside the panel. The panel makes a password for it, so it can read the metrics without opening them to anyone else. Prometheus has no login of its own, so its port 9090 answers on the host only. From another computer, use an SSH tunnel: `ssh -L 9090:127.0.0.1:9090 you@server`. Other installs bring their own Prometheus.

## How long data is kept

**Settings** → **Data** → **Retention** shows each kind of history, its size, and how long it is kept. 0 keeps it forever. **Run cleanup now…** applies the limits at once.

| Data | Default |
|------|---------|
| Node statistics | 30 days |
| Access history | 30 days |
| Connected addresses per subscription | 30 days |
| Audit log | 90 days |
| Alert events | 180 days |
| Daily traffic and usage | 365 days |
