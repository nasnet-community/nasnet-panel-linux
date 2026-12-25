import type { BlockedDomainSummary } from "@/lib/types"
import type { Verdict } from "@/lib/types/network"
import type {
    ConnectionType,
    DetectPort,
    DetectView,
    DomainCheck,
    FirstConnection,
    HistoryHour,
    NetworkHistory,
    NetworkOverview,
    OpenPortResult,
    OverviewDevice,
    OverviewLine,
    OverviewVPN,
    ServerAddress,
    ServerOverview,
    ServerPlan,
    ServerRun,
    ServerSetupRequest,
    ServerStepId,
    SetupPlan,
    SetupRequest,
    SetupRun,
    SetupStep,
    SetupStepId,
    SetupView,
    SetupWifiNetwork,
} from "@/lib/types/setup"

// The sample home and the sample server of the design boards, one state each.
// Today is 22 December 2026, a little before 22:00.

export const NOW = "2026-12-22T21:40:00Z"
const NOW_UNIX = Date.parse(NOW) / 1000

const at = (time: string, day = 22) => `2026-12-${String(day).padStart(2, "0")}T${time}:00Z`
const GB = 1e9
const MBIT = 1e6

// ── Panel state ──────────────────────────────────────────────────────────

const routerView: SetupView = {
    role: "router",
    mode: "easy",
    wizard: "done",
    step: "",
    setup: "two_lines",
    new_install: true,
    finished_at: at("18:19", 14),
    default_password: false,
}

export const routerEasy: SetupView = routerView
export const routerAdvanced: SetupView = { ...routerView, mode: "advanced" }
export const routerNew: SetupView = {
    ...routerView, wizard: "not_started", setup: "", finished_at: null, default_password: true,
}
export const routerInProgress: SetupView = { ...routerNew, wizard: "in_progress", step: "wan" }
export const routerSkipped: SetupView = { ...routerNew, wizard: "skipped" }

export const serverEasy: SetupView = { ...routerView, role: "server", setup: "" }
export const serverAdvanced: SetupView = { ...serverEasy, mode: "advanced" }
export const serverNew: SetupView = {
    ...serverEasy, wizard: "not_started", finished_at: null, default_password: true,
}

// ── Finding the lines ────────────────────────────────────────────────────

const emptyPort: DetectPort = {
    interface_id: 0,
    key: "",
    if_name: "",
    kind: "ethernet",
    driver: "igc",
    speed_mbit: 0,
    cable: false,
    cable_changed_at: null,
    state: "no_cable",
    address: "",
    gateway: "",
    public_ip: "",
    dish: false,
    reaches: "",
    guess: "",
    reason: "",
    you: false,
    role: "unassigned",
}

const port = (id: number, over: Partial<DetectPort> = {}): DetectPort => ({
    ...emptyPort,
    interface_id: id,
    key: `52:54:00:4e:4e:0${id}`,
    if_name: `enp${id}s0`,
    ...over,
})

const fiberPort = port(1, {
    cable: true, speed_mbit: 1000, state: "done", address: "192.168.1.34", gateway: "192.168.1.1",
    public_ip: "192.0.2.77", reaches: "domestic", guess: "domestic", reason: "domestic_address",
})
const dishPort = port(2, {
    cable: true, speed_mbit: 1000, state: "done", address: "100.78.12.34", gateway: "100.64.0.1",
    public_ip: "198.51.100.90", dish: true, reaches: "foreign", guess: "starlink", reason: "dish",
})
const homePort = port(3, {
    cable: true, speed_mbit: 1000, state: "done", reaches: "none", guess: "home", reason: "no_address", you: true,
})
const freePort = port(4, { guess: "home" })

export const detectIdle: DetectView = {
    state: "idle",
    started_at: null,
    seconds_left: 0,
    dish_found: false,
    ports: [port(1, { cable: true }), port(2, { cable: true }), port(3, { cable: true, you: true }), port(4)],
    suggestion: { setup: "", domestic_id: null, starlink_id: null, home_ids: [], sure: false },
}

