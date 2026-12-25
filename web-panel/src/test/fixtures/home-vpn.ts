import type { Verdict } from "@/lib/types/network"
import type {
    HomeVPNCheck,
    HomeVPNError,
    HomeVPNErrorCode,
    HomeVPNHealth,
    HomeVPNLink,
    HomeVPNPerson,
    HomeVPNRun,
    HomeVPNSites,
    HomeVPNStep,
    HomeVPNStepId,
    HomeVPNView,
    PublicIPCheck,
    PublicIPCheckRequest,
    VPNServerRequest,
    VPSCheck,
    VPSCheckRequest,
    VPSResult,
} from "@/lib/types/home-vpn"
import { firstWaiting } from "./setup"

// The VPN server of the sample home, one state each. The address and the VPS are the ones on the boards.

export const PUBLIC_IP = "203.0.113.57"
export const VPS_IP = "192.0.2.45"
const SITE = "www.example.org"

// ── What is asked for ────────────────────────────────────────────────────

export const publicIPRequest: VPNServerRequest = {
    on: true, way: "public_ip", person: "Sara", host: "", port: 443, site: "", vps: null,
}
export const vpsRequest: VPNServerRequest = {
    ...publicIPRequest, way: "vps", vps: { address: VPS_IP, ssh_port: 22, user: "root", login_id: "login-1" },
}

export const publicIPCheckRequest: PublicIPCheckRequest = {
    kind: "public_ip", interface_id: 1, outside_interface_id: 2, port: 443, call: false,
}
export const vpsCheckRequest: VPSCheckRequest = {
    kind: "vps", interface_id: 1, address: VPS_IP, ssh_port: 22, user: "root", password: "sample-pass-22", key: "", key_passphrase: "",
}

/** From plan and apply. */
export const vpnServerVerdicts: Record<string, Verdict> = {
    noLine: { rule: "setup_vpn_server", level: "reject", field: "vpn_server", message: "A VPN server needs a home internet line." },
    noPerson: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.person", message: "Type a name for the first person." },
    noWay: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.way", message: "Choose how people reach this router." },
    badPort: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.port", message: "Choose a port from 1 to 65535." },
    badSite: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.site", message: "This is not a domain name." },
    badHost: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.host", message: "This is not a domain name." },
    foreignVPS: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.vps.address", message: "This address is not in Iran. The VPS needs an address there." },
    signInAgain: { rule: "setup_vpn_server", level: "reject", field: "vpn_server.vps.login_id", message: "Sign in to the VPS again." },
    turnsOff: { rule: "setup_vpn_server", level: "warn", field: "vpn_server", message: "Without a home internet line the VPN server is turned off. People stay saved." },
    newCodes: { rule: "setup_vpn_server", level: "warn", field: "vpn_server.way", message: "Everyone needs a new QR code after this." },
    /** From PUT /home-vpn/host, beside the saved view. */
    elsewhere: { rule: "setup_vpn_server", level: "warn", field: "vpn_server.host", message: "This name doesn't lead to this router yet." },
    /** From PUT /network/panel-access. */
    homeOnly: { rule: "setup_vpn_server", level: "confirm", field: "home", message: "After this the panel opens only from home. Connect to the home network to go on." },
}

// ── The check, public IP ─────────────────────────────────────────────────

const checkBase: HomeVPNCheck = {
    id: "c1", kind: "public_ip", state: "done", seconds_left: 0, public_ip: null, vps: null, error: null,
}

export const checkIdle: HomeVPNCheck = { ...checkBase, id: "", state: "idle" }
export const checkRunning: HomeVPNCheck = { ...checkBase, state: "running", seconds_left: 12 }

const silentModem: PublicIPCheck["modem"] = { answered: false, protocol: "", name: "", port: "unknown", taken_by: "" }
const goodModem: PublicIPCheck["modem"] = { answered: true, protocol: "upnp", name: "Example modem", port: "free", taken_by: "" }

const publicIP = (over: Partial<PublicIPCheck>): HomeVPNCheck => ({
    ...checkBase,
    public_ip: {
        result: "forward_needed", reason: "",
        line_address: "192.168.1.34", gateway: "192.168.1.1",
        outside_address: PUBLIC_IP, outside_from: "lookup", shared: "unknown",
        modem: silentModem,
        forward: { proto: "tcp", from_port: 443, to_address: "192.168.1.34", to_port: 443 },
        called: false, call: "", port_taken_by: "", port_free: 0,
        ...over,
    },
})

