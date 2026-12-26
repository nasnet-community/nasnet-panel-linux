import type { SetupKind } from "./setup"

export type InterfaceRole = "unassigned" | "wan" | "lan" | "lan_member" | "mgmt"
export type UplinkSlot =
    | ""
    | "domestic"
    | "domestic2"
    | "domestic3"
    | "domestic4"
    | "secondary"
    | "secondary2"
    | "secondary3"
    | "secondary4"
export type VerdictLevel = "reject" | "confirm" | "warn"

export interface Verdict {
    rule: string
    level: VerdictLevel
    message: string
    /** The input it is about, such as "home.cidr". Only setup plans name one. */
    field?: string
}

export interface WANConfig {
    method: "dhcp4" | "static" | "rawip"
    static_address: string
    static_gateway: string
    gateway_on_link: boolean
    dns_mode: "default" | "custom" | "vpn"
    dns_servers: string[]
    /** 0 or missing: picked by the panel. */
    mtu?: number
    /** Empty or missing: the card's own. */
    mac?: string
}

export interface NetworkInterfaceView {
    wan?: WANConfig
    id: number
    if_name: string
    /** The nl80211 radio, "" for wired. Interfaces sharing one cannot hold
     * opposite wifi roles. */
    phy: string
    perm_mac: string
    id_path: string
    key: string
    key_kind: "permaddr" | "idpath" | "ifname"
    source: string
    confidence: number
    driver: string
    carrier: boolean
    oper_state: string
    speed_mbit: number
    mtu: number
    usb_speed_mbit: number
    assignable: boolean
    addrs: string[]
    role: InterfaceRole
    slot: UplinkSlot
    label: string
    present: boolean
    healthy: boolean
}

export interface UplinkView {
    if_name: string
    slot: UplinkSlot
    label: string
    table: number
    addrs: string[]
    gateway: string
    healthy: boolean
    verdict: string
    force_state: "" | "up" | "down"
}

export interface NetworkState {
    pending_request_id?: string
    last_apply_request_id?: string
    last_apply_id?: number
    last_apply_phase?: "planned" | "applied" | "confirmed" | "rolled_back" | "failed"
    last_apply_error?: string
    router_mode: boolean
    takeover_done: boolean
    warnings: string[]
    uplinks: UplinkView[]
    pending_plan_id: number
    confirm_deadline_unix: number
    confirm_seconds_left?: number
    /** Never folded into uplink health — that's the link, this rides over it. */
    vpn: { active: boolean; connected: boolean }
    /** Read from the roles, whatever way they were set. "" when nothing fits. */
    setup?: SetupKind | ""
}

export interface NetworkPlan {
    ops: string[]
    verdicts: Verdict[]
}

export interface NetworkApply {
    plan_id: number
    confirm_deadline_unix: number
    confirm_seconds_left?: number
    ops: string[]
}

export interface PortForward {
    id: number
    uplink_key: string
    proto: "tcp" | "udp"
    dport: number
    to_addr: string
    to_port: number
    comment: string
    enabled: boolean
}

export interface LANConfig {
    bridge_name: string
    cidr: string
    dhcp_range_low: string
    dhcp_range_high: string
    lease_hours: number
    enabled: boolean
    input_firewall: boolean
    /** The panel opens only from home. Missing on an older backend. */
    panel_home_only?: boolean
}

/** An address or a range somebody added to the domestic list. */
export interface DomesticAddress {
    id: number
    address: string
    note: string
}

/** What somebody added to the list that sorts the home's traffic. */
export interface DomesticList {
    /** The weekly download keeps failing. The old list stays in use. */
    failing: boolean
    own: DomesticAddress[]
}

/** The stored LAN plus what is really there. */
export interface LANView extends LANConfig {
    resolver_ready: boolean
    resolver_running: boolean
}

export interface AssignRoleRequest {
    wan?: WANConfig
    request_id?: string
    interface_id: number
    role: InterfaceRole
    slot: UplinkSlot
    evict_id?: number
    confirmed?: boolean
    master_id?: number
    method?: "dhcp4" | "static" | "rawip"
    static_address?: string
    static_gateway?: string
}

