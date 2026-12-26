import type { SetupRunVPNServer, VPNServerRequest } from "./home-vpn"
import type { UplinkSlot, Verdict, VPNRole, WANConfig, WifiLive } from "./network"

// ── Panel state ──────────────────────────────────────────────────────────

export type PanelRole = "router" | "server"
export type PanelMode = "easy" | "advanced"
export type WizardState = "not_started" | "in_progress" | "skipped" | "done"
export type SetupKind = "two_lines" | "starlink_only" | "domestic_only"

export interface SetupView {
    role: PanelRole
    mode: PanelMode
    wizard: WizardState
    /** Where the wizard was left, "" at the start. */
    step: string
    setup: SetupKind | ""
    new_install: boolean
    finished_at: string | null
    /** The admin password is still the installer's own. */
    default_password: boolean
}

export interface SetWizardRequest {
    /** "done" is refused: only an applied setup sets it. */
    wizard: WizardState
    step?: string
}

// ── Finding the lines ────────────────────────────────────────────────────

export type DetectGuess = "domestic" | "starlink" | "home" | ""
export type DetectReaches = "domestic" | "foreign" | "both" | "none" | ""
export type DetectReason =
    | "dish"
    | "domestic_address"
    | "foreign_address"
    | "shared_address"
    | "no_internet"
    | "no_address"
    | "in_use"
    | ""

export interface DetectPort {
    interface_id: number
    key: string
    if_name: string
    kind: "ethernet" | "wifi" | "usb"
    driver: string
    speed_mbit: number
    /** Read live on every request, unlike the rest of the row. */
    cable: boolean
    cable_changed_at: string | null
    state: "no_cable" | "waiting" | "checking" | "done"
    address: string
    gateway: string
    public_ip: string
    dish: boolean
    reaches: DetectReaches
    guess: DetectGuess
    reason: DetectReason
    /** This browser reaches the panel through this port. */
    you: boolean
    role: string
}

export interface DetectSuggestion {
    setup: SetupKind | ""
    domestic_id: number | null
    starlink_id: number | null
    home_ids: number[]
    /** A real dish answered, so the ports aren't a guess. */
    sure: boolean
}

export interface DetectView {
    state: "idle" | "running" | "done"
    started_at: string | null
    seconds_left: number
    dish_found: boolean
    ports: DetectPort[]
    suggestion: DetectSuggestion
}

export interface SetupWifiNetwork {
    ssid: string
    signal: "strong" | "ok" | "weak"
    secure: boolean
    starlink_like: boolean
}

export interface SetupWifiJoin {
    interface_id: number
    ssid: string
    psk: string
}

// ── Router setup ─────────────────────────────────────────────────────────

export interface SetupLine {
    interface_id: number
    label: string
    wan?: WANConfig
    join?: { ssid: string; psk: string } | null
}

export interface SetupHome {
    interface_ids: number[]
    cidr: string
    dhcp_low?: string
    dhcp_high?: string
}

export interface SetupWifi {
    interface_id: number
    ssid: string
    /** Empty keeps the stored one when the wizard runs again. */
    psk: string
    both_bands: boolean
    /** A name of its own for 5 GHz. The other one is then only on 2.4. */
    ssid_5g?: string
}

export type VPNSource = "nasnet" | "own"

export interface SetupVPN {
    source: VPNSource
    /** A WireGuard config or a wireguard:// link. Empty keeps the stored one. */
    text?: string
    name?: string
}

export interface SetupRequest {
    request_id: string
    setup: SetupKind
    domestic: SetupLine | null
    starlink: SetupLine | null
    home: SetupHome
    wifi: SetupWifi | null
    vpn: SetupVPN
    /** Left out or null keeps the VPN server as it is. */
    vpn_server?: VPNServerRequest | null
    confirmed: boolean
}

export interface SetupPlan {
    ops: string[]
    /** `field` names the input: "home.cidr", "wifi.ssid", "vpn.text". */
    verdicts: Verdict[]
    address_changes: boolean
    panel_urls: string[]
    vpn: { name: string; server: string } | null
}