/** The modem doesn't answer. It looks the same behind an address the provider shares. */
export const checkNoAnswer = publicIP({ reason: "no_answer" })
export const checkRefused = publicIP({ reason: "refused", shared: "no", outside_from: "modem", modem: goodModem })
export const checkPortTaken = publicIP({
    reason: "port_taken", shared: "no", outside_from: "modem", modem: { ...goodModem, port: "taken", taken_by: "192.168.1.50" },
})
export const checkMaybeShared = publicIP({ reason: "no_answer", shared: "likely" })
export const checkModemOpens = publicIP({ result: "modem_opens", shared: "no", outside_from: "modem", modem: goodModem })
export const checkDirect = publicIP({
    result: "direct", shared: "no", line_address: PUBLIC_IP, gateway: "203.0.113.1", outside_from: "line",
    forward: { proto: "tcp", from_port: 443, to_address: PUBLIC_IP, to_port: 443 },
})
export const checkReached = publicIP({ result: "reached", shared: "no", called: true, call: "ok" })
export const checkNotReached = publicIP({ result: "not_reached", called: true, call: "failed" })
/** Checked again with a domestic line only: there is nothing to call from. */
export const checkNoOutsideLine = publicIP({ reason: "no_answer", called: false, call: "no_outside_line" })
export const checkNoAddress = publicIP({ reason: "no_answer", outside_address: "", outside_from: "", call: "no_address" })
export const checkNoPublicIP = publicIP({
    result: "no_public_ip", shared: "yes", outside_address: "100.64.12.7", outside_from: "modem", modem: goodModem,
})
/** Something on the router itself has the port. The modem would let it through. */
export const checkPortTakenHere = publicIP({
    result: "modem_opens", shared: "no", outside_from: "modem", modem: goodModem, port_taken_by: "nginx", port_free: 8443,
})

// ── The check, VPS ───────────────────────────────────────────────────────

export const vpsCheckRunning: HomeVPNCheck = { ...checkRunning, id: "c2", kind: "vps" }

const vps = (result: VPSResult, over: Partial<VPSCheck> = {}): HomeVPNCheck => ({
    ...checkBase,
    id: "c2",
    kind: "vps",
    vps: {
        result, address: VPS_IP, host_key: "", system: "", arch: "", firewall: "", port: 0, port_taken_by: "", login_id: "", login_seconds: 0, ...over,
    },
})
const signedIn = { host_key: "SHA256:sample", system: "Ubuntu 24.04", arch: "amd64", firewall: "ufw" }

export const vpsReady = vps("ready", { ...signedIn, port: 443, login_id: "login-1", login_seconds: 1800 })
/** Something else has port 443 there, so another one is used. */
export const vpsReadyOtherPort = vps("ready", { ...signedIn, port: 8443, port_taken_by: "nginx", login_id: "login-1", login_seconds: 1800 })
export const vpsForeign = vps("foreign", { address: "198.51.100.45" })
export const vpsUnreachable = vps("unreachable")
export const vpsLoginFailed = vps("login_failed", { host_key: "SHA256:sample" })
export const vpsNeedsRoot = vps("needs_root", signedIn)
export const vpsHostKeyChanged = vps("host_key_changed", { host_key: "SHA256:other" })
export const vpsUnsupported = vps("unsupported", { ...signedIn, system: "Alpine Linux 3.20" })
export const vpsHasAgent = vps("has_agent", signedIn)
export const vpsHasXray = vps("has_xray", signedIn)
export const vpsNoSpace = vps("no_space", signedIn)
export const vpsMissingTool = vps("missing_tool", signedIn)

// ── The view ─────────────────────────────────────────────────────────────

const person = (id: number, name: string, over: Partial<HomeVPNPerson> = {}): HomeVPNPerson => ({
    subscription_id: id, name, on: true, stopped: "", limit_bytes: 0, used_bytes: 0, ends_at: null, shared: false, online: false, last_seen: null, needs_new_code: false, used_today_bytes: 0, bits_per_second: 0, ...over,
})

