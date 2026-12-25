import type { FirstConnection } from "./setup"

/** How people away from home get in. One at a time. */
export type HomeVPNWay = "public_ip" | "vps"

// ── What is asked for ────────────────────────────────────────────────────

export interface VPNServerVPS {
    address: string
    ssh_port: number
    user: string
    /** Names a login the panel holds in memory. The login itself is never in here. */
    login_id: string
}

/** `vpn_server` in the setup request, and the body of a set-up from the settings. */
export interface VPNServerRequest {
    on: boolean
    way: HomeVPNWay
    person: string
    /** An own domain, or empty for the address. */
    host: string
    /** 0 lets the panel choose. */
    port: number
    /** Empty lets the scanner choose. */
    site: string
    /** null for a public IP. */
    vps: VPNServerVPS | null
}

/** `vpn_server` in the setup run. The VPN server has its own run after it. */
export interface SetupRunVPNServer {
    way: HomeVPNWay
    /** held: waits for the home network. dropped: the home network went back. */
    state: "none" | "held" | "started" | "dropped"
}

// ── The check ────────────────────────────────────────────────────────────

/** Both ports may be left out on a router that is set up already. */
export interface PublicIPCheckRequest {
    kind: "public_ip"
    /** The port of the home internet line. */
    interface_id?: number
    /** The Starlink port. */
    outside_interface_id?: number
    port: number
    /** "Check again": also calls from outside. */
    call: boolean
}

export interface VPSCheckRequest {
    kind: "vps"
    interface_id?: number
    address: string
    ssh_port: number
    user: string
    password: string
    key: string
    key_passphrase: string
    /** The port people should use. Left out it is the usual one. */
    port?: number
    /** A login the panel still holds, to look again without typing it. */
    login_id?: string
}

export type HomeVPNCheckRequest = PublicIPCheckRequest | VPSCheckRequest

export type PublicIPResult = "direct" | "modem_opens" | "forward_needed" | "reached" | "not_reached" | "no_public_ip"

export interface PublicIPCheck {
    result: PublicIPResult
    /** Only with forward_needed. */
    reason: "no_answer" | "refused" | "port_taken" | ""
    line_address: string
    gateway: string
    outside_address: string
    /** Who told the outside address. */
    outside_from: "line" | "modem" | "lookup" | ""
    /** Whether the provider shares this address between customers. */
    shared: "yes" | "no" | "likely" | "unknown"
    modem: {
        answered: boolean
        protocol: "upnp" | "natpmp" | "pcp" | ""
        name: string
        port: "unknown" | "free" | "ours" | "taken"
        taken_by: string
    }
    /** What to add on the modem by hand. */
    forward: { proto: "tcp"; from_port: number; to_address: string; to_port: number }
    called: boolean
    call: "" | "ok" | "failed" | "no_outside_line" | "no_address"
    /** What has the port on this router, and another one that is free. */
    port_taken_by: string
    port_free: number
}

export type VPSResult =
    | "ready"
    | "foreign"
    | "unreachable"
    | "login_failed"
    | "needs_root"
    | "host_key_changed"
    | "unsupported"
    | "has_agent"
    | "has_xray"
    | "no_space"
    | "missing_tool"

export interface VPSCheck {
    result: VPSResult
    address: string
    host_key: string
    system: string
    arch: string
    firewall: string
    port: number
    /** What has the port that was asked for, when `port` is another one. */
    port_taken_by: string
    /** Only with ready. */
    login_id: string
    /** How long the panel still remembers the login. */
    login_seconds: number
}

export interface HomeVPNCheck {
    id: string
    kind: HomeVPNWay
    state: "idle" | "running" | "done"
    seconds_left: number
    public_ip: PublicIPCheck | null
    vps: VPSCheck | null
    error: HomeVPNError | null
}

// ── The view ─────────────────────────────────────────────────────────────

export type HomeVPNState = "not_set_up" | "setting_up" | "failed" | "needs_login" | "on" | "switched_off"
/** While it is on. The worst problem wins. */
export type HomeVPNHealth = "working" | "vpn_down" | "line_down" | "vps_down" | "port_closed" | "address_changed" | "starting"
export type SiteFoundIn = "nearby" | "hosting" | "known" | "by_hand"