export const detectRunning: DetectView = {
    ...detectIdle,
    state: "running",
    started_at: at("21:39"),
    seconds_left: 12,
    ports: [
        fiberPort,
        port(2, { cable: true, speed_mbit: 1000, state: "checking" }),
        port(3, { cable: true, speed_mbit: 1000, state: "waiting", you: true }),
        freePort,
    ],
}

/** Two lines, and a real dish answered. */
export const detectTwoLines: DetectView = {
    state: "done",
    started_at: at("21:39"),
    seconds_left: 0,
    dish_found: true,
    ports: [fiberPort, dishPort, homePort, freePort],
    suggestion: { setup: "two_lines", domestic_id: 1, starlink_id: 2, home_ids: [3, 4], sure: true },
}

/** Two lines, but no dish answered, so the ports are a guess. */
export const detectGuess: DetectView = {
    ...detectTwoLines,
    dish_found: false,
    ports: [fiberPort, { ...dishPort, dish: false, reason: "foreign_address" }, homePort, freePort],
    suggestion: { ...detectTwoLines.suggestion, sure: false },
}

/** The same guess a moment after the cable in enp2s0 was pulled. */
export const detectUnplugged: DetectView = {
    ...detectGuess,
    ports: detectGuess.ports.map((p) =>
        p.interface_id === 2 ? { ...p, cable: false, speed_mbit: 0, cable_changed_at: "2026-12-22T21:39:56Z" } : p,
    ),
}

/** Only the domestic line answers. */
export const detectOneLine: DetectView = {
    ...detectTwoLines,
    dish_found: false,
    ports: [
        fiberPort,
        port(2, { cable: true, speed_mbit: 1000, state: "done", reaches: "none", reason: "no_address" }),
        homePort,
        freePort,
    ],
    suggestion: { setup: "domestic_only", domestic_id: 1, starlink_id: null, home_ids: [3, 4], sure: false },
}

export const wifiPort = port(5, {
    if_name: "wlp4s0", key: "52:54:00:4e:4e:05", kind: "wifi", driver: "mt7921e", state: "waiting",
})

/** The same machine with a Wi-Fi card. */
export const detectWithWifi: DetectView = { ...detectTwoLines, ports: [...detectTwoLines.ports, wifiPort] }

export const setupWifiNetworks: SetupWifiNetwork[] = [
    { ssid: "STARLINK", signal: "strong", secure: true, starlink_like: true },
    { ssid: "Upstairs", signal: "ok", secure: true, starlink_like: false },
    { ssid: "Cafe Guest", signal: "weak", secure: false, starlink_like: false },
]

// ── Router setup ─────────────────────────────────────────────────────────

export const HOME_URL = "https://10.77.0.1:9761/k3m9xt"

export const setupRequest: SetupRequest = {
    request_id: "7f0c1a52-6f3e-4a4e-9a7b-2f1f3f6c0d11",
    setup: "two_lines",
    domestic: { interface_id: 1, label: "Home fiber" },
    starlink: { interface_id: 2, label: "Starlink" },
    home: { interface_ids: [3, 4], cidr: "10.77.0.1/24" },
    wifi: { interface_id: 5, ssid: "Rahimi Home", psk: "sample-pass-22", both_bands: false },
    vpn: { source: "nasnet" },
    confirmed: false,
}

/** GET /network/setup/current: the same answers with the secrets left out. */
export const currentSetup: SetupRequest = {
    ...setupRequest,
    request_id: "",
    wifi: { ...setupRequest.wifi!, psk: "" },
    vpn: { source: "nasnet", text: "", name: "NasNet VPN" },
}

export const planGood: SetupPlan = {
    ops: ["Use enp1s0 for Home fiber", "Use enp2s0 for Starlink", "Start the home network on enp3s0 and enp4s0", "Start Rahimi Home", "Connect NasNet VPN"],
    verdicts: [],
    address_changes: true,
    panel_urls: [HOME_URL],
    vpn: { name: "NasNet VPN", server: "" },
}

export const planRefused: SetupPlan = {
    ...planGood,
    verdicts: [
        { rule: "V35", level: "reject", message: "The name can't contain starlink.", field: "wifi.ssid" },
        { rule: "V12", level: "reject", message: "192.168.1.0/24 is already used by Home fiber.", field: "home.cidr" },
    ],
}