const people: HomeVPNPerson[] = [
    person(7, "Sara", { online: true, last_seen: "2026-12-22T21:39:40Z", used_today_bytes: 412_000_000, bits_per_second: 5_600_000 }),
    person(8, "Reza", { online: true, last_seen: "2026-12-22T21:39:12Z", used_today_bytes: 96_000_000, bits_per_second: 240_000 }),
    person(9, "Mina", { last_seen: "2026-12-22T18:05:00Z", used_today_bytes: 38_000_000 }),
]
const GB = 1024 ** 3
/** One of every kind a limit and an end date make. */
export const limited: HomeVPNPerson[] = [
    person(7, "Sara", { online: true, last_seen: "2026-12-22T21:39:40Z", limit_bytes: 50 * GB, used_bytes: 21 * GB, ends_at: "2027-01-31T20:29:59Z" }),
    person(8, "Reza", { last_seen: "2026-12-22T19:00:00Z", stopped: "limit", limit_bytes: 10 * GB, used_bytes: 10 * GB }),
    person(9, "Mina", { last_seen: "2026-12-20T18:05:00Z", stopped: "ended", ends_at: "2026-12-20T20:29:59Z" }),
    person(11, "Omid", { on: false, shared: true, limit_bytes: 20 * GB, used_bytes: 17 * GB, ends_at: "2026-12-25T20:29:59Z" }),
]
const offline = people.map((p) => ({ ...p, online: false, bits_per_second: 0 }))

export const viewNotSetUp: HomeVPNView = {
    state: "not_set_up", health: "", way: "", host: "", own_domain: false, port: 0, site: null, line: null, modem: null, vps: null,
    address_changed: null, left_on_vps: null, stopped: null, people: [], connected: 0, can_set_up: true, why_not: "",
}
/** Removed here, but the VPS was silent. */
export const viewLeftOnVPS: HomeVPNView = { ...viewNotSetUp, left_on_vps: { address: VPS_IP, command: "sudo example-clean" } }
export const viewNoDomesticLine: HomeVPNView = { ...viewNotSetUp, can_set_up: false, why_not: "no_domestic_line" }
export const viewNoRouterSetup: HomeVPNView = { ...viewNotSetUp, can_set_up: false, why_not: "not_router_setup" }

/** Public IP, two of three connected. */
export const viewOn: HomeVPNView = {
    ...viewNotSetUp,
    state: "on",
    health: "working",
    way: "public_ip",
    host: PUBLIC_IP,
    port: 443,
    site: { name: SITE, found_in: "nearby", ok: true },
    line: { label: "Home internet", if_name: "enp1s0" },
    modem: { opened_by: "panel", name: "Example modem", outside: "reached", checked_at: "2026-12-22T21:30:00Z" },
    people,
    connected: 2,
}
export const viewLimits: HomeVPNView = { ...viewOn, people: limited, connected: 1 }
export const viewByHand: HomeVPNView = { ...viewOn, modem: { opened_by: "by_hand", name: "", outside: "unknown", checked_at: null } }
export const viewNoModem: HomeVPNView = { ...viewOn, modem: { opened_by: "none", name: "", outside: "reached", checked_at: "2026-12-22T21:30:00Z" } }
export const viewOwnDomain: HomeVPNView = { ...viewOn, host: "vpn.example.org", own_domain: true }

export const viewVPS: HomeVPNView = {
    ...viewOn,
    way: "vps",
    host: VPS_IP,
    modem: null,
    vps: { address: VPS_IP, port: 443, user: "root", host_key: "SHA256:sample", node_id: 12, tunnel: "connected", since: "2026-12-20T08:00:00Z" },
}

/** The public IP goes on, the change to a VPS didn't get through. The jobs are homeRunFailed.vps_unreachable and homeRunNeedsLogin. */
export const viewStopped: HomeVPNView = { ...viewOn, stopped: { way: "vps", needs: "retry", on_vps: false } }
export const viewStoppedLogin: HomeVPNView = { ...viewOn, stopped: { way: "vps", needs: "login", on_vps: false } }

const ill = (health: HomeVPNHealth, over: Partial<HomeVPNView> = {}, view = viewOn): HomeVPNView => ({ ...view, health, ...over })

