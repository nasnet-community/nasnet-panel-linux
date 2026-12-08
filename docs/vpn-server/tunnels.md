# 🚇 Tunnels

The panel uses the word for two different things:

- **SSH and MTProto tunnels**: extra servers that run on a node next to Xray. You hand them to subscriptions like inbounds.
- **Reverse tunnels**: a link between two nodes, so users who connect to one leave through the other's internet.

## SSH and MTProto tunnels

| Kind | What it is | Needs |
|------|------------|-------|
| SSH | An SSH tunnel server built into the node | Nothing extra |
| MTProto | A proxy for Telegram | The `telemt` program on the node |

Create them on a node's **Tunnels** tab. The **Tunnels** page in the sidebar lists the tunnels of all nodes, for viewing and editing.

### Create a tunnel

1. Open the node, then **Tunnels** → **New tunnel**.
2. Pick **SSH** or **MTProto**.
3. On **General**, set the **Port** and where connections leave (**Egress**):
   - **Direct**: straight out of the node. On the built-in node of a router this means through the VPN.
   - **Through Xray**: through the node's Xray routing rules and outbounds.
4. On **Configuration**, set the protocol's own options.
5. Click **Create tunnel**.

For MTProto, first install `telemt`: the **Dependencies** list under the tunnels shows what the node is missing and has an **Install** button.

The port must be free on the node. Addresses on the node itself and on its own networks are always refused as destinations.

### Hand a tunnel to users

When you create a subscription by hand, each node lists its tunnels under its inbounds. A tunnel then follows the subscription: pausing, expiry, the traffic limit and renewal all apply, and the tunnel's traffic counts toward the subscription.

### Options worth knowing

- **SSH** → **Device-limit strategy**: when a user goes over their device limit, either the oldest device is dropped or the new one is refused.
- **MTProto** → **FakeTLS SNI domain**: the site name the proxy presents. FakeTLS needs one.
- **MTProto** → **Telegram middle proxy** and **Ad tag**: the ad tag works only through the middle proxy. Neither is available on a router's built-in node, or with **Through Xray** egress.

### Turn a protocol off

**Protocols** on the Tunnels tab turns SSH or MTProto off for the whole node. Its tunnels stop and no new ones can be made, and nothing is uninstalled. Turning it on again restores them.

## Reverse tunnels

A reverse tunnel joins a **portal** and a **bridge**. Users connect to the portal. The bridge dials the portal, and traffic the portal sends into the tunnel leaves through the bridge's internet. Because the bridge makes the connection, it needs no open port.

They are on a node's **Network** tab → **Reverse**.

### Create one

Click **Add** and choose:

- **Tunnel to another node**: both ends are nodes of this panel.
- **Tunnel to an external server**: the other end runs outside the panel. The panel gives you the config for that side, or takes its `vless://` link.

Then set:

| Field | Meaning |
|-------|---------|
| This node is the | **Portal** or **Bridge** |
| Portal inbound | The inbound the bridge dials in on. It must be an enabled VLESS inbound. |
| Bridge dials | The inbound's own address, or one of its [hosts](./hosts-and-domains.md#hosts) |
| Send these portal inbounds through the tunnel | The inbounds whose users leave through the bridge |
| Traffic leaves the bridge through | **Direct, LAN blocked**, or an outbound or balancer of the bridge |

> ⚠️ Saving restarts Xray on the nodes at both ends, so connected users drop for a moment. The same goes for rotating and deleting.

Once it exists, you can also pick the tunnel as the target of a [routing rule](./routing.md) or as a balancer candidate on the portal.

### Rules

- The portal and the bridge must be different nodes, and at least one must belong to this panel.
- A tunnel cannot be deleted while a routing rule or balancer still sends traffic to it.
- The inbounds, outbounds and hosts a tunnel uses cannot be deleted while it exists.
- **Rotate tunnel id** gives the tunnel a new id. An external bridge stays down until it runs the new config.