const STEP_IDS: SetupStepId[] = ["domestic", "starlink", "vpn", "home", "wifi", "page"]

const steps = (over: Partial<Record<SetupStepId, Partial<SetupStep>>>, rest: SetupStep["state"]): SetupStep[] =>
    STEP_IDS.map((id) => ({ id, state: rest, latency_ms: null, detail: "", ...over[id] }))

export const runIdle: SetupRun = {
    id: "",
    plan_id: 0,
    phase: "idle",
    setup: "",
    started_at: null,
    deadline_unix: null,
    seconds_left: null,
    steps: [],
    address_changes: false,
    panel_urls: [],
    confirm_token: "",
    vpn: { source: "nasnet", state: "none", next_try_unix: null, error: "" },
    undo_reason: "",
    error: null,
    request: null,
}

export const runApplying: SetupRun = {
    ...runIdle,
    id: "run-41",
    plan_id: 41,
    phase: "applying",
    setup: "two_lines",
    started_at: at("21:38"),
    steps: steps({
        domestic: { state: "ok", latency_ms: 14 },
        starlink: { state: "ok", latency_ms: 38 },
        vpn: { state: "working" },
    }, "next"),
    address_changes: true,
    panel_urls: [HOME_URL],
    vpn: { source: "nasnet", state: "connecting", next_try_unix: null, error: "" },
    request: currentSetup,
}

/** Done, but this browser has to come back through the new address. */
export const runWaiting: SetupRun = {
    ...runApplying,
    phase: "waiting",
    deadline_unix: NOW_UNIX + 161,
    seconds_left: 161,
    steps: steps({
        domestic: { state: "ok", latency_ms: 14 },
        starlink: { state: "ok", latency_ms: 38 },
        vpn: { state: "ok", latency_ms: 74 },
        page: { state: "waiting" },
    }, "ok"),
    confirm_token: "sample-token",
    vpn: { source: "nasnet", state: "connected", next_try_unix: null, error: "" },
}

export const runKept: SetupRun = {
    ...runWaiting,
    phase: "kept",
    deadline_unix: null,
    seconds_left: null,
    steps: runWaiting.steps.map((s) => ({ ...s, state: "ok" })),
    confirm_token: "",
}

export const runKeptNoVPN: SetupRun = {
    ...runKept,
    steps: runKept.steps.map((s) => (s.id === "vpn" ? { ...s, state: "failed", latency_ms: null } : s)),
    vpn: { source: "nasnet", state: "failed", next_try_unix: NOW_UNIX + 94, error: "NasNet didn't answer" },
}

export const runRolledBack: SetupRun = {
    ...runWaiting,
    phase: "rolled_back",
    deadline_unix: null,
    seconds_left: null,
    confirm_token: "",
    vpn: { source: "nasnet", state: "none", next_try_unix: null, error: "" },
    undo_reason: "not_opened",
}

export const runFailed: SetupRun = {
    ...runRolledBack,
    phase: "failed",
    steps: steps({
        domestic: { state: "ok", latency_ms: 14 },
        starlink: { state: "failed", detail: "No address on enp2s0" },
    }, "next"),
    undo_reason: "step_failed",
    error: { step: "starlink", message: "enp2s0 got no address in 30 seconds" },
}

// ── Router overview and history ──────────────────────────────────────────

const device = (n: number, name: string, by: "cable" | "wifi", down: number, up: number): OverviewDevice => ({
    mac: `52:54:00:aa:00:0${n}`,
    name,
    ip: `10.77.0.${100 + n}`,
    by,
    port: by === "cable" ? "enp3s0" : "wlp4s0",
    rx_bps: down * MBIT,
    tx_bps: up * MBIT,
})