export const viewStarting = ill("starting", { people: offline, connected: 0 })
/** Foreign sites stop, domestic ones go on. */
export const viewVPNDown = ill("vpn_down")
export const viewLineDown = ill("line_down", { people: offline, connected: 0 })
export const viewVPSDown = ill("vps_down", { people: offline, connected: 0, vps: { ...viewVPS.vps!, tunnel: "down", since: "2026-12-22T21:02:00Z" } }, viewVPS)
export const viewPortClosed = ill("port_closed", {
    people: offline, connected: 0, modem: { ...viewOn.modem!, outside: "not_reached", checked_at: "2026-12-22T21:35:00Z" },
})
export const viewAddressChanged = ill("address_changed", {
    host: "203.0.113.91",
    address_changed: { from: PUBLIC_IP, to: "203.0.113.91", at: "2026-12-22T20:10:00Z" },
    people: offline.map((p) => ({ ...p, needs_new_code: true })),
    connected: 0,
})

export const viewSettingUp: HomeVPNView = { ...viewOn, state: "setting_up", health: "", site: null, modem: null, people: [], connected: 0 }
export const viewFailed: HomeVPNView = { ...viewSettingUp, state: "failed" }
export const viewNeedsLogin: HomeVPNView = { ...viewSettingUp, state: "needs_login", way: "vps", host: VPS_IP }
export const viewSwitchedOff: HomeVPNView = { ...viewOn, state: "switched_off", health: "", people: offline, connected: 0 }

export const personLink: HomeVPNLink = {
    link: `vless://00000000-0000-4000-8000-000000000007@${PUBLIC_IP}:443?type=xhttp&security=reality&sni=${SITE}#Sara`, host: PUBLIC_IP, port: 443,
}

// ── The job ──────────────────────────────────────────────────────────────

const PUBLIC_IP_STEPS: HomeVPNStepId[] = ["modem", "site", "start", "person", "test"]
const VPS_STEPS: HomeVPNStepId[] = ["sign_in", "install", "site", "start", "connect", "person", "test"]

/** Everything before `at` is done, everything after it is still to come. */
const steps = (ids: HomeVPNStepId[], at: HomeVPNStepId | null, state: HomeVPNStep["state"] = "working"): HomeVPNStep[] => {
    const now = at ? ids.indexOf(at) : ids.length
    return ids.map((id, i) => ({ id, state: i < now ? "ok" : i === now ? state : "next", detail: "", percent: null }))
}

export const homeRunIdle: HomeVPNRun = { id: "", way: "", phase: "idle", port: 0, attempt: 0, steps: [], error: null, result: null }
export const homeRunHeld: HomeVPNRun = { ...homeRunIdle, id: "r1", way: "public_ip", phase: "held", port: 443, steps: steps(PUBLIC_IP_STEPS, "modem", "next") }
export const homeRunWorking: HomeVPNRun = { ...homeRunHeld, phase: "working", attempt: 1, steps: steps(PUBLIC_IP_STEPS, "start") }
export const homeRunWorkingVPS: HomeVPNRun = { ...homeRunWorking, id: "r2", way: "vps", steps: steps(VPS_STEPS, "install").map((s) => (s.id === "install" ? { ...s, percent: 40 } : s)) }
export const homeRunDone: HomeVPNRun = {
    ...homeRunWorking, phase: "done", steps: steps(PUBLIC_IP_STEPS, null), result: { subscription_id: 7, name: "Sara", ...personLink },
}
/** The modem said no, so somebody has to add the forward. The rest went through. */
export const homeRunDoneByHand: HomeVPNRun = {
    ...homeRunDone, steps: homeRunDone.steps.map((s) => (s.id === "modem" || s.id === "test" ? { ...s, state: "warn" } : s)),
}
export const homeRunDoneVPS: HomeVPNRun = {
    ...homeRunDone, id: "r2", way: "vps", steps: steps(VPS_STEPS, null),
    result: { ...homeRunDone.result!, link: personLink.link.replace(PUBLIC_IP, VPS_IP), host: VPS_IP },
}

const failed = (step: HomeVPNStepId, code: HomeVPNErrorCode, message: string, params: HomeVPNError["params"] = null): HomeVPNRun => {
    const onVPS = ["sign_in", "install", "connect"].includes(step) || code.startsWith("vps_")
    return {
        ...(onVPS ? homeRunWorkingVPS : homeRunWorking),
        phase: "failed",
        steps: steps(onVPS ? VPS_STEPS : PUBLIC_IP_STEPS, step, "failed"),
        error: { step, code, message, params },
    }
}