/** One client on the LAN bridge. Derived per request; only `label` is stored. */
export interface LANDevice {
    mac: string
    /** Every address seen for the MAC, the leased one first. */
    ips: string[]
    /** What the client asked to be called, after sanitizing. */
    hostname: string
    /** From the MAC's registered prefix. Empty for a randomized MAC. */
    vendor: string
    /** The operator's name for it. */
    label: string
    /** Locally-administered MAC: names a session, not a device. */
    randomized: boolean
    /** The bridge member it was learned on. */
    port?: string
    online: boolean
    last_seen_seconds?: number
    lease_expiry?: string
    /** "" while it is away. */
    by?: "cable" | "wifi" | ""
    /** On a guest Wi-Fi, away from the home. */
    guest?: boolean
    /** Bits per second right now. */
    rx_bps?: number
    tx_bps?: number
}

/** Which sources answered, so an empty list is never unexplained. */
export interface LANDeviceList {
    devices: LANDevice[]
    enabled: boolean
    leases_ok: boolean
    neighbours_ok: boolean
    /** The bridge ageing time: how long a departed device keeps reading online. */
    offline_after_seconds: number
}

/** One stored WireGuard config. The private key is served as-is; whoever can
 *  read it already holds an admin session. */
export interface WireGuardConfig {
    private_key: string
    /** This end's address inside the tunnel, as a CIDR. */
    address: string
    dns?: string
    /** 0 means the default is applied at connect time. */
    mtu?: number
    listen_port?: number
    peer: WGPeerConfig
    /** So the tunnel can come up before any resolver does. */
    pinned_endpoint_ip?: string
    /** What the parser dropped or filled in. */
    notices?: string[]
    /** From a URI fragment, offered as the profile name. */
    suggested_name?: string
}

export interface WGPeerConfig {
    public_key: string
    preshared_key?: string
    allowed_ips: string[]
    endpoint: string
    persistent_keepalive?: number
}

export type NasNetStatus = "none" | "getting" | "ready" | "failed"

/** The free VPN the panel can add by itself. */
export interface NasNetVPN {
    status: NasNetStatus
    /** False on a build that can't ask for one. */
    supported: boolean
    /** Comes with "ready" too, when only its last refresh failed. */
    reason?: string
    next_try_at?: string
    refreshed_at?: string
    profile_id?: number
    enabled: boolean
    server?: string
    servers?: string[]
}

export interface VPNProfile {
    id: number
    name: string
    type: string
    /** nasnet is the one the panel added by itself. */
    source?: "nasnet" | "own"
    /** The one in use out of `servers`. Only NasNet VPN has several. */
    server?: string
    servers?: string[]
    /** In the pool. Priority 0 is the best tier; weight splits a tier's flows. */
    enabled: boolean
    priority: number
    weight: number
    /** Names the interface (nasnet-wg{slot}). Null while disabled. */
    wg_slot: number | null
    /** Interface key of the pinned WAN. Empty rides the pool's deal. */
    transport_uplink?: string
    config: WireGuardConfig
    /** Derived from the private key, for pasting into your own server. */
    public_key: string
    created_at: string
    updated_at: string
    /** Why the stored config would not decode. Such a row can only be deleted. */
    unreadable?: string
    /** Its place in the failover. None while it is off, or when the VPNs share the traffic. */
    role?: VPNRole
    /** The one it gets when it is turned on. */
    next_role?: VPNRole
}

/** Standby is every one after the three. */
export type VPNRole = "primary" | "backup1" | "backup2" | "standby"

export interface TunnelStatus {
    profile_id: number
    name: string
    if_name: string
    /** Where this tunnel sits in the operator's order, first is 0. */
    position: number
    /** A handshake in the last few minutes. There is no link state to read. */
    connected: boolean
    handshake_age_seconds: number | null
    rx_bytes: number
    tx_bytes: number
    endpoint?: string
    /** Applied values, defaults included. */
    mtu: number
    keepalive_seconds: number
    last_error?: string
    /** In the nexthop set right now, i.e. actually carrying traffic. */
    in_pool: boolean
    /** The WAN this tunnel's transport rides. */
    via?: TunnelVia
}

export interface TunnelVia {
    if_name: string
    label: string
    key: string
    /** An operator chose this WAN; otherwise the pool dealt it. */
    pinned: boolean
}

/** One secondary uplink the pool can ride. */
export interface VPNUplink {
    slot: UplinkSlot
    if_name: string
    label: string
    key: string
    up: boolean
}

/** How traffic uses the pool. One choice for the whole pool. */
export type PoolStrategy = "spread" | "order" | "fastest"

export interface VPNPoolStatus {
    tunnels: TunnelStatus[]
    uplinks: VPNUplink[]
    /** Always true. Stated, never offered. */
    kill_switch: boolean
    strategy: PoolStrategy
    /** The tunnel carrying alone, when the strategy runs one at a time. */
    carrier?: string
}