const fiberLine: OverviewLine = {
    if_name: "enp1s0", slot: "domestic", label: "Home fiber", state: "working", address: "192.168.1.34",
    gateway_ms: 1, internet_ms: 14, loss_pct: 0, ms_low: 13, ms_high: 15,
    rx_bps: 0.8 * MBIT, tx_bps: 0.1 * MBIT, today_rx: 8.3 * GB, today_tx: 0.9 * GB,
}
const starlinkLine: OverviewLine = {
    if_name: "enp2s0", slot: "secondary", label: "Starlink", state: "working", address: "100.78.12.34",
    gateway_ms: 28, internet_ms: 38, loss_pct: 0.4, ms_low: 32, ms_high: 56,
    rx_bps: 23.9 * MBIT, tx_bps: 1.2 * MBIT, today_rx: 20.1 * GB, today_tx: 2.2 * GB,
}
const nasnetVPN: OverviewVPN = {
    id: 1, name: "NasNet VPN", source: "nasnet", server: "", place: "Amsterdam", state: "in_use", line: "Starlink",
    since: at("07:58"), last_handshake: "2026-12-22T21:39:12Z", internet_ms: 74, loss_pct: 0.4, ms_low: 68, ms_high: 90,
    rx_bps: 23.9 * MBIT, tx_bps: 1.2 * MBIT, today_rx: 20.1 * GB, today_tx: 2.2 * GB, share_pct: 100,
}
const spareVPN: OverviewVPN = {
    id: 2, name: "Frankfurt", source: "own", server: "198.51.100.24:51820", place: "", state: "spare", line: "Starlink",
    since: at("07:58"), last_handshake: "2026-12-22T21:39:00Z", internet_ms: 92, loss_pct: 0, ms_low: 88, ms_high: 96,
    rx_bps: 0, tx_bps: 0, today_rx: 0.9 * GB, today_tx: 0.1 * GB, share_pct: 4,
}

export const overviewWorking: NetworkOverview = {
    checked_at: "2026-12-22T21:39:40Z",
    state: "working",
    paths: [
        { id: "domestic", state: "working", line: "Home fiber", line_if: "enp1s0", vpn: "", latency_ms: 14, since: at("18:20", 14) },
        { id: "foreign", state: "working", line: "Starlink", line_if: "enp2s0", vpn: "NasNet VPN", latency_ms: 74, since: at("07:58") },
    ],
    lines: [fiberLine, starlinkLine],
    vpns: [nasnetVPN],
    today: {
        rx: 28.4 * GB,
        tx: 3.1 * GB,
        domestic: { rx: 8.3 * GB, tx: 0.9 * GB },
        foreign: { rx: 20.1 * GB, tx: 2.2 * GB },
    },
    vpn_retry: null,
    last_vpn_drop: { from: at("03:12"), to: at("07:58"), taken_over_by: "" },
    home: {
        wired: 3,
        wifi: 6,
        wired_bps: 18.2 * MBIT,
        wifi_bps: 7.8 * MBIT,
        wifi_name: "Rahimi Home",
        wifi_live: { state: "on", reason: "", network: "Rahimi Home" },
        devices: [
            device(1, "Living room TV", "cable", 17.8, 0.4),
            device(2, "Sara's laptop", "wifi", 5.9, 0.5),
            device(3, "Reza's phone", "wifi", 1, 0.1),
            device(4, "Kids tablet", "wifi", 0.3, 0),
            device(5, "NAS", "cable", 0, 0),
            device(6, "Printer", "cable", 0, 0),
            device(7, "Mina's phone", "wifi", 0, 0),
            device(8, "Kitchen speaker", "wifi", 0, 0),
            device(9, "Doorbell", "wifi", 0, 0),
        ],
    },
}

/** Advanced home with a second VPN standing by. */
export const overviewTwoVPNs: NetworkOverview = {
    ...overviewWorking,
    vpns: [
        { ...nasnetVPN, today_rx: 19.2 * GB, today_tx: 2.1 * GB, share_pct: 96 },
        spareVPN,
    ],
    last_vpn_drop: { from: at("03:12"), to: at("03:14"), taken_over_by: "Frankfurt" },
}

