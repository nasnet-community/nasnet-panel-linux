# 🚪 Inbounds

An inbound is a port on a node that clients connect to. It has a protocol, a transport and a security layer.

You don't add clients to an inbound by hand. For VLESS, VMess, Trojan, Shadowsocks and Hysteria2 the panel fills them in from your [subscriptions](./subscriptions.md).

Inbounds live under **Nodes** → a node → **Network** → **Inbounds**.

## Add an inbound

1. Click **Add Inbound**.
2. Pick a template under **Start from a template**. Eight are shown; type to search all 27.
3. Give it a **Tag**. It must be unique on the node, and routing rules and client links use it.
4. Check the **Port**.
5. Fill in what the template leaves empty (see the table below).
6. Click **Create inbound**.

The panel then rebuilds the node's whole Xray config, restarts Xray and checks that it came up. If it did not, the inbound is not saved and you get the reason, most often a port that is already in use. For the same reason you cannot create or edit an inbound while its node is unreachable.

A template never contains secrets, so these stay for you to fill:

| Template | You still need |
|----------|----------------|
| Anything with TLS, and Hysteria2 | A certificate. See [TLS certificate](#tls-certificate). |
| Anything with Reality | A key pair (**Generate key pair**), and a destination of your own. See [REALITY](#reality). |
| Shadowsocks 2022 | A base64 key of 16 bytes (aes-128) or 32 bytes: `openssl rand -base64 16` |
| WireGuard | The server's private key |
| SOCKS5 + TLS | A certificate and at least one account |

## Protocols

| Protocol | Where its clients come from |
|----------|-----------------------------|
| VLESS, VMess, Trojan, Shadowsocks, Hysteria2 | Subscriptions |
| WireGuard | Peers on the inbound |
| HTTP, SOCKS, Mixed (SOCKS+HTTP) | Accounts typed into the inbound |
| Dokodemo-door | None. It forwards to a fixed address. |

## Transport and security

Transports: TCP, WebSocket, gRPC, HTTP Upgrade, XHTTP and mKCP. Security: None, TLS or Reality.

Not every combination works:

- Reality runs only over TCP, XHTTP or gRPC.
- The `xtls-rprx-vision` flow needs TCP with TLS or Reality, or XHTTP.
- HTTP, SOCKS, Mixed and Dokodemo-door are TCP only and cannot use Reality.
- Hysteria2 runs over QUIC with TLS built in, so only the certificate settings apply.
- WireGuard has no transport or TLS settings.
- HTTP/2 and QUIC transports were removed from Xray and are refused.

> ⚠️ With security set to None, keep the inbound behind something that terminates TLS (Nginx, Caddy, a CDN), unless the protocol encrypts on its own.

## TLS certificate

A TLS inbound needs one certificate. **Certificate Source** has two choices:

- **Managed**: pick a domain you added on the [Domains page](./hosts-and-domains.md#domains). The panel copies the certificate to the node and pushes it again whenever it is renewed or replaced.
- **File Path**: paths to a certificate and key that already exist on the node.

## REALITY

REALITY borrows the TLS handshake of another site, so the inbound needs no certificate of its own. You set:

- **Destination (Dest)** and **Server Names**: the site to mirror, such as `example.com:443`, and the names clients send.
- **Key pair**: click **Generate key pair**. The private key stays on the server. The public key goes into client links.
- **Short ID**: optional. Hex, even length, at most 16 characters.
- **Fingerprint**: Chrome, Firefox or Safari. Current Xray servers accept only these three.

> ⚠️ The templates fill in `www.google.com` as a placeholder. Pick a destination of your own.

### Destination check

Not every site works as a destination. **Check destination** connects from the node to each server name and reports **Ready for REALITY** or **Not usable as a REALITY destination**. A site passes when it:

- speaks TLS 1.3,
- uses an X25519 key exchange,
- answers in one round trip (no HelloRetryRequest),
- sends no handshake record over 8192 bytes. Sites with a large certificate chain fail this.

The same check runs when you save a new or changed destination. If it fails, the dialog shows the report and a **Save anyway** button. The check is skipped when the node is offline, so check again once it is back.

You can check up to 16 server names at a time.

## Port and tag rules

- A port is 1 to 65535. The panel does not stop two inbounds from using one port: the second one fails to apply.
- **Port range** (`1000-2000` or `80,443,8080`) makes Xray listen on the range. **Port** is then only what client links carry.
- A port held by a tunnel on the node is refused.
- The tag `api` and tags starting with `tunnel-socks-` or `rvs-` are reserved.
- A tag that a routing rule or a reverse tunnel refers to cannot be renamed until that reference is gone.

## Change, disable, move, delete

Each row has a ⋯ menu.

- **Edit**: if the new settings fail to apply, the old ones are restored.
- **Disable**: the inbound leaves the Xray config and all subscription links, and keeps its clients.
- **Migrate clients…**: moves every account to another enabled inbound, then disables this one.
- ⚠️ **Delete…**: also deletes the accounts and hosts on the inbound, which the confirmation does not mention. Migrate first if you want to keep the clients.

Tick several rows to enable, disable or delete them together. **Push to Xray** rebuilds the node's config and applies it again.

## Advanced

The **Advanced** tab holds sniffing (on by default, used for domain-based routing), socket options and packet masking. The defaults are right for most setups.