export interface VPNProfileInput {
    name: string
    /** A wireguard:// URI or the contents of a .conf file. */
    raw?: string
    /** The manual-entry path, used when raw is empty. */
    config?: WireGuardConfig
}

export type WifiBand = "2g" | "5g" | "6g"

export interface WifiChannel {
    number: number
    freq_mhz: number
    /** No initiating radiation: we may listen but not beacon. */
    no_ir: boolean
    /** DFS required, which we do not implement. */
    radar: boolean
    disabled_by_regdomain: boolean
}

/** The stored intent. The passphrase is never served. */
export interface WifiConfigView {
    id: number
    interface_id: number
    mode: "ap" | "station"
    ssid: string
    band: WifiBand
    hidden: boolean
    enabled: boolean
    both_bands?: boolean
    /** The card whose name this one carries on the other band. */
    follows_id?: number
}

/** What a Wi-Fi card really does, next to what was saved for it. */
export interface WifiLive {
    state: "on" | "starting" | "failed" | "off" | "unknown"
    reason: "" | "unplugged" | "not_started" | "out_of_reach" | "refused" | "no_home" | "no_room"
    /** The name it sends out, or the network it is on. */
    network: string
}

export interface RadioView {
    /** Empty for a card that isn't plugged in. */
    phy: string
    if_name: string
    key: string
    interface_id: number
    role: InterfaceRole | "unassigned"
    mode: "ap" | "station" | ""
    supports_ap: boolean
    supports_sta: boolean
    bands: Partial<Record<WifiBand, WifiChannel[]>>
    /** Bands it can make a network on. */
    ap_bands?: WifiBand[]
    /** How many names it can send at once. */
    max_networks?: number
    ax_supported: boolean
    /** WPA3 transition mode, decided by the installed hostapd binary. */
    sae_supported: boolean
    /** A role another interface holds on this radio, "" when free. */
    sibling_role: string
    /** 2.4 and 5 GHz at once, which takes two radios. */
    can_both_bands?: boolean
    config?: WifiConfigView
    live: WifiLive
}

export interface WifiNetwork {
    ssid: string
    security: string
    signal_dbm: number
    connected: boolean
    known: boolean
}

export interface WifiAPRequest {
    interface_id: number
    ssid: string
    /** Empty on an edit keeps the stored one. */
    psk: string
    band: WifiBand
    hidden: boolean
    both_bands?: boolean
    /** A name of its own for 5 GHz. The other one is then only on 2.4. */
    ssid_5g?: string
}

/** Where the traffic of an added network goes: like the home, only over the VPN, or only over the domestic line. */
export type WifiRoute = "split" | "vpn" | "domestic"

export interface AddedWifiRequest {
    ssid: string
    band: "2g" | "5g" | "both"
    route: WifiRoute
    hidden: boolean
    /** Its devices get the internet and nothing at home. */
    guest: boolean
    enabled: boolean
}

/** A network next to the home's own, on the same cards. */
export interface AddedWifi extends AddedWifiRequest {
    id: number
    live: WifiLive
    /** The bands it is really sent on. */
    on_air: WifiBand[]
}

export interface WifiClient {
    mac: string
    name: string
    ip: string
    network: string
    band: WifiBand
    /** 0 to 100. */
    signal: number
    signal_dbm: number
    seconds: number
}

export interface PortMapRule {
    id: number
    uplink_key: string
    proto: "tcp" | "udp"
    port: number
    external_hint: number
    comment: string
    enabled: boolean
}

export interface PortMapLeaseView {
    source: string
    proto: string
    internal_port: number
    external_ip: string
    external_port: number
    method: string
    renews_at: string
    expires_at: string
    warning?: string
    /** The box in front said yes, but its own list doesn't show it. */
    unlisted?: boolean
}

export interface PortMapFailureView {
    source: string
    proto: string
    internal_port: number
    error: string
}

export type PortMapVerdict =
    | "pending"
    | "disabled"
    | "public_direct"
    | "ok"
    | "partial"
    | "nested_nat"
    | "no_service"
    | "denied"
    | "error"

export interface PortMapWANView {
    key: string
    if_name: string
    label: string
    gateway?: string
    verdict: PortMapVerdict
    error?: string
    suspended: boolean
    probe: { pmp: boolean; pcp: boolean; upnp: boolean; seen_at?: string }
    external_ip?: string
    leases: PortMapLeaseView[]
    failures: PortMapFailureView[]
    unmapped_ranges?: string[]
}

export interface PortMapStatus {
    enabled: boolean
    wans: PortMapWANView[]
}