export const overviewVPNDown: NetworkOverview = {
    ...overviewWorking,
    state: "vpn_down",
    paths: [
        overviewWorking.paths[0],
        { id: "foreign", state: "blocked", line: "Starlink", line_if: "enp2s0", vpn: "NasNet VPN", latency_ms: null, since: at("21:02") },
    ],
    lines: [fiberLine, { ...starlinkLine, rx_bps: 0, tx_bps: 0, today_rx: 18.4 * GB, today_tx: 2.1 * GB }],
    vpns: [{
        ...nasnetVPN, state: "down", since: at("21:02"), last_handshake: at("20:59"), internet_ms: null, loss_pct: 100,
        ms_low: null, ms_high: null, rx_bps: 0, tx_bps: 0, today_rx: 18.4 * GB, today_tx: 2.1 * GB,
    }],
    today: {
        rx: 26.7 * GB,
        tx: 3 * GB,
        domestic: { rx: 8.3 * GB, tx: 0.9 * GB },
        foreign: { rx: 18.4 * GB, tx: 2.1 * GB },
    },
    vpn_retry: { next_try_unix: NOW_UNIX + 72, every_seconds: 120 },
    last_vpn_drop: { from: at("21:02"), to: null, taken_over_by: "" },
    home: {
        ...overviewWorking.home,
        wired_bps: 0.1 * MBIT,
        wifi_bps: 0.8 * MBIT,
        devices: overviewWorking.home.devices.map((d, i) => ({ ...d, rx_bps: i < 4 ? 0.2 * MBIT : 0, tx_bps: 0 })),
    },
}

/** The domestic line is out; the VPN over Starlink still works. */
export const overviewLineDown: NetworkOverview = {
    ...overviewWorking,
    state: "line_down",
    paths: [
        { ...overviewWorking.paths[0], state: "down", latency_ms: null, since: at("21:10") },
        overviewWorking.paths[1],
    ],
    lines: [
        { ...fiberLine, state: "down", gateway_ms: null, internet_ms: null, loss_pct: 100, ms_low: null, ms_high: null, rx_bps: 0, tx_bps: 0 },
        starlinkLine,
    ],
}

export const overviewNotSetUp: NetworkOverview = {
    checked_at: "2026-12-22T21:39:40Z",
    state: "not_set_up",
    paths: [
        { id: "domestic", state: "not_set", line: "", line_if: "", vpn: "", latency_ms: null, since: null },
        { id: "foreign", state: "not_set", line: "", line_if: "", vpn: "", latency_ms: null, since: null },
    ],
    lines: [],
    vpns: [],
    today: { rx: 0, tx: 0, domestic: { rx: 0, tx: 0 }, foreign: { rx: 0, tx: 0 } },
    vpn_retry: null,
    last_vpn_drop: null,
    home: { wired: 0, wifi: 0, wired_bps: 0, wifi_bps: 0, wifi_name: "", wifi_live: { state: "off", reason: "", network: "" }, devices: [] },
}

// Share of the day's traffic per hour, from 22:00 yesterday to now.
const DOMESTIC_SHARE = [5, 3, 2, 1, 1, 1, 1, 1, 2, 3, 4, 4, 5, 5, 4, 4, 5, 6, 7, 8, 9, 9, 7, 3]
const FOREIGN_SHARE = [6, 5, 3, 1, 1, 0, 0, 0, 0, 0, 2, 3, 4, 5, 5, 4, 5, 6, 8, 10, 11, 11, 7, 3]

function historyHours(foreignRx: number, foreignTx: number): HistoryHour[] {
    const part = (share: number[], i: number, total: number) =>
        Math.round((share[i] / share.reduce((a, b) => a + b, 0)) * total)
    const start = Date.parse(at("22:00", 21))
    return DOMESTIC_SHARE.map((_, i) => ({
        at: new Date(start + i * 3600_000).toISOString(),
        domestic_rx: part(DOMESTIC_SHARE, i, 8.3 * GB),
        domestic_tx: part(DOMESTIC_SHARE, i, 0.9 * GB),
        foreign_rx: part(FOREIGN_SHARE, i, foreignRx),
        foreign_tx: part(FOREIGN_SHARE, i, foreignTx),
    }))
}

/** A break in the night, fine since. */
export const historyDay: NetworkHistory = {
    from: at("21:40", 21),
    to: NOW,
    hours: historyHours(20.1 * GB, 2.2 * GB),
    spans: [
        { path: "domestic", from: at("21:40", 21), to: NOW, state: "working" },
        { path: "foreign", from: at("21:40", 21), to: at("03:12"), state: "working" },
        { path: "foreign", from: at("03:12"), to: at("07:58"), state: "blocked" },
        { path: "foreign", from: at("07:58"), to: NOW, state: "working" },
    ],
}

