import i18n from "@/i18n"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import type { NetworkOverview, OverviewPath, OverviewVPN } from "@/lib/types/setup"
import { mainVPN } from "./drawing"
import { ago, clock, day, daysUntil, duration, ltr, named } from "./format"
import { needNewCode, portClosedKey } from "./vpn-server-words"

const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`dashboard:${key}`, options)

/** "at 21:02", "yesterday at 21:02", "on 14 December", or nothing when it isn't known. */
export function when(at: string | null | undefined, now: number): string {
    if (!at) return ""
    const days = daysUntil(at, now)
    if (days === 0) return t("when.at", { time: clock(at) })
    return days === -1 ? t("when.yesterday", { time: clock(at) }) : t("when.on", { day: day(at) })
}

export const theVPN = (v: OverviewVPN | undefined): string => (!v ? t("story.theVpn") : v.source === "nasnet" ? t("story.nasnet") : named(v.name))

/** The same at the start of a sentence. A name somebody typed stays as it is. */
const startVPN = (v: OverviewVPN | undefined): string => {
    const words = theVPN(v)
    return v && v.source !== "nasnet" ? words : words.charAt(0).toUpperCase() + words.slice(1)
}

export type StoryKind = "fine" | "vpn" | "line" | "add_vpn" | "attention" | "setup" | "people" | "new_codes"

export interface Story {
    kind: StoryKind
    title: string
    lead: string
}

const text = (kind: StoryKind, key: string, options?: Record<string, unknown>): Story => ({ kind, title: t(`story.${key}.title`, options), lead: t(`story.${key}.lead`, options) })

const BROKEN = ["blocked", "down"]
const broken = (p: OverviewPath | undefined) => !!p && BROKEN.includes(p.state)

/** What keeps people away from home out, and somebody has to do. */
function peopleStory(v: HomeVPNView, now: number): Story | undefined {
    if (v.state !== "on") return undefined
    const since = (at: string | null | undefined) => {
        const words = when(at, now)
        return words && ` ${words}`
    }
    if (v.health === "port_closed") return text("people", `portClosed.${portClosedKey(v)}`, { port: String(v.port) })
    if (v.health === "vps_down") return text("people", "vpsDown", { when: since(v.vps?.since) })
    if (v.health !== "address_changed") return undefined
    const moved = { line: named(v.line?.label || t("story.theLine")), when: since(v.address_changed?.at) }
    if (v.own_domain) return text("people", "ownDomain", { ...moved, host: ltr(v.host) })
    const count = needNewCode(v)
    return count ? text("new_codes", "newCode", { ...moved, count, n: String(count) }) : undefined
}

/** What happened, in a title and a sentence. The home comes before people away from it. */
export function routerStory(o: NetworkOverview, now: number, vpnServer?: HomeVPNView): Story {
    const domestic = o.paths.find((p) => p.id === "domestic")
    const foreign = o.paths.find((p) => p.id === "foreign")
    const lineName = (p: OverviewPath | undefined) => named(p?.line || o.lines.find((l) => l.state === "down")?.label || t("story.theLine"))
    const vpn = mainVPN(o)

    if (o.state === "not_set_up") return text("setup", "setup")
    if (broken(domestic) && broken(foreign)) {
        const both = domestic?.state === "down" && foreign?.state === "down"
        return both ? text("line", "nothing") : text("line", "domesticAndVpn", { line: lineName(domestic), vpn: theVPN(vpn) })
    }
    if (domestic?.state === "down") {
        const at = when(domestic.since, now)
        return text("line", foreign?.state === "working" ? "domesticDown" : "domesticDownOnly", { line: lineName(domestic), when: at && ` ${at}` })
    }
    if (foreign?.state === "down") {
        const at = when(foreign.since, now)
        return text("line", domestic?.state === "working" ? "foreignDown" : "foreignDownOnly", { line: lineName(foreign), when: at && ` ${at}` })
    }
    if (foreign?.state === "blocked") {
        const at = when(foreign.since, now)
        const all = o.vpns.filter((v) => v.state !== "off").length > 1
        return text("vpn", all ? "vpnsDown" : "vpnDown", { vpn: startVPN(vpn), when: at && ` ${at}` })
    }
    if (foreign?.state === "not_set" && !o.vpns.some((v) => v.state !== "off")) return text("add_vpn", o.vpns.length ? "vpnOff" : "noVpn")
    if (foreign?.state === "waiting" || domestic?.state === "waiting") {
        if (vpn?.state === "connecting" && domestic?.state !== "waiting") return text("attention", "connecting", { vpn: startVPN(vpn) })
        return text("attention", "checking")
    }
    const spare = o.lines.find((l) => l.state === "down")
    if (spare) return text("attention", "spareDown", { line: named(spare.label || spare.if_name) })
    const { state: wifi, reason } = o.home.wifi_live
    if (wifi === "failed") return { kind: "attention", title: t("story.wifiFailed.title"), lead: t(`story.wifiFailed.${reason === "unplugged" ? reason : "not_started"}`) }
    const people = vpnServer && peopleStory(vpnServer, now)
    if (people) return people
    const checked = Math.max(0, (now - Date.parse(o.checked_at)) / 1000)
    return { kind: "fine", title: t("story.fine.title"), lead: t(o.vpns.length ? "story.fine.lead" : "story.fine.leadLines", { time: duration(checked) }) }
}

/** The words of one row of the list. */
export function pathWords(p: OverviewPath, o: NetworkOverview): { sub: string; end: string; more?: string; tone: "good" | "warn" | "bad" | "quiet"; to: string } {
    const to = p.id === "domestic" || p.state === "down" ? "/wan" : "/wan#vpn"
    const line = named(p.line)
    const vpn = p.vpn ? named(p.vpn) : ""
    const route = p.vpn && p.line ? t("path.vpnOver", { vpn, line }) : p.vpn ? vpn : p.line ? t("path.direct", { line }) : t("path.noLine")
    switch (p.state) {
        case "working":
            return { sub: route, end: t("state.working"), more: p.latency_ms === null ? undefined : t("ms", { n: String(Math.round(p.latency_ms)) }), tone: "good", to }
        case "blocked":
            return { sub: t("path.waitingFor", { vpn: theVPN(mainVPN(o)) }), end: t("state.blocked"), tone: "bad", to }
        case "down":
            return { sub: p.line ? t("path.lineDown", { line }) : t("path.noLine"), end: t("state.down"), tone: "bad", to }
        case "waiting":
            return { sub: route, end: t("state.checking"), tone: "warn", to }
        default:
            return { sub: p.id === "foreign" ? t("path.noVpn") : t("path.noLine"), end: t("state.notSet"), tone: "quiet", to }
    }
}

export const handshake = (v: OverviewVPN, now: number) => (v.last_handshake ? ago((now - Date.parse(v.last_handshake)) / 1000) : t("none"))
