# 🏷️ Hosts and domains

Two pages that shape what clients receive: **Hosts** decide the links in a subscription, **Domains** hold the certificates for TLS inbounds.

For the panel's own HTTPS see [Panel HTTPS](../operate/tls.md).

## Hosts

A host changes how an inbound appears in client links. It never changes the server. Use one when clients must dial something other than the node itself: a CDN name, another port, a different SNI.

- An inbound with no host gives one link, built from the inbound.
- An inbound with hosts gives one link per enabled host.
- Disable every host and the inbound falls back to its single default link.

Hosts are on **Nodes** → **Hosts**, and on each inbound's **Hosts** tab.

### Add a host

1. Click **Add Host** and pick the **Node** and **Inbound**. A host cannot move to another inbound later.
2. Fill only what should differ. Empty fields inherit from the inbound. **Fill from Inbound** copies the inbound's values in as a start.
3. Click **Create**.

The dialog shows only the fields the inbound's protocol and transport use:

| Tab | What it overrides |
|-----|-------------------|
| General | Remark, tags, priority, disabled |
| Connection | Address, port, security, SNI, fingerprint, ALPN, Reality keys |
| Transport | Host header, path, gRPC service name, XHTTP mode |
| Protocol | VLESS flow and encryption, VMess security, Hysteria2 options |
| Advanced | Fragment settings |

For a WireGuard inbound, address and port become the peer's endpoint, and the remark names the server in the subscriber's server picker.

### Order and names

Links are sorted by **Priority**, lowest first, across all inbounds. There is no drag ordering.

**Remark Template** names the link in the client app. Leave it empty for the default, `{flag} {node} | {data_left}`. Variables:

| Variable | Becomes |
|----------|---------|
| `{flag}`, `{country_code}`, `{node}` | The node's flag, country code and name |
| `{protocol}`, `{network}`, `{security}`, `{port}` | The link's own settings |
| `{data_used}`, `{data_left}`, `{data_limit}`, `{usage_percent}` | The subscription's traffic |
| `{days_left}` | Days until the end date |
| `{status_emoji}` | 🟢 active, ⏸️ paused, 🔴 expired, ⚠️ out of traffic |

### Many hosts at once

- Ctrl-click or Cmd-click cards to select them (long-press on a phone), then edit, enable, disable, tag or delete them together.
- **Templates** stores a set of fields under a name. **Apply Template** writes them to the selected hosts, and **Load from Template** fills the host dialog.

### Rules

- Deleting an inbound deletes its hosts.
- A host that a reverse tunnel dials through cannot be deleted.

## Domains

A domain here is a name plus its TLS certificate and key. A TLS inbound picks one as its **Managed** certificate (see [Inbounds](./inbounds.md#tls-certificate)). REALITY inbounds don't need one.

Domains are on **Certificates** → **Domains**.

### Add a domain

Click **Add Domain**, enter the name, then choose where the certificate comes from:

| Tab | What happens |
|-----|--------------|
| Paste PEM / Upload Files | You supply the certificate and key. |
| File Paths | The panel reads the files from its own machine. |
| Let's Encrypt, HTTP-01 | The panel gets a certificate. The name must point at the panel's machine, and TCP port 80 there must be reachable. |
| Let's Encrypt, DNS-01 | You add a TXT record at your DNS provider, then click **I've added the record — Complete**. |

The certificate must match its key and must not be expired. Wildcard names and IP addresses are not accepted.

Both Let's Encrypt tabs use the panel's own Let's Encrypt account. They work only when the panel's HTTPS mode is **Let's Encrypt** (**Settings** → **Panel** → **HTTPS**, see [Panel HTTPS](../operate/tls.md#lets-encrypt)). Otherwise they answer "ACME not configured", and you add certificates by pasting or uploading them.

The HTTP-01 challenge is always answered by the panel's machine, even when the certificate is for an inbound on another node. For a name that points at another node, use DNS-01 or supply the certificate yourself.

A DNS-01 challenge is kept in memory only. Finish it in one go: after a failed **Complete**, or a panel restart, start it again.

### Renewal

| Certificate | Renewal |
|-------------|---------|
| Let's Encrypt, HTTP-01 | ✅ Renewed automatically once 30 days or fewer are left. |
| Let's Encrypt, DNS-01 | ⚠️ Not renewed. Issue it again before it expires. |
| Your own | ⚠️ Not renewed. With the Telegram bot set up, admins get a warning 30, 7 and 1 days before it expires. |

When a certificate is renewed or replaced, the panel pushes it to every node that uses it.

### Rules

- A domain used by an inbound cannot be deleted. Detach or replace it on those inbounds first.
- If a managed certificate is missing when the panel pushes a config, the push fails and the node keeps its last working config.
- The private key is never shown again after you add it.