export type SetupPhase = "idle" | "applying" | "waiting" | "kept" | "rolled_back" | "failed"
export type SetupStepId = "domestic" | "starlink" | "vpn" | "home" | "wifi" | "page"
export type SetupStepState = "next" | "working" | "waiting" | "ok" | "failed"

export interface SetupStep {
    id: SetupStepId
    state: SetupStepState
    latency_ms: number | null
    detail: string
}

export interface SetupRunVPN {
    source: VPNSource
    state: "none" | "getting" | "connecting" | "connected" | "failed"
    next_try_unix: number | null
    error: string
}

export interface SetupRun {
    id: string
    plan_id: number
    phase: SetupPhase
    setup: SetupKind | ""
    started_at: string | null
    /** When everything goes back, while the phase is "waiting". */
    deadline_unix: number | null
    /** For the countdown, the two clocks may not agree. Missing on an older backend. */
    seconds_left?: number | null
    steps: SetupStep[]
    address_changes: boolean
    /** Full addresses, the home one first. */
    panel_urls: string[]
    /** One time, only while the phase is "waiting". Never store or log it. */
    confirm_token: string
    vpn: SetupRunVPN
    undo_reason: "not_opened" | "step_failed" | "by_hand" | ""
    error: { step: string; message: string } | null
    /** What was asked for, passwords and keys left out. */
    request: SetupRequest | null
    vpn_server?: SetupRunVPNServer | null
}

// ── Overview and history ─────────────────────────────────────────────────

export type PathId = "domestic" | "foreign"

export interface OverviewPath {
    id: PathId
    state: "working" | "blocked" | "down" | "waiting" | "not_set"
    line: string
    line_if: string
    vpn: string
    latency_ms: number | null
    since: string | null
}

/** Rates are bits per second, amounts are bytes. */
interface OverviewTraffic {
    rx_bps: number
    tx_bps: number
    today_rx: number
    today_tx: number
}

export interface OverviewLine extends OverviewTraffic {
    if_name: string
    slot: UplinkSlot
    label: string
    state: "working" | "slow" | "down"
    address: string
    gateway_ms: number | null
    internet_ms: number | null
    loss_pct: number
    ms_low: number | null
    ms_high: number | null
}

export interface OverviewVPN extends OverviewTraffic {
    id: number
    name: string
    source: VPNSource
    server: string
    place: string
    state: "in_use" | "spare" | "connecting" | "down" | "off"
    line: string
    since: string | null
    last_handshake: string | null
    internet_ms: number | null
    loss_pct: number
    ms_low: number | null
    ms_high: number | null
    share_pct: number
    role?: VPNRole | ""
    /** Since it was added, or since somebody reset it. */
    total_rx?: number
    total_tx?: number
    total_since?: string | null
}

export interface Amount {
    rx: number
    tx: number
}

export interface OverviewDevice {
    mac: string
    name: string
    ip: string
    /** "" while it is away. */
    by: "cable" | "wifi" | ""
    port: string
    rx_bps: number
    tx_bps: number
}

export interface NetworkOverview {
    checked_at: string
    state: "working" | "vpn_down" | "line_down" | "partly" | "not_set_up"
    paths: OverviewPath[]
    lines: OverviewLine[]
    vpns: OverviewVPN[]
    today: Amount & { domestic: Amount; foreign: Amount }
    vpn_retry: { next_try_unix: number; every_seconds: number } | null
    last_vpn_drop: { from: string; to: string | null; taken_over_by: string } | null
    home: {
        wired: number
        wifi: number
        wired_bps: number
        wifi_bps: number
        /** The saved name, also while the Wi-Fi isn't there. */
        wifi_name: string
        wifi_live: WifiLive
        /** All of them, the busiest first. */
        devices: OverviewDevice[]
    }
}

export interface HistoryHour {
    at: string
    domestic_rx: number
    domestic_tx: number
    foreign_rx: number
    foreign_tx: number
}

export interface HistorySpan {
    path: PathId
    from: string
    to: string
    state: "working" | "blocked" | "down" | "off"
}

export interface NetworkHistory {
    from: string
    to: string
    hours: HistoryHour[]
    spans: HistorySpan[]
}

export type HealthState = "good" | "busy" | "problem"

