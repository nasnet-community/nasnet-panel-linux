# 🧭 Outbounds and routing

Inbounds decide how users reach a node. This page covers the other half: where their traffic leaves, and which traffic goes where.

Everything here is on **Nodes** → open a node → **Network**. Each node has its own outbounds and rules.

| Tab | What it holds |
|-----|---------------|
| **Outbounds** | The exits: direct, blocked, or through another server |
| **Subscription pools** | Exits gathered from subscription links, tested, and kept fresh |
| **Routing** | Rules that pick an exit for each connection, and balancers |
| **Reverse** | [Reverse tunnels](./tunnels.md#reverse-tunnels) |
| **DNS** | Xray's own DNS servers |
| **Settings** | How outbounds are tested |
| **Xray Config** | The configuration the node is running |

## How changes reach the node

When you save, the panel rebuilds the node's Xray configuration and sends it. The node checks it first. A configuration Xray would refuse is rejected, and the old one keeps running.

- Changing a rule or a balancer applies without a restart, on Xray 26.9.8 or newer.
- Changing an outbound restarts Xray. Connected users drop for a few seconds and reconnect.

## Outbounds

With nothing added, a node has two: `direct` sends traffic straight out, and `blocked` drops it.

### Add an outbound

Click **Add Outbound**. Then one of:

- paste a share link into **Import a share link** (`vless://`, `vmess://`, `trojan://`, `ss://`, `socks://`, `wg://`, `hy2://`), and every tab fills itself;
- pick a template, such as **VLESS + Reality** or **WireGuard · WARP**;
- or fill it in by hand.

Give it a **Tag**. Routing rules refer to the outbound by its tag.

Protocols: Freedom (direct), Blackhole (block), VLESS, VMess, Trojan, Shadowsocks, WireGuard, Hysteria2, SOCKS, HTTP, DNS and Loopback.

On the **Advanced** tab, **Proxy chaining** makes an outbound dial through another outbound.

### The default outbound

One outbound carries the **Default** badge. Traffic that no rule matches goes there. It is the first outbound in the list, so:

- with none of your own, the default is `direct`;
- ⚠️ **the first outbound you add becomes the default**, and everything unmatched starts leaving through it.

> 💡 If you only want some traffic to use a new outbound, add a Freedom outbound first and keep it at the top.

### Test an outbound

**Test** on a row, or **Test All**, checks the outbound from the node itself. **Test with speedtest** also measures speed. The row keeps the last result.

The **Settings** tab sets the test address, the time allowed and the number of retries.

### Rules

- A tag is unique on the node, and at least 2 characters.
- An outbound that a routing rule uses cannot be disabled, and one that another outbound chains through cannot be deleted.
- Renaming a tag is refused while something still refers to it.
- Deleting an outbound that a rule still points at is allowed, and then the node refuses the new configuration. Change the rule first.

On a router, the list also shows **Router outbounds**. The router makes them from your lines, and they cannot be edited here.

## Subscription pools

A pool turns subscription links into exits. The node fetches the links, tests every config, and keeps the working ones as members of a balancer. It repeats this on a schedule.

Click **Create subscription pool**:

1. **Sources**: up to 20 subscription addresses or pasted lists of links.
2. **Scanning**: how many members to keep (default 30), and how often to refresh the sources (60 minutes) and re-test the members (15 minutes).
3. **Routing**: the balancer that receives the members, and a **Fallback outbound** for when no member works.

> 💡 A pool only fills its balancer. **Traffic uses it only when a routing rule sends traffic to that balancer.**

Members appear on the **Outbounds** tab under **Pool members**, read-only. When the membership changes, Xray restarts once.

## Routing rules

Rules are checked from the top. The first one that matches decides, and traffic that matches nothing goes to the [default outbound](#the-default-outbound).

Click **Add Rule**:

- **Rule tag**: a name, unique on the node.
- **Send to**: one outbound, or a balancer.
- **When**: one or more conditions. A rule needs at least one.

| Condition | Matches |
|-----------|---------|
| Domain / geosite | A domain, or a list such as `geosite:google` |
| IP / GeoIP | An address range, or a list such as `geoip:private` |
| Port, Network, Protocol | Destination port, TCP or UDP, HTTP / TLS / BitTorrent / QUIC |
| Inbound | Traffic that arrived on certain inbounds |
| User email | Certain accounts |
| Source IP, Source port | Where the connection came from |

Drag rows to change the order, then **Save Order**.

A rule can also call a web address every time it matches (**Notify**), which is useful for abuse alerts.

### Presets

The **Presets** pane writes common rules for you: block BitTorrent, block or send direct a list of domains and addresses, force IPv4 for some domains, and send some through WARP. Preset rules run before your own.

> 💡 The WARP preset needs a WireGuard outbound tagged exactly `warp`.

### Geo lists

`geoip:` and `geosite:` conditions read two files on the node. The panel ships one regional set. For another, open the node's menu → **Update geofiles…** and choose a region, or give your own addresses. Nodes are not updated on their own.

## Balancers

A balancer spreads matching traffic across several outbounds. Create one on the **Balancers** pane, or from inside a rule.

| Strategy | Behaviour |
|----------|-----------|
| Least ping | The fastest outbound wins |
| Random | An even spread, with no measuring |
| Round robin | Each connection takes the next outbound |
| Least load | The least loaded outbound wins |

Choose the outbounds, and a **Fallback** for when none of them answers. With no fallback, the connection is dropped.

A balancer does nothing until a rule sends traffic to it. Before deleting one, repoint the rules that use it.

## DNS

By default Xray uses the node's system DNS. The **DNS** tab gives it its own servers:

- add servers from the presets (Google, Cloudflare, their DNS-over-HTTPS versions, and more) or by address;
- limit a server to certain domains;
- add **Static Hosts** to answer a name with a fixed address;
- add **FakeDNS Pools** if your setup uses FakeDNS.

With no server listed, Xray's DNS section is left out.

## Xray Config

The **Xray Config** tab shows the configuration the node is running right now.

- **Diff** compares it with what the panel would send next. **Push Config** in that dialog sends it.
- **Validate** checks your edit, and **Save & Apply** runs it.

> ⚠️ **Treat a hand edit as temporary.** The panel builds the configuration from the other tabs, so the next change there replaces what you typed. Anything you want to keep belongs in those tabs.

On the node's **Overview** tab, the **Xray process** card shows **In sync** or **Drifted**. A drifted node gets a **Push config** button.

## If something is wrong

| What you see | What to do |
|--------------|-----------|
| **Needs the node online** | The node is offline. Most actions wait for it. See [Nodes](./nodes.md#if-something-is-wrong). |
| Everything suddenly leaves through a new outbound | It became the [default](#the-default-outbound). Put a Freedom outbound above it. |
| A pool or balancer carries no traffic | No rule sends traffic to it. Add one. |
| **cannot disable: outbound … is referenced by routing rule …** | Change or remove that rule first |
| A WARP preset is refused | Add a WireGuard outbound tagged `warp` |
| A rule with a `geosite:` or `geoip:` list is refused | That list is not in the node's geo files. Use **Update geofiles…**. |
