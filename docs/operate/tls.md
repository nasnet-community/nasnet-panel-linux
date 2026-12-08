# 🔐 Panel HTTPS

How the panel's own web address is secured. Certificates for your inbounds are a different thing: see [Hosts and domains](../vpn-server/hosts-and-domains.md).

The setting is on **Settings** → **Panel** → **HTTPS**. A change takes effect after **Restart server**, the button at the top of **Settings**.

## The four modes

| Mode | Certificate | Use it when |
|------|-------------|-------------|
| Self-signed | The panel makes its own | No domain. The installer's default. |
| Let's Encrypt | Free and trusted, renewed for you | The panel has a domain |
| Certificate files | Your own files | You already manage certificates |
| Off | None, plain HTTP | A reverse proxy in front handles HTTPS |

The panel serves HTTP and HTTPS on the same port. With HTTPS on, a plain `http://` visit is sent to `https://`.

## Self-signed

Browsers cannot verify a certificate the panel made itself, so each device warns on its first visit. Check that you reached your own panel: compare the SHA-256 fingerprint the browser shows with the one on the **HTTPS** card. `nasnet config` prints the same fingerprint.

- The certificate renews by itself.
- Subscription links stay on plain HTTP, so VPN apps can fetch them.
- ⚠️ **Make a new certificate** replaces it. Every device warns again, and one-line node install commands copied earlier stop working.

## Let's Encrypt

You need:

- a domain that points at the server,
- port 80 on the server reachable from the internet, at first issue and at every renewal,
- an email address.

The domain is taken from `APP_BASE_URL` in `.env`, which must be an `https://` address. The installer sets all of this with `--domain` and `--email`.

To switch an existing install: set `APP_BASE_URL=https://your.domain:port` in `.env`, choose **Let's Encrypt** on the card, enter the **Account email**, save, and restart.

The certificate renews by itself, without a restart.

> ⚠️ **If the certificate cannot be issued, the panel does not start.** It will not fall back to plain HTTP. Check the DNS record and port 80 before you switch.

> 💡 **Staging** uses Let's Encrypt's test servers, which is useful for a first try: the certificate is not trusted by browsers, but the limits are generous.

In Docker, start with `-f docker-compose.acme.yml` as well, which publishes port 80.

## Certificate files

Choose **Certificate files** and give the full paths of the certificate and the private key on the server. **Test certificate** loads them and shows the names and expiry date before you save.

The files are read when the panel starts. After each renewal, restart the panel. The card tells you when a newer certificate is waiting on disk.

> ⚠️ If the files cannot be read, the panel does not start.

## Behind a reverse proxy

1. Set **Mode** to **Off** and restart. Otherwise the panel answers the proxy's plain requests with a redirect to HTTPS.
2. Point the proxy at the panel's port: 9761 on a router, or the port in `nasnet config`.
3. Set `JWT_COOKIE_SECURE=true` in `.env`, so login cookies are sent over HTTPS only.
4. Set **Base URL** in **Settings** → **URLs & endpoints** to the public address.

> 💡 Forward `/sub/` too: subscription links live at the root, outside the panel path.

## Status

The card shows what is being served: **Serving … · expires …**, or **Serving plain HTTP**.

**Serving plain HTTP: the certificate didn't load** means the self-signed certificate could not be set up. The panel stays reachable over HTTP, and the reason is shown beside it.

## If the panel does not come back

After a restart with a bad certificate setting, **Settings** says **The panel hasn't come back after 90 seconds**. On the server:

```bash
journalctl -u nasnet-panel -n 50
```

| Log line | Cause |
|----------|-------|
| `failed to obtain panel TLS certificate` | Let's Encrypt could not reach the server on port 80, or the domain does not point here |
| `APP_BASE_URL must be an HTTPS URL with a hostname` | Fix `APP_BASE_URL` in `.env` |
| `failed to load panel TLS certificate and key` | A wrong path, or files the panel cannot read |
| `address already in use` | Another program holds the panel's port |

Fix the cause and run `sudo systemctl restart nasnet-panel`.
