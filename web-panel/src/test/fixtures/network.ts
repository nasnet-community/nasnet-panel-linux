import type { HealthSample, RouterHealth, TunnelHealth, UplinkHealth } from "@/lib/types/health"
import type {
    DomesticList, LANDevice, LANDeviceList, LANView, NasNetVPN, NetworkApply, NetworkInterfaceView, NetworkState, PortForward,
    RadioView, TunnelStatus, VPNPoolStatus, VPNProfile, WifiLive,
} from "@/lib/types/network"

// The same house as in fixtures/setup: a fiber line for domestic sites and a dish for the VPN.
export const iface = (over: Partial<NetworkInterfaceView> = {}): NetworkInterfaceView => ({
    id: 1, if_name: "enp1s0", phy: "", perm_mac: "02:00:00:00:00:01", id_path: "", key: "k1", key_kind: "permaddr", source: "eth_pci",
    confidence: 100, driver: "igc", carrier: true, oper_state: "up", speed_mbit: 1000, mtu: 1500, usb_speed_mbit: 0, assignable: true,
    addrs: [], role: "unassigned", slot: "", label: "", present: true, healthy: true, ...over,
})

export const fiber = iface({ role: "wan", slot: "domestic", label: "Home fiber", addrs: ["192.168.1.34/24", "fe80::1/64"] })
export const dish = iface({ id: 2, if_name: "enp2s0", key: "k2", role: "wan", slot: "secondary", label: "Starlink", addrs: ["100.64.12.7/10"] })
export const home = iface({ id: 3, if_name: "enp3s0", key: "k3", role: "lan" })
export const spare = iface({ id: 4, if_name: "enp4s0", key: "k4", carrier: false, oper_state: "down", speed_mbit: -1 })
export const wifiCard = iface({ id: 5, if_name: "wlp5s0", key: "k5", phy: "phy0", role: "lan_member", source: "wifi_pci", speed_mbit: 0 })
export const interfaces = [fiber, dish, home, spare, wifiCard]

const samples = (ms: number): HealthSample[] => Array.from({ length: 20 }, (_, i) => ({ unix: 1_797_980_000 + i * 30, ok_ratio: 1, rtt_ms: ms + (i % 5) }))

export const uplink = (over: Partial<UplinkHealth> = {}): UplinkHealth => ({
    slot: "domestic", if_name: "enp1s0", carrier: "up", gateway: "up", internet: "up", verdict: "up", via: "", force_state: "", degraded: false,
    loss_pct: 0, median_rtt_ms: 14, targets: [{ address: "192.0.2.53:53", proto: "dns", ok: true, rtt_ms: 12 }], history: samples(12), rx_bytes: 0, tx_bytes: 0, ...over,
})
export const tunnelHealth = (over: Partial<TunnelHealth> = {}): TunnelHealth => ({
    profile_id: 1, name: "NasNet VPN", if_name: "nasnet-wg0", position: 0, in_pool: true, verdict: "up", degraded: false, loss_pct: 0, median_rtt_ms: 74,
    targets: [{ address: "1.1.1.1:443", proto: "tcp", ok: true, rtt_ms: 73 }], history: samples(70), ...over,
})
export const routerHealth: RouterHealth = {
    generated_unix: 1_797_982_000, failover_active: false, uplinks: [uplink(), uplink({ slot: "secondary", if_name: "enp2s0", median_rtt_ms: 38 })],
    vpn: { present: true, strategy: "order", carrier: "nasnet-wg0", loss_pct: 0, median_rtt_ms: 74, pool_history: samples(70), tunnels: [tunnelHealth()] },
}

const line = { label: "", table: 0, addrs: [], gateway: "", healthy: true, verdict: "up", force_state: "" }
export const networkState = {
    router_mode: true, takeover_done: true, warnings: [], pending_plan_id: 0, confirm_deadline_unix: 0, confirm_seconds_left: 0,
    uplinks: [{ ...line, if_name: "enp1s0", slot: "domestic", gateway: "192.168.1.1" }, { ...line, if_name: "enp2s0", slot: "secondary", gateway: "100.64.0.1" }],
} as unknown as NetworkState

const wireguard = { private_key: "", address: "10.9.0.2/32", peer: { public_key: "y", allowed_ips: ["0.0.0.0/0"], endpoint: "192.0.2.10:51820" } }
export const nasnetVPN = {
    id: 1, name: "NasNet VPN", source: "nasnet", type: "wireguard", enabled: true, priority: 0, weight: 1, wg_slot: 0, transport_uplink: "",
    config: wireguard, public_key: "z", created_at: "2026-12-14T18:20:00Z", updated_at: "2026-12-14T18:20:00Z",
} as unknown as VPNProfile
export const frankfurt = {
    ...nasnetVPN, id: 2, name: "Frankfurt", source: "own", priority: 1, wg_slot: null, enabled: false,
    config: { ...wireguard, peer: { ...wireguard.peer, endpoint: "198.51.100.24:51820" } },
} as unknown as VPNProfile

