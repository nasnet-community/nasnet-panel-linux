import i18n from "@/i18n"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { ltr, named, rate } from "./format"
import type { Tone } from "./tone"

const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`dashboard:${key}`, options)
const say = (key: string, options?: Record<string, unknown>) => t(`vpnServer.${key}`, options)

export interface VPNServerWords {
    sub: string
    end: string
    more?: string
    tone: Tone
}

/** "2 of 3 people connected" */
export function peopleWords(v: HomeVPNView): string {
    const count = v.people.length
    if (!count) return say("people.none")
    return say(v.connected ? "people.some" : "people.idle", { count, n: String(count), on: String(v.connected) })
}

export const needNewCode = (v: HomeVPNView) => v.people.filter((p) => p.needs_new_code).length

/** With nothing in front of the router it isn't the modem's port. */
export const portClosedKey = (v: HomeVPNView) => (v.modem?.opened_by === "none" ? "noModem" : "modem")

function newCodeWords(v: HomeVPNView, count: number): VPNServerWords {
    const sub = say("why.newCode", { count, n: String(count) })
    return count < v.people.length ? { sub, end: say("state.partly"), tone: "warn" } : { sub, end: say("state.cantConnect"), tone: "bad" }
}

function healthWords(v: HomeVPNView): VPNServerWords {
    const cantConnect = { end: say("state.cantConnect"), tone: "bad" as const }
    const old = needNewCode(v)
    if (old && (v.health === "working" || v.health === "address_changed")) return newCodeWords(v, old)
    switch (v.health) {
        case "working": {
            const bps = v.people.reduce((sum, p) => sum + p.bits_per_second, 0)
            return { sub: peopleWords(v), end: t("state.working"), more: bps ? rate(bps) : undefined, tone: "good" }
        }
        case "starting":
            return { sub: say("why.starting"), end: say("state.starting"), tone: "warn" }
        case "vpn_down":
            return { sub: say("why.vpnDown"), end: say("state.partly"), tone: "warn" }
        case "line_down":
            return { sub: v.line?.label ? t("path.lineDown", { line: named(v.line.label) }) : say("why.lineDown"), ...cantConnect }
        case "vps_down":
            return { sub: say("why.vpsDown"), ...cantConnect }
        case "port_closed":
            return { sub: say(`why.portClosed.${portClosedKey(v)}`, { port: String(v.port) }), ...cantConnect }
        case "address_changed":
            if (v.own_domain) return { sub: say("why.ownDomain", { host: ltr(v.host) }), ...cantConnect }
    }
    // Never green for something this page doesn't know.
    return { sub: peopleWords(v), end: t("state.checking"), tone: "warn" }
}

/** How the VPN server is, in the words of a row. */
export function vpnServerWords(v: HomeVPNView): VPNServerWords {
    switch (v.state) {
        case "on":
            return healthWords(v)
        case "switched_off":
            return { sub: say("why.off"), end: say("state.off"), tone: "quiet" }
        case "setting_up":
            return { sub: say("why.settingUp"), end: say("state.settingUp"), tone: "warn" }
        case "failed":
            return { sub: say("why.failed"), end: say("state.failed"), tone: "bad" }
        case "needs_login":
            return { sub: say("why.needsLogin"), end: say("state.needsLogin"), tone: "warn" }
        default:
            return { sub: peopleWords(v), end: t("state.checking"), tone: "warn" }
    }
}
