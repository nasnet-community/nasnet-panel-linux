import type { UplinkHealth } from "@/lib/types/health"
import type { UplinkSlot } from "@/lib/types/network"
import { isDomesticSlot } from "@/lib/network-labels"
import i18n from "@/i18n"

/** Plain words for one rung, given what the rung says and what it dials.
 *  The ladder's own strings are "up" / "down" / "unknown", which say which
 *  layer broke but not what that means to an operator. */
export function rungMeaning(
    rung: "carrier" | "gateway" | "internet",
    status: string,
    ctx: { gatewayIP?: string; okTargets: number; totalTargets: number; speedMbit?: number },
): string {
    if (rung === "carrier") {
        if (status === "up") {
            return hasSpeed(ctx.speedMbit)
                ? i18n.t("lib:uplink.rung.cableSpeed", { speed: speedLabel(ctx.speedMbit!) })
                : i18n.t("lib:uplink.rung.cable")
        }
        if (status === "down") return i18n.t("lib:uplink.rung.noCable")
        return i18n.t("lib:uplink.rung.notChecked")
    }
    if (rung === "gateway") {
        if (status === "up") {
            return ctx.gatewayIP
                ? i18n.t("lib:uplink.rung.ipAnswers", { ip: ctx.gatewayIP })
                : i18n.t("lib:uplink.rung.upstreamAnswers")
        }
        if (status === "down") {
            return ctx.gatewayIP
                ? i18n.t("lib:uplink.rung.ipNotAnswering", { ip: ctx.gatewayIP })
                : i18n.t("lib:uplink.rung.upstreamNotAnswering")
        }
        return i18n.t("lib:uplink.rung.lookingForUpstream")
    }
    if (status === "up") return i18n.t("lib:uplink.rung.reachable", { ok: ctx.okTargets, total: ctx.totalTargets })
    if (status === "down") {
        return ctx.okTargets === 0
            ? i18n.t("lib:uplink.rung.nothingAnswered")
            : i18n.t("lib:uplink.rung.partlyAnswered", { ok: ctx.okTargets, total: ctx.totalTargets })
    }
    return i18n.t("lib:uplink.rung.notChecked")
}

/** A link that cannot report its speed says -1, not 0. */
export function hasSpeed(mbit: number | undefined): boolean {
    return typeof mbit === "number" && mbit > 0
}

export function speedLabel(mbit: number): string {
    return mbit >= 1000 ? `${mbit / 1000} Gbit/s` : `${mbit} Mbit/s`
}

/** "up for 3 days" / "down for 4 minutes", from the last transition. Sits
 *  beside the line's name, so it reads as part of the title. */
export function sinceLabel(up: UplinkHealth, now = Date.now()): string | null {
    if (!up.since_unix) return null
    const working = up.verdict === "up" || up.verdict === "degraded"
    const secs = Math.max(0, Math.round(now / 1000 - up.since_unix))
    return i18n.t(working ? "lib:uplink.upFor" : "lib:uplink.downFor", { duration: duration(secs) })
}

export function duration(secs: number): string {
    if (secs < 60) return i18n.t("lib:uplink.duration.seconds", { n: secs })
    const mins = Math.round(secs / 60)
    if (mins < 60) return i18n.t("lib:uplink.duration.minutes", { count: mins })
    const hours = Math.round(mins / 60)
    if (hours < 48) return i18n.t("lib:uplink.duration.hours", { count: hours })
    return i18n.t("lib:uplink.duration.days", { count: Math.round(hours / 24) })
}

/** Cumulative counters, so the unit has to stretch a long way. */
export function bytesLabel(n: number): string {
    if (!n) return "0 B"
    const units = ["B", "KB", "MB", "GB", "TB"]
    let v = n
    let i = 0
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024
        i++
    }
    return `${trim(v, i)} ${units[i]}`
}

// 61.0 MB reads like a measurement nobody took; 1.21 GB is worth the decimals.
function trim(v: number, unitIndex: number): string {
    if (unitIndex === 0 || v >= 100) return String(Math.round(v))
    const fixed = v.toFixed(v >= 10 ? 1 : 2)
    return fixed.replace(/\.?0+$/, "")
}

/** How the group carries this line, in one sentence per member row. */
export function memberRole(self: UplinkHealth, member: UplinkHealth, carrierLabel: string | null): string {
    if (member.if_name === self.if_name) {
        if (member.via === "pool") return i18n.t("lib:uplink.member.selfViaVpn")
        if (member.via) return i18n.t("lib:uplink.member.selfVia", { carrier: carrierLabel ?? member.via })
        return i18n.t("lib:uplink.member.carrying")
    }
    if (member.verdict === "no-carrier") return i18n.t("lib:uplink.member.noCarrier")
    if (member.verdict === "forced-down") return i18n.t("lib:uplink.member.forcedDown")
    if (member.via === "pool") return i18n.t("lib:uplink.member.usingVpn")
    if (member.via) return i18n.t("lib:uplink.member.usingOther")
    if (member.verdict === "up" || member.verdict === "degraded") {
        return self.via && self.via === member.if_name
            ? i18n.t("lib:uplink.member.carryingIncluding", { name: labelOr(self) })
            : i18n.t("lib:uplink.member.ready")
    }
    return i18n.t("lib:uplink.member.notUsable")
}

function labelOr(up: UplinkHealth): string {
    return up.if_name
}

/** Priority reads off the slot number: domestic is 1, domestic2 is 2. */
export function slotPosition(slot: UplinkSlot): number {
    const n = /(\d)$/.exec(slot)
    return n ? Number(n[1]) : 1
}

export function lineKind(slot: UplinkSlot): string {
    return isDomesticSlot(slot) ? i18n.t("lib:uplink.domestic") : i18n.t("lib:uplink.foreign")
}

/** The header subtitle: what this line is for and where it sits in the order. */
export function lineSubtitle(slot: UplinkSlot, siblingCount: number): string {
    if (!isDomesticSlot(slot)) return i18n.t("lib:uplink.subtitle.foreign")
    const pos = slotPosition(slot)
    if (siblingCount === 0) return i18n.t("lib:uplink.subtitle.single")
    const ordinal =
        pos === 1
            ? i18n.t("lib:uplink.subtitle.usedFirst")
            : pos === 2
              ? i18n.t("lib:uplink.subtitle.usedSecond")
              : i18n.t("lib:uplink.subtitle.usedNth", { n: pos })
    return i18n.t(pos === 1 ? "lib:uplink.subtitle.main" : "lib:uplink.subtitle.backup", { ordinal })
}