export const historyVPNDown: NetworkHistory = {
    ...historyDay,
    hours: historyHours(18.4 * GB, 2.1 * GB),
    spans: [
        ...historyDay.spans.slice(0, 3),
        { path: "foreign", from: at("07:58"), to: at("21:02"), state: "working" },
        { path: "foreign", from: at("21:02"), to: NOW, state: "blocked" },
    ],
}

export const historyEmpty: NetworkHistory = { from: at("21:40", 21), to: NOW, hours: [], spans: [] }

// ── VPN server setup ─────────────────────────────────────────────────────

export const SERVER_IP = "203.0.113.24"

export const serverAddress: ServerAddress = {
    ip: SERVER_IP, source: "interface", ipv6: "", saved: "", saved_kind: "",
}

const domain = (state: DomainCheck["state"], addresses: string[], name = "vpn.example.com"): DomainCheck => ({
    domain: name, state, addresses, record: { type: "A", name: "vpn", value: SERVER_IP },
})

export const domainHere = domain("here", [SERVER_IP])
export const domainElsewhere = domain("elsewhere", ["198.51.100.7"])
export const domainNotFound = domain("not_found", [])
export const domainProxied = domain("proxied", ["192.0.2.200"])
export const domainInvalid = domain("invalid", [], "vpn example")

export const serverRequest: ServerSetupRequest = {
    address: { kind: "ip", value: SERVER_IP },
    person: { name: "Sara", data_limit_bytes: 0, days: 0 },
    connection: { type: "vless_reality", port: 0 },
}

export const serverPlan: ServerPlan = {
    address: serverRequest.address,
    person: serverRequest.person,
    connection: { type: "vless_reality", port: 443, target: "www.example.com", chosen: false },
    certificate: false,
    firewall: { tool: "ufw", opens: ["443/tcp"] },
    verdicts: [],
}

export const portOpened: OpenPortResult = { state: "opened", port: 8388, protos: ["tcp", "udp"], detail: "" }
export const portDenied: OpenPortResult = { ...portOpened, state: "denied", detail: "ufw: you need to be root" }
export const portUnreadable: OpenPortResult = { ...portOpened, state: "failed", detail: "ufw on this server couldn't be read, so the panel can't open the port. Open it by hand: sudo ufw allow 8388/tcp && sudo ufw allow 8388/udp" }
export const firewallUnreadable: Verdict = { rule: "firewall_unreadable", level: "warn", field: "firewall.tool", message: "ufw on this server couldn't be read, so the panel can't open the port. Open it by hand: sudo ufw allow 443/tcp" }

export const serverRunIdle: ServerRun = { id: "", phase: "idle", steps: [], error: null, result: null }

const serverSteps = (states: Partial<Record<ServerStepId, ServerRun["steps"][number]["state"]>>): ServerRun["steps"] =>
    (["keys", "person", "port", "start", "answer"] as const).map((id) => ({ id, state: states[id] ?? "next" }))

export const serverRunApplying: ServerRun = {
    id: "server-7",
    phase: "applying",
    steps: serverSteps({ keys: "ok", person: "ok", port: "working" }),
    error: null,
    result: null,
}

/** Another program holds port 443, so the steps before it were undone. */
export const serverRunFailed: ServerRun = {
    ...serverRunApplying,
    phase: "failed",
    steps: serverSteps({ keys: "undone", person: "undone", port: "failed" }),
    error: { step: "port", message: "Port 443 is already used", holder: "nginx", free_port: 8444 },
}

const CONNECTION: ConnectionType = "vless_reality"

export const serverRunDone: ServerRun = {
    ...serverRunApplying,
    phase: "done",
    steps: serverSteps({ keys: "ok", person: "ok", port: "ok", start: "ok", answer: "ok" }),
    result: {
        subscription_id: 1,
        uuid: "00000000-0000-4000-8000-000000000001",
        name: "Sara",
        link: `vless://00000000-0000-4000-8000-000000000001@${SERVER_IP}:443?security=reality&sni=www.example.com#Sara`,
        sub_url: `https://${SERVER_IP}:8443/sub/sample`,
        type: CONNECTION,
        port: 443,
    },
}

