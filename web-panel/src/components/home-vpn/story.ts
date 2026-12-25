import i18n from "@/i18n"
import { isFarsi } from "@/i18n/format"
import { mainVPN } from "@/components/dashboard/drawing"
import { when } from "@/components/dashboard/router-story"
import { limit, ltr, named } from "@/components/dashboard/format"
import { dayText } from "@/lib/calendar"
import { dayAtTime, howLong } from "@/lib/when"
import type { HomeVPNHealth, HomeVPNPerson, HomeVPNRun, HomeVPNView, HomeVPNWay } from "@/lib/types/home-vpn"
import type { NetworkOverview } from "@/lib/types/setup"
import { problemWords } from "./say"
import type { TabData } from "./types"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`homeVpn:${key}`, values)

export type Kind = "held" | "setting_up" | "failed" | "needs_login" | "switched_off" | "new_codes" | HomeVPNHealth

export const inSetup = (view: HomeVPNView | undefined) => !!view && ["setting_up", "failed", "needs_login"].includes(view.state)
export const atWork = (run: HomeVPNRun | undefined) => run?.phase === "held" || run?.phase === "working"

/** Which page this is. The job is asked more often than the view, so it knows first. */
export function kindOf(view: HomeVPNView, run: HomeVPNRun | undefined): Kind {
    if (inSetup(view)) {
        const phase = run?.phase
        if (phase === "held" || phase === "failed" || phase === "needs_login") return phase
        return phase === "working" || view.state === "setting_up" ? "setting_up" : (view.state as Kind)
    }
    if (view.state === "switched_off") return "switched_off"
    const health = view.health || "starting"
    return health === "working" && needNewCode(view) ? "new_codes" : health
}

const PLAIN: Kind[] = ["working", "starting", "vpn_down", "line_down", "port_closed", "switched_off", "new_codes"]
/** The others need the room for what has to be done. */
export const showsWay = (kind: Kind) => PLAIN.includes(kind)

export const needNewCode = (view: HomeVPNView) => view.people.filter((p) => p.needs_new_code).length

/** "Sara, Reza and Mina", and the rest as a number. */
export function peopleNames(view: HomeVPNView): string {
    const names = view.people.map((p) => named(p.name))
    const said = names.length > 4 ? [...names.slice(0, 3), t("people.more", { count: names.length - 3 })] : names
    return new Intl.ListFormat(isFarsi() ? "fa" : "en-GB").format(said)
}

export const lineName = (view: HomeVPNView) => (view.line ? named(view.line.label || view.line.if_name) : t("homeInternet"))
/** While the way changes, the job has the new one and the view still the old one. */
export const wayOf = (view: HomeVPNView, run: HomeVPNRun | undefined): HomeVPNWay => (inSetup(view) && run?.way) || view.way || "public_ip"
/** While a setup is at work, the port is the one it sets up: the view still has the old one. */
export const portOf = (view: HomeVPNView, run?: HomeVPNRun) => (inSetup(view) && run?.port) || view.vps?.port || view.port || 443

/** What foreign sites go through. */
export function vpnName(overview: NetworkOverview | undefined): string {
    const vpn = overview && mainVPN(overview)
    return vpn ? named(vpn.name) : t("yourVpn")
}

/** Somebody or something came in from outside, so people can. */
export const provenOpen = (view: HomeVPNView) => view.way === "vps" || view.modem?.outside === "reached" || view.connected > 0

type Told = Pick<TabData, "kind" | "view" | "run" | "overview" | "now" | "readAt">

/** Why somebody can't connect although their switch is on. */
export const stoppedWords = (p: HomeVPNPerson) =>
    p.stopped === "limit" ? t("edit.stoppedLimit", { limit: limit(p.limit_bytes) }) : t("edit.stoppedEnd", { date: p.ends_at ? dayText(p.ends_at) : "" })

/** The title and the sentence at the top. */
export function headline({ kind, view, run, overview, now, readAt }: Told): { title: string; lead: string } {
    const line = lineName(view)
    const port = portOf(view)
    const both = (key: string, values: Record<string, unknown> = {}) => ({ title: t(`${key}.title`, values), lead: t(`${key}.lead`, values) })
    const newCodes = (lead: string) => {
        const count = needNewCode(view)
        return { title: count ? t("newCodes.title", { count }) : t("addressChanged.all"), lead }
    }
    switch (kind) {
        case "working": {
            const at = view.way === "vps" ? readAt : view.modem?.outside === "reached" && view.modem.checked_at ? Date.parse(view.modem.checked_at) : 0
            const lead = !provenOpen(view) ? t("working.untested") : at ? t("working.lead", { time: howLong((now - at) / 1000) }) : t("working.open")
            return { title: t("working.title"), lead }
        }
        case "vpn_down": return both("vpnDown", { vpn: vpnName(overview) })
        case "line_down": return both("lineDown", { line })
        case "vps_down": {
            const at = when(view.vps?.since, now)
            return { title: t("vpsDown.title"), lead: at ? t("vpsDown.lead", { when: at }) : t("vpsDown.leadNoTime") }
        }
        case "port_closed": return { title: t("portClosed.title"), lead: t(`portClosed.${view.modem?.opened_by ?? "none"}`, { port }) }
        case "address_changed": {
            const at = view.address_changed ? dayAtTime(view.address_changed.at, now) : ""
            if (view.own_domain) return { title: t("addressChanged.title"), lead: t("addressChanged.domain", { line, when: at, host: ltr(view.host) }) }
            return newCodes(t("addressChanged.lead", { line, when: at }))
        }
        case "new_codes": return newCodes(t("newCodes.lead"))
        case "starting": return both("starting")
        case "switched_off": return both("off")
        case "held": return both("held")
        case "setting_up": return both("settingUp")
        case "needs_login": return run?.error?.code === "vps_login"
            ? { title: problemWords(run.error).title, lead: t("signIn.refused") }
            : { title: t("signIn.title"), lead: t("signIn.lead") }
        case "failed": return { title: run?.error ? problemWords(run.error).title : t("problem.unknown"), lead: t("failed.lead") }
    }
}

/** What needs help beside the people. Most of the time nothing does. */
export function helpFor({ kind, view }: TabData): "wait" | "handOut" | "check" | null {
    if (kind === "held" || kind === "setting_up") return "wait"
    if (kind === "new_codes" || (kind === "address_changed" && !view.own_domain)) return "handOut"
    return kind === "vps_down" ? "check" : null
}