export interface HomeVPNPerson {
    subscription_id: number
    name: string
    /** The switch. `stopped` can still keep them out. */
    on: boolean
    stopped: "" | "limit" | "ended"
    /** Both directions, 0 for none. */
    limit_bytes: number
    /** Since it was last reset. */
    used_bytes: number
    ends_at: string | null
    /** Made under Subscriptions, and may be used elsewhere too. */
    shared: boolean
    online: boolean
    last_seen: string | null
    /** The code this person has is out of date. */
    needs_new_code: boolean
    used_today_bytes: number
    /** Right now, both directions. */
    bits_per_second: number
}

export interface NewHomeVPNPerson {
    name: string
    /** Left out: no limit. */
    limit_bytes?: number
    /** Left out: no end. */
    ends_at?: string
}

/** What is left out stays as it is. */
export interface HomeVPNPersonChange {
    name?: string
    limit_bytes?: number
    ends_at?: string
    no_end?: boolean
    reset_used?: boolean
}

export interface HomeVPNLink {
    /** Always the plain vless:// link. */
    link: string
    host: string
    port: number
}

export interface HomeVPNView {
    state: HomeVPNState
    health: HomeVPNHealth | ""
    way: HomeVPNWay | ""
    host: string
    own_domain: boolean
    port: number
    site: { name: string; found_in: SiteFoundIn; ok: boolean } | null
    line: { label: string; if_name: string } | null
    /** null for a VPS. */
    modem: {
        /** none: there is no modem in front. */
        opened_by: "panel" | "by_hand" | "none"
        name: string
        outside: "reached" | "not_reached" | "unknown"
        checked_at: string | null
    } | null
    vps: {
        address: string
        port: number
        /** For signing in again. */
        user: string
        host_key: string
        node_id: number
        tunnel: "connected" | "down"
        since: string | null
    } | null
    address_changed: { from: string; to: string; at: string } | null
    /** A VPS that isn't used any more but was silent when it should have been cleaned. In every state. */
    left_on_vps: { address: string; command: string } | null
    /** A later change that didn't get through, beside a server that works or is off. The run says why. */
    stopped: { way: HomeVPNWay; needs: "retry" | "login"; /** Our program is on that VPS already. */ on_vps: boolean } | null
    people: HomeVPNPerson[]
    connected: number
    can_set_up: boolean
    why_not: "no_domestic_line" | "not_router_setup" | ""
}

// ── The job ──────────────────────────────────────────────────────────────

export type HomeVPNPhase = "idle" | "held" | "working" | "failed" | "needs_login" | "done"
export type HomeVPNStepId = "sign_in" | "install" | "site" | "start" | "modem" | "connect" | "person" | "test"

export interface HomeVPNStep {
    /** One this page doesn't know shows its detail. */
    id: HomeVPNStepId | (string & {})
    state: "next" | "working" | "ok" | "warn" | "failed"
    detail: string
    /** null for a step that can't tell. */
    percent: number | null
}

export type HomeVPNErrorCode =
    | "no_site"
    | "port_taken"
    | "start_failed"
    | "modem_refused"
    | "vps_unreachable"
    | "vps_login"
    | "vps_login_gone"
    | "vps_host_key"
    | "vps_unfit"
    | "vps_in_use"
    | "install_failed"
    | "tunnel_down"
    | "no_disk"
    | "internal"

export interface HomeVPNError {
    step: string
    code: HomeVPNErrorCode | (string & {})
    /** In English, for a code without a text of its own. */
    message: string
    params: Record<string, string | number> | null
}

export interface HomeVPNRunResult extends HomeVPNLink {
    subscription_id: number
    name: string
}

export interface HomeVPNRun {
    id: string
    way: HomeVPNWay | ""
    phase: HomeVPNPhase
    /** The one it sets up. 0 while nobody knows. */
    port: number
    attempt: number
    steps: HomeVPNStep[]
    error: HomeVPNError | null
    result: HomeVPNRunResult | null
}

/** Typed again after the panel restarted. Never stored. */
export interface VPSLogin {
    user: string
    password: string
    key: string
    key_passphrase: string
}

// ── The rest ─────────────────────────────────────────────────────────────

export interface HomeVPNSites {
    state: "idle" | "running" | "done"
    stage: SiteFoundIn | ""
    found: { name: string; found_in: SiteFoundIn; ms: number; keeps: boolean }[]
}

/** The same answer the server wizard waits for. */
export type HomeVPNFirst = FirstConnection

/** Empty for a public IP. */
export type RemoveVPS = "clean" | "keep" | ""

export interface HomeVPNRemoved {
    vps: "cleaned" | "left" | "unreachable" | ""
    /** Cleans the VPS later, when something is left on it. */
    command: string
}

export interface PanelAccess {
    home_only: boolean
}
