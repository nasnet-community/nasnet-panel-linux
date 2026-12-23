import type { UplinkHealth } from "@/lib/types/health"
import type { UplinkSlot } from "@/lib/types/network"
import { ltr } from "@/lib/net-format"
import { isDomesticSlot } from "@/lib/network-labels"
import i18n from "@/i18n"

const say = (key: string, values: Record<string, unknown> = {}) => i18n.t(`lib:uplink.${key}`, values)

/** What one step of the check means. "up" or "down" alone don't say it. */
export function rungMeaning(
    rung: "carrier" | "gateway" | "internet",
    status: string,
    ctx: { gatewayIP?: string; okTargets: number; totalTargets: number; speedMbit?: number },
): string {
    if (rung === "carrier") {
        if (status === "up") return hasSpeed(ctx.speedMbit) ? say("rung.cableSpeed", { speed: speedLabel(ctx.speedMbit!) }) : say("rung.cable")
        return say(status === "down" ? "rung.noCable" : "rung.notChecked")
    }
    if (rung === "gateway") {
        const ip = ctx.gatewayIP
        if (status === "up") return ip ? say("rung.ipAnswers", { ip }) : say("rung.upstreamAnswers")
        if (status === "down") return ip ? say("rung.ipNotAnswering", { ip }) : say("rung.upstreamNotAnswering")
        return say("rung.lookingForUpstream")
    }
    const count = { ok: ctx.okTargets, total: ctx.totalTargets }
    if (status === "up") return say("rung.reachable", count)
    if (status === "down") return ctx.okTargets === 0 ? say("rung.nothingAnswered") : say("rung.partlyAnswered", count)
    return say("rung.notChecked")
}

/** A link that cannot report its speed says -1, not 0. */
export function hasSpeed(mbit: number | undefined): boolean {
    return typeof mbit === "number" && mbit > 0
}

export function speedLabel(mbit: number): string {
    return ltr(mbit >= 1000 ? `${mbit / 1000} Gbit/s` : `${mbit} Mbit/s`)
}

/** "For 3 days", from the last time the line changed. */
export function sinceLabel(up: UplinkHealth, now = Date.now()): string | null {
    if (!up.since_unix) return null
    return say("since", { duration: duration(Math.max(0, Math.round(now / 1000 - up.since_unix))) })
}

export function duration(secs: number): string {
    if (secs < 60) return say("duration.seconds", { count: secs })
    const mins = Math.round(secs / 60)
    if (mins < 60) return say("duration.minutes", { count: mins })
    const hours = Math.round(mins / 60)
    if (hours < 48) return say("duration.hours", { count: hours })
    return say("duration.days", { count: Math.round(hours / 24) })
}

/** What a line of the same kind does, one sentence per row. */
export function memberRole(self: UplinkHealth, member: UplinkHealth, nameOf: (ifName: string) => string): string {
    if (member.if_name === self.if_name) {
        if (member.via === "pool") return say("member.selfViaVpn")
        if (member.via) return say("member.selfVia", { carrier: nameOf(member.via) })
        return say(works(member) ? "member.carrying" : "member.notUsable")
    }
    if (member.verdict === "no-carrier") return say("member.noCarrier")
    if (member.verdict === "forced-down") return say("member.forcedDown")
    if (member.via === "pool") return say("member.usingVpn")
    if (member.via) return say("member.usingOther")
    if (!works(member)) return say("member.notUsable")
    return self.via && self.via === member.if_name ? say("member.carryingIncluding", { name: nameOf(self.if_name) }) : say("member.ready")
}

const works = (up: UplinkHealth) => ["up", "degraded", "forced-up", ""].includes(up.verdict)

/** What a line is for, and its place when there are others of its kind. */
export function lineSubtitle(slot: UplinkSlot, place: number, siblings: number): string {
    const kind = isDomesticSlot(slot) ? "domestic" : "foreign"
    return siblings === 0 ? say(`subtitle.${kind}`) : say(`subtitle.${kind}Nth`, { n: place })
}