/** The job as it stops with each code. modem_refused doesn't stop it: see homeRunDoneByHand. */
export const homeRunFailed: Record<Exclude<HomeVPNErrorCode, "modem_refused" | "vps_login_gone">, HomeVPNRun> = {
    no_site: failed("site", "no_site", "No site that fits was found."),
    port_taken: failed("start", "port_taken", "Port 443 is used by nginx.", { port: 443, holder: "nginx", free: 8443 }),
    start_failed: failed("start", "start_failed", "The VPN server didn't start."),
    vps_unreachable: failed("install", "vps_unreachable", "The VPS doesn't answer."),
    vps_login: failed("sign_in", "vps_login", "The VPS didn't accept the login."),
    vps_host_key: failed("sign_in", "vps_host_key", "This is not the same VPS as before."),
    vps_unfit: failed("sign_in", "vps_unfit", "This VPS can't be used: no room left.", { why: "no room left" }),
    vps_in_use: failed("install", "vps_in_use", "Another panel uses this VPS."),
    install_failed: failed("install", "install_failed", "The install stopped at the upload. Nothing is left on the VPS.", { what: "the upload" }),
    tunnel_down: failed("connect", "tunnel_down", "The router can't connect to the VPN server on the VPS."),
    no_disk: failed("start", "no_disk", "The router has no room left."),
    internal: failed("person", "internal", "Something went wrong here."),
}
/** The panel restarted meanwhile, and the login was only in its memory. */
export const homeRunNeedsLogin: HomeVPNRun = {
    ...homeRunWorkingVPS,
    phase: "needs_login",
    steps: steps(VPS_STEPS, "install", "failed"),
    error: { step: "install", code: "vps_login_gone", message: "The panel restarted. Sign in to the VPS again.", params: null },
}

// ── The sites ────────────────────────────────────────────────────────────

export const sitesIdle: HomeVPNSites = { state: "idle", stage: "", found: [] }
export const sitesSearching: HomeVPNSites = { state: "running", stage: "hosting", found: [{ name: SITE, found_in: "nearby", ms: 9, keeps: true }] }
export const sitesFound: HomeVPNSites = {
    state: "done",
    stage: "known",
    found: [
        { name: SITE, found_in: "nearby", ms: 9, keeps: true },
        { name: "shop.example.net", found_in: "hosting", ms: 14, keeps: true },
        { name: "news.example.com", found_in: "known", ms: 21, keeps: false },
    ],
}
export const sitesNone: HomeVPNSites = { ...sitesFound, found: [] }

// ── Answers by address ───────────────────────────────────────────────────

/** A router without a VPN server, and what each call leads to. Spread it and change what a test needs. */
export const homeVPNAnswers: Record<string, unknown> = {
    "GET /home-vpn": viewNotSetUp,
    "POST /home-vpn/check": { id: "c1" },
    "GET /home-vpn/check": checkIdle,
    "DELETE /home-vpn/check": null,
    "GET /home-vpn/run": homeRunIdle,
    "DELETE /home-vpn/run": () => new Response(null, { status: 204 }),
    "POST /home-vpn/set-up": homeRunWorking,
    "POST /home-vpn/retry": homeRunWorking,
    "PUT /home-vpn/on": viewSwitchedOff,
    "PUT /home-vpn/host": viewOwnDomain,
    "POST /home-vpn/sites": null,
    "GET /home-vpn/sites": sitesIdle,
    "PUT /home-vpn/site": viewOn,
    "POST /home-vpn/people": { ...person(10, "Nima"), ...personLink, link: personLink.link.replace("Sara", "Nima") },
    "GET /home-vpn/people/7/link": personLink,
    "PATCH /home-vpn/people/7": person(7, "Sara"),
    "POST /home-vpn/people/7/new-link": { ...personLink, link: personLink.link.replace("000000000007", "000000000077") },
    "PUT /home-vpn/people/7": person(7, "Sara", { on: false }),
    "DELETE /home-vpn/people/7": () => new Response(null, { status: 204 }),
    "GET /home-vpn/first": firstWaiting,
    "DELETE /home-vpn": { vps: "cleaned", command: "" },
    "DELETE /home-vpn/left": () => new Response(null, { status: 204 }),
    "PUT /network/panel-access": { home_only: true },
}