export const tunnel = (over: Partial<TunnelStatus> = {}): TunnelStatus => ({
    profile_id: 1, name: "NasNet VPN", if_name: "nasnet-wg0", position: 0, connected: true, handshake_age_seconds: 20, rx_bytes: 0, tx_bytes: 0,
    mtu: 1420, keepalive_seconds: 25, in_pool: true, via: { if_name: "enp2s0", label: "Starlink", key: "k2", pinned: false }, ...over,
}) as TunnelStatus
export const vpnStatus = (tunnels = [tunnel()], over: Partial<VPNPoolStatus> = {}) => ({
    tunnels, uplinks: [{ slot: "secondary", if_name: "enp2s0", label: "Starlink", key: "k2", up: true }], kill_switch: true, strategy: "order", carrier: "nasnet-wg0", ...over,
}) as VPNPoolStatus
export const nasnetReady: NasNetVPN = { status: "ready", supported: true, profile_id: 1, enabled: true, server: "192.0.2.10:51820", servers: ["192.0.2.10:51820"] } as NasNetVPN

export const lan = {
    bridge_name: "br-lan", cidr: "10.77.0.1/24", dhcp_range_low: "10.77.0.100", dhcp_range_high: "10.77.0.200", lease_hours: 12, enabled: true, input_firewall: true,
    resolver_ready: true, resolver_running: true,
} as LANView
export const domesticList: DomesticList = { failing: false, own: [{ id: 1, address: "203.0.113.0/24", note: "The bank" }] }
export const device = (over: Partial<LANDevice> = {}): LANDevice => ({
    mac: "02:11:22:33:44:01", ips: ["10.77.0.104"], hostname: "tv", vendor: "", label: "Living room TV", randomized: false, port: "enp3s0", online: true, by: "cable",
    rx_bps: 18_200_000, tx_bps: 200_000, last_seen_seconds: 3, ...over,
}) as LANDevice
export const devices: LANDeviceList = {
    devices: [
        device(),
        device({ mac: "02:11:22:33:44:02", label: "", hostname: "someones-phone", ips: ["10.77.0.112"], by: "wifi", port: "wlp5s0", rx_bps: 0, tx_bps: 0, randomized: true }),
        device({ mac: "02:11:22:33:44:03", label: "Garage camera", ips: [], by: "", online: false, rx_bps: 0, tx_bps: 0, last_seen_seconds: 9000 }),
    ],
    enabled: true, leases_ok: true, neighbours_ok: true, offline_after_seconds: 300,
} as LANDeviceList
export const forward = (over: Partial<PortForward> = {}): PortForward => ({
    id: 1, uplink_key: "", proto: "tcp", dport: 8080, to_addr: "10.77.0.20", to_port: 80, comment: "NAS web page", enabled: true, ...over,
})

const channel = (number: number, freq_mhz: number) => ({ number, freq_mhz, no_ir: false, radar: false, disabled_by_regdomain: false })
/** What a card does when it does what was saved for it. */
const works = (config: RadioView["config"]): WifiLive => (config?.enabled ? { state: "on", reason: "", network: config.ssid } : { state: "off", reason: "", network: "" })
const homeWifi: RadioView["config"] = { id: 1, interface_id: 5, mode: "ap", ssid: "Rahimi Home", band: "5g", hidden: true, enabled: true, both_bands: true, follows_id: 0 }
export const radio = (over: Partial<RadioView> = {}): RadioView => ({
    phy: "phy0", if_name: "wlp5s0", key: "k5", interface_id: 5, role: "lan_member", mode: "ap", supports_ap: true, supports_sta: true,
    bands: { "2g": [channel(1, 2412), channel(6, 2437)], "5g": [channel(36, 5180), channel(40, 5200)] },
    ap_bands: ["2g", "5g"], max_networks: 4,
    ax_supported: true, sae_supported: true, sibling_role: "", can_both_bands: true,
    config: homeWifi,
    live: works("config" in over ? over.config : homeWifi),
    ...over,
}) as RadioView

/** What the router says when it made a change and waits for "Keep it". */
export const applied = (plan_id = 7): NetworkApply => ({ plan_id, confirm_deadline_unix: Math.floor(Date.now() / 1000) + 90, confirm_seconds_left: 90, ops: [] })

export const networkAnswers = {
    "GET /network/state": networkState,
    "GET /network/interfaces": interfaces,
    "GET /network/health": routerHealth,
    "GET /network/vpn/profiles": [nasnetVPN, frankfurt],
    "GET /network/vpn/status": vpnStatus(),
    "GET /network/vpn/nasnet": nasnetReady,
    "GET /network/lan": lan,
    "GET /network/lan/devices": devices,
    "GET /network/domestic-list": domesticList,
    "GET /network/port-forwards": [forward()],
    "GET /network/portmap/status": { enabled: false, wans: [] },
    "GET /network/wifi/radios": [radio()],
    "GET /network/wifi/k5/password": { ssid: "Rahimi Home", psk: "blue-kettle-42" },
    "GET /network/wifi-networks": [],
    "GET /network/wifi-networks/clients": [],
    "POST /network/plan": { ops: [], verdicts: [] },
    "POST /network/confirm": null,
    "POST /network/rollback": null,
}
