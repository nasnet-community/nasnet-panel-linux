import i18n from "@/i18n"
import { isFarsi } from "@/i18n/format"
import { routerDrawing } from "@/components/dashboard/drawing"
import { ltr, named, rate } from "@/components/dashboard/format"
import type { MachineVpn, RouterDrawingProps } from "@/components/machine"
import type { HomeVPNPerson, HomeVPNRun, HomeVPNView } from "@/lib/types/home-vpn"
import type { NetworkOverview } from "@/lib/types/setup"
import { portOf, provenOpen, wayOf, type Kind } from "./story"
import type { TabData } from "./types"

type Away = NonNullable<RouterDrawingProps["away"]>

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`homeVpn:draw.${key}`, values)

function stateOf(kind: Kind, view: HomeVPNView): Away["state"] {
    switch (kind) {
        case "working":
        case "vpn_down": return provenOpen(view) ? "live" : "wait"
        case "address_changed":
        case "new_codes": return view.connected ? "live" : "wait"
        case "starting":
        case "held":
        case "setting_up": return "wait"
        case "line_down":
        case "port_closed": return "down"
        default: return "idle"
    }
}

/** While the way changes, the view still has the old one, so then it says nothing. */
function addressOf(view: HomeVPNView, via: Away["via"]): string | undefined {
    if (via === "vps") return view.vps?.address || undefined
    return view.way === "public_ip" && !view.own_domain ? view.host || undefined : undefined
}

/** The modem is through as soon as it opened the port, a VPS once it let the panel in. */
function setupNews(via: Away["via"], view: HomeVPNView, run?: HomeVPNRun): Partial<Away> {
    const step = (id: string) => run?.steps.find((s) => s.id === id)?.state
    if (via === "vps") return { viaState: "wait", answers: step("sign_in") === "ok" }
    if (step("modem") === "ok") return { viaState: "live", note: t("open", { port: portOf(view, run) }) }
    return { viaState: "wait", note: step("modem") === "warn" ? t("forward") : undefined }
}

function failedNews(code: string | undefined): Partial<Away> {
    switch (code) {
        case "vps_unreachable": return { viaState: "down", note: t("silent") }
        case "tunnel_down": return { answers: true, note: t("notJoined") }
        case "modem_refused": return { viaState: "wait", note: t("forward") }
        default: return {}
    }
}

function namesOf(people: HomeVPNPerson[]): string {
    if (people.length > 2) return t("people", { count: people.length })
    return new Intl.ListFormat(isFarsi() ? "fa" : "en-GB").format(people.map((p) => named(p.name)))
}

/** Who has the new code comes in, the others still call the old address. */
function changedNews(view: HomeVPNView, phone: boolean): Partial<Away> {
    const { from, to } = view.address_changed ?? {}
    const note = to ? t("newIP", { ip: ltr(to) }) : undefined
    // a domain keeps its codes, whoever still gets in is just counted
    if (view.own_domain) return { note }
    const ahead = view.people.filter((p) => p.on && !p.needs_new_code)
    const behind = view.people.filter((p) => p.needs_new_code)
    return {
        note,
        ...(ahead.length ? { name: namesOf(ahead), sub: t("newCode", { count: ahead.length }) } : { sub: t(phone ? "oldCodes" : "nobodyNew") }),
        lost: from && behind.length ? { name: namesOf(behind), address: from, note: t("oldIP") } : undefined,
    }
}

/** How many are on it and how fast. A phone has no room for the speed. */
function trafficNews(view: HomeVPNView, phone: boolean): Partial<Away> {
    const speed = view.people.reduce((sum, p) => sum + p.bits_per_second, 0)
    return view.connected && speed && !phone ? { sub: t("busy", { count: view.connected, rate: rate(speed) }) } : {}
}

function newsOf(kind: Kind, via: Away["via"], view: HomeVPNView, run: HomeVPNRun | undefined, phone: boolean): Partial<Away> {
    switch (kind) {
        case "setting_up": return { sub: t("notYet"), ...setupNews(via, view, run) }
        case "failed": return { sub: t("notYet"), ...failedNews(run?.error?.code) }
        case "needs_login": return { sub: t("notYet"), answers: run?.error?.code === "vps_login" }
        case "held":
        case "starting": return { sub: t("notYet") }
        case "switched_off": return { sub: t(phone ? "cant" : "cantNow"), answers: view.vps?.tunnel === "connected" }
        case "line_down": return { sub: t("cant") }
        case "vps_down": return { sub: t("cant"), tone: "bad", viaState: "down", note: t("silent") }
        case "port_closed": return { sub: t("cant"), ...(via === "modem" && { viaState: "wait", note: t("closed", { port: portOf(view) }) }) }
        case "address_changed": return changedNews(view, phone)
        default: return trafficNews(view, phone)
    }
}

/** The way in from outside, for the drawing. */
export function awayOf(kind: Kind, view: HomeVPNView, run?: HomeVPNRun, phone = false): Away {
    const via = wayOf(view, run) === "vps" ? "vps" : view.modem?.opened_by === "none" ? "direct" : "modem"
    return {
        via, state: stateOf(kind, view), count: view.connected, address: addressOf(view, via), over: view.line?.if_name,
        ...newsOf(kind, via, view, run, phone),
    }
}

function withDelay(vpn: MachineVpn | undefined, overview: NetworkOverview): MachineVpn | undefined {
    const ms = overview.paths.find((p) => p.id === "foreign")?.latency_ms
    return vpn?.state === "working" && ms ? { ...vpn, detail: t("vpnOn", { ms: Math.round(ms) }) } : vpn
}

/** This router with the way in. The home side comes in only where it tells that home still works. */
export function tabDrawing({ kind, view, run, overview, interfaces, phone }: TabData): RouterDrawingProps | null {
    if (!overview) return null
    const drawn = routerDrawing(overview, interfaces, phone)
    return {
        ...drawn,
        vpn: withDelay(drawn.vpn, overview),
        down: kind === "vps_down" ? drawn.down : undefined,
        wifiState: drawn.down?.find((l) => l.port === "wifi")?.state,
        away: awayOf(kind, view, run, phone),
    }
}