export interface PersonAttention {
    subscription_id: number
    uuid: string
    name: string
    kind: "ending" | "data" | "ended" | "used_up"
    ends_at: string | null
    left_bytes: number | null
    limit_bytes: number | null
}

export interface OverviewServer {
    node_id: number
    name: string
    address: string
    state: "working" | "down" | "maintenance" | "off"
    cpu_pct: number
    memory_pct: number
    disk_pct: number
    people: number
    devices: number
    rx_bps: number
    tx_bps: number
    /** Bytes in the last 30 days. */
    month: number
}

export interface ServerOverview {
    people: { connected: number; total: number; devices: number; attention: PersonAttention[] }
    health: { state: HealthState; cpu_pct: number; memory_pct: number; disk_pct: number; uptime_seconds: number }
    month: { total: number; per_day: number; days: ({ date: string } & Amount)[] }
    now: { subscription_id: number; name: string; devices: number }[]
    servers: OverviewServer[]
    /** `hours` holds 24 averages, midnight first. */
    peak: { from_hour: number; to_hour: number; average: number; hours: number[] }
    top: { name: string; bytes: number }[]
    today: Amount
}

// ── VPN server setup ─────────────────────────────────────────────────────

export interface ServerAddress {
    ip: string
    source: "interface" | "lookup" | "setting"
    ipv6: string
    saved: string
    saved_kind: "ip" | "domain" | ""
}

export interface DomainCheck {
    domain: string
    state: "here" | "elsewhere" | "not_found" | "invalid" | "proxied"
    addresses: string[]
    record: { type: "A" | "AAAA"; name: string; value: string }
}

export type ConnectionType = "vless_reality" | "wireguard" | "shadowsocks" | "hysteria2"

export interface ServerSetupAddress {
    kind: "ip" | "domain"
    value: string
}

export interface ServerSetupPerson {
    /** Empty means "My phone". */
    name: string
    /** 0 means no limit, for both. */
    data_limit_bytes: number
    days: number
}

export interface ServerSetupRequest {
    address: ServerSetupAddress
    person: ServerSetupPerson
    /** Port 0 means "pick for me". */
    connection: { type: ConnectionType; port: number }
}

export interface ServerPlan {
    address: ServerSetupAddress
    person: ServerSetupPerson
    /** `chosen`: the port was picked by hand. */
    connection: { type: ConnectionType; port: number; target: string; chosen: boolean }
    certificate: boolean
    firewall: { tool: "ufw" | "firewalld" | "nftables" | "none"; opens: string[] }
    verdicts: Verdict[]
}

export type ServerStepId = "keys" | "person" | "certificate" | "port" | "start" | "answer"

export interface ServerStep {
    id: ServerStepId
    state: "next" | "working" | "ok" | "failed" | "undone"
}

export interface ServerRunError {
    step: string
    message: string
    /** The program that holds the port, "" when that isn't the problem. */
    holder: string
    free_port: number
    /** The panel's own text for message; older panels send none. */
    key?: "portDenied" | "portDeniedCertificate"
    params?: Record<string, string | number>
}

export interface ServerRunResult {
    subscription_id: number
    uuid: string
    name: string
    link: string
    sub_url: string
    type: ConnectionType
    port: number
    /** What couldn't be tested. The setup itself is done. */
    warning?: string
}

export interface ServerRun {
    id: string
    phase: "idle" | "applying" | "done" | "failed"
    steps: ServerStep[]
    error: ServerRunError | null
    result: ServerRunResult | null
}

/** A connection for apps, or a proxy such as Telegram's. */
export type OpenPortRequest = { inbound_id: number } | { tunnel_id: number }

export interface OpenPortResult {
    /** denied: the panel may not change the firewall. */
    state: "opened" | "already_open" | "no_firewall" | "denied" | "failed"
    port: number
    protos: ("tcp" | "udp")[]
    detail: string
}

export interface ServerCertificate {
    certificate_id: number
    /** null for one from a file. */
    expires_at: string | null
}

export interface FirstConnection {
    connected: boolean
    at: string | null
    bytes: number
    /** False and not connected: something in front of the server drops it. */
    port_reached: boolean
    /** -1 when packets can't be counted. */
    packets: number
    seconds_waiting: number
}
