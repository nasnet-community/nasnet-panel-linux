# 🔎 DNS

DNS turns a name like `example.com` into an address. The box does it for every device at home. The **DNS** tab shows who answers, how fast, and lets you choose other servers. It is there in Advanced mode.

You don't have to open it. Without any choice of yours the page says **Automatic**, and everything works.

## Two kinds of names

| Names | Asked | Automatic uses |
|-------|-------|----------------|
| **Domestic sites**: names ending in `.ir` or `.ایران` | Over the home internet line | `217.218.127.127` and `217.218.155.155`, or the server set for the line on the [WAN](./wan.md) tab |
| **Foreign sites**: everything else | Through the VPN | `1.1.1.1` and `8.8.8.8`, or the server that comes with the VPN |

Automatic always has a backup, so one silent server doesn't stop your sites:

- The two servers in the table are asked at the same time, and the first answer counts. The page shows both as **In use**.
- A server that you set for a line, or that came with the VPN, is always asked first. The backup answers only when it is silent for a second. A line with two servers of your own gets no third one.

The backup is asked the same way as the first server: for foreign sites only through the VPN.

Names of foreign sites are never asked over the home internet line. While the VPN is down they get no answer, and domestic sites keep opening.

While every home internet line is down, domestic names go through the VPN if [that is allowed](./overview.md#when-the-domestic-line-is-down). They come back by themselves.

## Choose servers

Click **Change** next to **Foreign sites** or **Domestic sites**, then **Choose servers**. You can have up to four for each. Pick from **Known servers**, or type one:

| You type | It is asked |
|----------|-------------|
| `9.9.9.9` or `9.9.9.9:5353` | The plain way |
| `tls://dns.quad9.net` | Encrypted, DNS over TLS (DoT) |
| `https://dns.quad9.net/dns-query` | Encrypted, DNS over HTTPS (DoH) |

**The VPN's own server** is on the list for foreign sites too, for example as the last one.

- The first server that works is used. When it is silent for a second, the next one is asked. After two misses in a row it moves to the back, until it answers twice again.
- **Check all** asks each server now, over the same line it would really use.
- Your list replaces the DNS servers set for each line on the WAN tab, for the devices at home. **Automatic** goes back to those.

Before anything changes, the box asks every new server. If one doesn't answer, or a domestic server is on the foreign list, you see it and type `CONFIRM` to go on anyway. Then you have 90 seconds for **Keep it**. Otherwise the old servers come back by themselves. See [Keep or revert](./overview.md#keep-or-revert).

## Test a name

Type a name and click **Test**. The first line is what a device at home gets. Below it is the answer of each server on its own. A foreign name is asked only through the VPN here too.

"No such name" means the server works and the name doesn't exist. "No answer" means the server is silent.

## Names at home

Give your own devices a name, such as `nas.home` for `10.77.0.20`. `*.nas.home` covers `nas.home` and every name under it. Names work as soon as you save, up to 500 of them. The box answers them itself and asks nobody.

A name of a real site works too, and then opens your address instead of the site at home.

On a [guest network](./wifi.md#guest-networks) none of these names exist, nor do the names of devices, nor does a lookup of an address at home. A guest gets no answer from outside either that points to a private address.

## Wi-Fi networks of another type

Networks you [added](./wifi.md#more-networks), guests too, get names the way they get the internet:

| Internet | Names are asked |
|----------|-----------------|
| Same as home | Like at home: domestic sites over the home line, foreign sites through the VPN |
| VPN only | All through the VPN, at the servers for foreign sites |
| Domestic only | All over the home line, at the servers for domestic sites |

Your servers, Family DNS and ad blocking apply to them too. Family DNS covers the servers for foreign sites, so it does nothing on a Domestic only network.

## For the whole home

- **Family DNS** puts servers in front that don't answer for adult sites. Your own list is kept and comes back when you turn it off. It covers foreign sites, for devices at home and guests.
- **Block ads** loads a public list of ad names ([StevenBlack/hosts](https://github.com/StevenBlack/hosts), MIT licence) through the VPN, and renews it once a week. Names on it lead nowhere. If the list can't be loaded it stays off, or the last list stays in use.
- **Kept answers** are the answers the box remembers for a while. **Clear** makes it ask again. A device can still remember an old one itself.

## Devices with DNS servers of their own

A device that asks another DNS server, such as `8.8.8.8`, is answered by the box all the same. Nothing to set on the device.

Encrypted DNS inside an app or browser can't be read by the box. It is treated like any other traffic: it goes through the VPN, or over the home line when its server has a domestic address. DNS over TLS always goes through the VPN. Family DNS, ad blocking and your names at home don't apply to it. Turn off "secure DNS" in the browser if you need them there.

## Privacy

The box keeps no list of the names your devices ask. The names you test here aren't stored either.

## Under the hood

dnsmasq answers the devices, as before. In Automatic, dnsmasq asks the two servers directly. With servers of your own, or one that came with the VPN or was set on the WAN tab, it hands the names to `nasnet-dns.service`, a small part of the panel's own program, which adds the order, the switch to the next one, and encryption. It listens only inside the box, at `127.53.0.1` and `127.53.0.2`, and keeps running while the panel restarts.

Guests, and networks that are VPN only or Domestic only, have a small dnsmasq of their own, `nasnet-names@…`, which runs only while there is such a network. If it isn't running, those devices get no names at all rather than the home's.

## If something is wrong

| You see | Do this |
|---------|---------|
| Foreign sites don't open, the page says the VPN is down | Check the [VPN](./vpn.md) section on the WAN tab. |
| "No valid certificate" | The name you typed isn't the one the server has. Check it, and check the date and time of the box. |
| "Refuses to answer" | This server doesn't take questions from your line. Choose another. |
| A site stays blocked after turning off **Block ads** | Wait a minute, or restart the browser. |
| "Not running" | Run `journalctl -u nasnet-dns` on the box. |
| Only guests get no names | Run `journalctl -u "nasnet-names@*"` on the box. |