export const firstWaiting: FirstConnection = {
    connected: false, at: null, bytes: 0, port_reached: false, packets: 0, seconds_waiting: 14,
}
export const firstConnected: FirstConnection = {
    connected: true, at: "2026-12-22T21:39:52Z", bytes: 1.2e6, port_reached: true, packets: 840, seconds_waiting: 0,
}
/** Nothing arrives: the provider's firewall. */
export const firstNothingArrives: FirstConnection = { ...firstWaiting, seconds_waiting: 121 }
/** Packets arrive, nobody gets in: the wrong code. */
export const firstWrongCode: FirstConnection = { ...firstWaiting, port_reached: true, packets: 36, seconds_waiting: 121 }

// ── VPN server overview ──────────────────────────────────────────────────

const monthDays = (total: number) =>
    Array.from({ length: 30 }, (_, i) => {
        const share = (total / 30) * (1 + 0.25 * Math.sin(i / 2.2))
        return {
            date: new Date(Date.parse("2026-11-23T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10),
            rx: Math.round(share * 0.9),
            tx: Math.round(share * 0.1),
        }
    })

/** The usual evening: 12 people in, three who need something. */
export const serverOverviewGood: ServerOverview = {
    people: {
        connected: 12,
        total: 31,
        devices: 17,
        attention: [
            { subscription_id: 7, uuid: "00000000-0000-4000-8000-000000000007", name: "Omid", kind: "ending", ends_at: at("20:00", 24), left_bytes: null, limit_bytes: null },
            { subscription_id: 6, uuid: "00000000-0000-4000-8000-000000000006", name: "Leila", kind: "data", ends_at: null, left_bytes: 2.9 * GB, limit_bytes: 50 * GB },
            { subscription_id: 8, uuid: "00000000-0000-4000-8000-000000000008", name: "Parisa", kind: "data", ends_at: null, left_bytes: 1.4 * GB, limit_bytes: 30 * GB },
        ],
    },
    health: { state: "good", cpu_pct: 14, memory_pct: 38, disk_pct: 22, uptime_seconds: 19 * 86_400 },
    month: { total: 1840 * GB, per_day: 61 * GB, days: monthDays(1840 * GB) },
    now: [
        { subscription_id: 4, name: "Nima", devices: 3 },
        { subscription_id: 1, name: "Sara", devices: 2 },
        { subscription_id: 2, name: "Reza", devices: 1 },
        { subscription_id: 3, name: "Mina", devices: 1 },
        { subscription_id: 5, name: "Dariush", devices: 1 },
        { subscription_id: 6, name: "Leila", devices: 1 },
        { subscription_id: 7, name: "Omid", devices: 1 },
        { subscription_id: 8, name: "Parisa", devices: 1 },
        { subscription_id: 9, name: "Kian", devices: 2 },
        { subscription_id: 10, name: "Tara", devices: 2 },
        { subscription_id: 11, name: "Arash", devices: 1 },
        { subscription_id: 12, name: "Yas", devices: 1 },
    ],
    servers: [{
        node_id: 1, name: "This server", address: SERVER_IP, state: "working", cpu_pct: 14, memory_pct: 38, disk_pct: 22,
        people: 12, devices: 17, rx_bps: 80.2 * MBIT, tx_bps: 7.2 * MBIT, month: 1840 * GB,
    }],
    peak: {
        from_hour: 20,
        to_hour: 23,
        average: 13,
        hours: [6, 4, 3, 2, 1, 1, 1, 2, 3, 4, 5, 6, 7, 7, 6, 6, 7, 8, 10, 11, 13, 14, 12, 9],
    },
    top: [
        { name: "Nima", bytes: 212 * GB },
        { name: "Sara", bytes: 184 * GB },
        { name: "Dariush", bytes: 156 * GB },
        { name: "Reza", bytes: 131 * GB },
        { name: "Mina", bytes: 118 * GB },
        { name: "Omid", bytes: 74 * GB },
    ],
    today: { rx: 52 * GB, tx: 6 * GB },
}

/** Advanced, with two more servers. */
export const serverOverviewThree: ServerOverview = {
    ...serverOverviewGood,
    servers: [
        { ...serverOverviewGood.servers[0], people: 5, devices: 7, rx_bps: 38 * MBIT, tx_bps: 3.6 * MBIT, month: 740 * GB },
        {
            node_id: 2, name: "Frankfurt", address: "198.51.100.61", state: "working", cpu_pct: 31, memory_pct: 57, disk_pct: 41,
            people: 4, devices: 6, rx_bps: 30.4 * MBIT, tx_bps: 2.6 * MBIT, month: 680 * GB,
        },
        {
            node_id: 3, name: "Amsterdam", address: "192.0.2.18", state: "working", cpu_pct: 19, memory_pct: 44, disk_pct: 33,
            people: 3, devices: 4, rx_bps: 11.8 * MBIT, tx_bps: 1 * MBIT, month: 420 * GB,
        },
    ],
}

/** Set up a moment ago: one person, nobody in yet. */
export const serverOverviewEmpty: ServerOverview = {
    people: { connected: 0, total: 1, devices: 0, attention: [] },
    health: { state: "good", cpu_pct: 3, memory_pct: 21, disk_pct: 9, uptime_seconds: 3600 },
    month: { total: 0, per_day: 0, days: [] },
    now: [],
    servers: [{
        ...serverOverviewGood.servers[0], cpu_pct: 3, memory_pct: 21, disk_pct: 9, people: 0, devices: 0, rx_bps: 0, tx_bps: 0, month: 0,
    }],
    peak: { from_hour: 0, to_hour: 0, average: 0, hours: Array<number>(24).fill(0) },
    top: [],
    today: { rx: 0, tx: 0 },
}

export const serverOverviewBusy: ServerOverview = {
    ...serverOverviewGood,
    health: { state: "busy", cpu_pct: 93, memory_pct: 81, disk_pct: 64, uptime_seconds: 19 * 86_400 },
    servers: [{ ...serverOverviewGood.servers[0], cpu_pct: 93, memory_pct: 81, disk_pct: 64 }],
}

// ── Answers by address ───────────────────────────────────────────────────

/** What a working panel answers, by "METHOD /path". Spread it and change what a test needs. */
/** Everybody ever added, those without access too. */
export const peopleCounts = { all: 43, active: 30, paused: 2, expired: 8, cancelled: 0, traffic_exhausted: 2 }

export const blockedSites: BlockedDomainSummary = {
    domains: [
        { domain: "ads.example.com", rejected_count: 612, node_count: 2, last_seen: at("19:00") },
        { domain: "tracker.example.org", rejected_count: 288, node_count: 1, last_seen: at("19:00") },
    ],
    total_rejected: 1240,
    total_accepted: 46_900,
    rejection_rate: 2.58,
}

export const setupAnswers: Record<string, unknown> = {
    "GET /setup": routerEasy,
    "PUT /setup/mode": routerAdvanced,
    "PUT /setup/wizard": routerSkipped,
    "POST /setup/confirm": { kept: true },
    "POST /network/setup/detect": detectRunning,
    "GET /network/setup/detect": detectTwoLines,
    "POST /network/setup/wifi/scan": { networks: setupWifiNetworks },
    "POST /network/setup/wifi/join": null,
    "DELETE /network/setup/wifi/join": null,
    "POST /network/setup/plan": planGood,
    "POST /network/setup/apply": runApplying,
    "GET /network/setup/run": runIdle,
    "POST /network/setup/confirm": null,
    "POST /network/setup/undo": null,
    "GET /network/setup/current": currentSetup,
    "GET /network/overview": overviewWorking,
    "GET /network/history": historyDay,
    "POST /network/vpn/retry": { next_try_unix: NOW_UNIX + 120, every_seconds: 120 },
    "GET /setup/server/overview": serverOverviewGood,
    "GET /admin/subscriptions/counts": peopleCounts,
    "GET /admin/analytics/blocked-domains": blockedSites,
    "GET /setup/server/address": serverAddress,
    "POST /setup/server/domain": domainHere,
    "POST /setup/server/plan": serverPlan,
    "POST /setup/server/apply": serverRunApplying,
    "GET /setup/server/run": serverRunIdle,
    "GET /setup/server/first": firstWaiting,
    "POST /setup/server/open-port": portOpened,
}
