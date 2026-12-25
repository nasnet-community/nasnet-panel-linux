# Monitoring & Alerting

NasNet Panel ships with first-class observability: **Prometheus metrics**, a rule-based **alert engine**, multi-channel **notifications**, an **audit log**, and in-app **support chat**.

## Prometheus metrics

The panel exposes Prometheus metrics at `METRICS_PATH` (default `/metrics`), all under the `nasnet_` namespace.

Metrics are off on a new install. Turn them on with **Settings → Logging & metrics → Prometheus**; it works right away, and an endpoint that is off answers 404.

**Who can read them**

- Without a username and password: only this machine, for example `curl -k https://127.0.0.1:9761/metrics`. The panel goes by the connection itself, so requests that come through a reverse proxy don't count as this machine. If your proxy adds no forwarding headers and rewrites `Host` to `127.0.0.1`, don't let it pass `/metrics`, or set a password.
- With a username and password: anyone who has them. Set them in Settings or in `.env`, then restart the panel:

```dotenv
METRICS_PATH=/metrics
METRICS_USERNAME=prometheus
METRICS_PASSWORD=change-me
```

> **Full catalog:** the complete metric reference — every metric, its labels, and how it's collected — lives in [`pkg/metrics/METRICS.md`](../pkg/metrics/METRICS.md).

What's measured, at a glance:

| Group | Examples |
|-------|----------|
| **HTTP** | request totals, latency histogram, in-flight requests |
| **Business** | users, subscriptions |
| **Server (Xray & host)** | host CPU / memory / disk, active connections, traffic, online users, Xray core uptime |
| **Provisioning** | queue depth, tasks processed (success/failure) |
| **Certificates** | seconds until expiry, per domain |
| **Database** | connection-pool usage |
| **Scheduler** | per-task duration and error counts |
| **Event bus** | events published, active subscribers |

### Runtime toggle

The switch in Settings turns collecting and the endpoint on or off **without a restart**. `METRICS_ENABLED` in `.env` only sets where the switch starts on a new install.

### Bundled Prometheus

The Docker Compose stack includes a Prometheus container preconfigured to scrape the app. It honors a few Compose-only variables: `PROMETHEUS_PORT` (default `9090`), `PROMETHEUS_RETENTION` (`15d`), `PROMETHEUS_SCRAPE_INTERVAL` (`5s`), and `PROMETHEUS_TARGET`. The panel makes a password for it and shares it through a volume, so it can read the metrics without opening them to anyone else; turn metrics on in Settings and it starts collecting. If you set `METRICS_USERNAME`/`METRICS_PASSWORD` in `.env`, it uses those instead.

Prometheus itself has no login, so its port is published on `127.0.0.1` only. To open it from another computer, use an SSH tunnel: `ssh -L 9090:127.0.0.1:9090 you@server`. Point Grafana at this Prometheus to build dashboards.

## Alerting

The built-in **alert engine** evaluates rules against the event stream and the periodic stats, and fires when conditions are met.

- **Default rules** are seeded on first start (idempotent), giving you a useful starter set to enable (e.g. Xray crash loop, high CPU, high disk).
- Rules have **state** (so the engine knows when a condition starts and clears) and produce **events** you can review in the panel.
- When a rule fires it publishes a `system.alert` event, which flows to the notification dispatcher.

Manage and tune rules from the panel's **Alerts** area.

## Notifications

The notification dispatcher routes events (and alerts) to whichever channels you enable in Settings:

| Channel | Notes |
|---------|-------|
| **Telegram** | Sends to admins via the bot (requires the bot enabled). |
| **Discord** | Posts to a Discord webhook. |
| **Webhook** | POSTs a JSON payload to any URL you provide. |

Common notifications: Xray down/recovered, subscription created/expiring/expired, and system alerts.

## Audit log

Every administrative action (settings changes, subscription edits, server & Xray operations, backup & restore, …) is written to an **audit log** you can browse and search in the panel. This is your record of *who did what, when*.

## Support chat

The panel includes an in-app **support chat** so users and admins can message each other over WebSockets, with message reactions. Old messages are cleaned up on a schedule. It's a lightweight alternative to running a separate helpdesk.

## Health endpoint

The panel serves a readiness probe at **`/health/ready`** (used by the Docker health check). Point your uptime monitor or load balancer at it.
