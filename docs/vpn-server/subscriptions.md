# 👥 Users and subscriptions

A VPN server hands out access as **subscriptions**. This page covers creating them, the link you give the customer, and what each status means.

## The three words

| Word | Meaning |
|------|---------|
| User | A customer. Users are keyed by their Telegram ID, and a subscription does not need one. |
| Subscription | One customer's access: a label, a data limit, an end date, and a link. |
| Account | One login on one inbound. A subscription holds one account for every inbound you gave it. |

They are under **Customers** in the sidebar: **Users**, **Subscriptions**, and **Accounts** under it.

## Create a subscription

You need at least one [inbound](./inbounds.md) or [tunnel](./tunnels.md) first.

Open **Subscriptions** and click **New Subscription**. The wizard has four steps:

1. **Servers**: tick the inbounds and tunnels this subscription may use, on any node.
2. **User**: **No User**, an **Existing** user, or a **New User**. You can link a user later.
3. **Configure**: a **Label**, a **Data Limit** (default unlimited), an **Expiration** date (default none), and **Max Devices**.
4. **Review**, then **Create Subscription**.

The subscription is active at once. Copy its link from the row and send it to the customer.

**Max Devices** counts the WireGuard devices a customer may add on their page. 0 means no limit. It does not limit other protocols.

## The subscription link

The link is `{Base URL}/sub/{key}`. The Base URL comes from **Settings** → **URLs & endpoints**, so set it to the address customers can reach.

- In a VPN app, the link returns the list of connections. Apps refresh it every hour.
- In a browser, the same link opens the [customer's page](#the-customers-page).
- The link works only while the subscription is **active**. Otherwise apps get "not found".
- It lives at the root of the site, not under the panel's hidden path.

Each connection in the list comes from one [host](./hosts-and-domains.md) of one inbound. Supported apps include v2rayNG, v2rayN, Streisand, Shadowrocket, V2Box and Quantumult X. There is one list format; Clash and sing-box profiles are not generated.

## Statuses

| Status | Why | To bring it back |
|--------|-----|------------------|
| 🟢 Active | Working | |
| ⏸️ Paused | You paused it, or the user is banned | **Resume**, or unban the user |
| 🔴 Expired | The end date passed | **Extend**, or set a later end date |
| ⚠️ Data exhausted | The data limit is used up | **Add data**, or raise or clear the **Data limit** |
| ⚫ Cancelled | You revoked it | Nothing. Create a new one. |

The panel checks dates and limits every 30 seconds. When a subscription stops, its accounts are removed from the nodes, and they return when it is active again.

💡 Two things that surprise people:

- **Reset usage** sets the counter to zero but does not revive a subscription that ran out of data. Use **Add data** for that.
- **Extend** adds days to the old end date, not to today. For a subscription that expired long ago, set a new end date instead.

## Change a subscription

Click a row to open its details, or use the row menu.

| Action | Effect |
|--------|--------|
| **Pause** / **Resume** | Switches access off and on. The switch in the **On** column does the same. |
| **Extend** | Adds days to the end date |
| **Add data** | Raises the data limit. Usage so far stays counted. |
| **Data Limit** | Sets a new limit. 0 means unlimited. |
| **Reset Usage** | Sets data used back to zero |
| **Device Limit** | Changes the WireGuard device limit. Existing devices stay. |
| **Assign inbound** / **Assign tunnel** | Adds or removes what the subscription can use |
| **Regenerate link** | Makes a new link. The old link stops; connections already imported keep working. |
| **Account UUID** | Changes the credentials on every account. Every device must refresh the subscription. |
| **Revoke** | ⚠️ Ends access for good. The record stays. |
| **Delete Permanently** | ⚠️ Removes the subscription and its accounts |

Select several rows to pause, resume, revoke or delete them together, or to add and remove **Inbounds** on all of them. Bulk actions take up to 100 subscriptions at a time.

## Users

**Users** lists your customers. There is no "add user" button. A user appears when:

- they start your [Telegram bot](./telegram.md),
- you choose **New User** in the subscription wizard, or
- a Telegram chat ID is saved for a subscription.

The tabs sort them: **Active**, **Ending soon** (7 days or less left, or 80% of the data used), **Lapsed**, **Never subscribed**, **Banned**.

From a user's row or page you can create a subscription for them, copy their link, message them on Telegram, and:

- **Ban**: the bot ignores them, notices stop, and their active subscriptions are paused. **Unban** resumes those. Time lost is not added back.
- **Make bot admin**: gives their Telegram account the bot's admin commands. It does not give panel access.

**Export CSV** downloads the list.

## The customer's page

Opening the link in a browser shows the customer:

- status, data used and time left,
- each server with a copy button and a QR code,
- **Add to app**, which imports the subscription into their VPN app in one tap,
- **WireGuard devices**, when the subscription includes a WireGuard inbound: they add a device and download its config, up to the device limit,
- their SSH and Telegram proxy details, when the subscription has tunnels,
- **Notifications**: they can connect Telegram to hear before the plan ends or the data runs out.

The page opens for any status, so a customer can see why access stopped.

### Password

The page has no password by default. To require one for every subscription, turn on the password in **Settings** → **Subscription page**. In a subscription's details, **Panel Security** overrides that for one subscription: **Default**, **Custom** (its own password) or **Disabled**.

A customer stays signed in for 24 hours, or 30 days with **Remember me**.

## Accounts

**Accounts** lists every account on every inbound. Most belong to a subscription and follow it.

You can also add a **Manual Account**: one login on one inbound, not tied to a subscription. The email must be unique on that inbound.

Deleting an account that belongs to a subscription can leave the subscription in a broken state. To take an inbound away from a subscription, remove it in the subscription's details instead.

## Who visited what

**Access Logs** and **Access History** show which sites a subscription reached. Both need **Access-log capture** switched on for the node. See [Monitoring](../operate/monitoring.md#access-logs-and-history).
