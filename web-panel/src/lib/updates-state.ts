import type { PanelUpdate, UpdateStatus } from "@/lib/api/updates"
import type { TOptions } from "i18next"
import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"

export type UpdateTone = "ok" | "warn" | "danger" | "off"

export type UpdateState =
    | "running" | "scheduled" | "failed" | "available" | "blocked"
    | "updated" | "check_failed" | "beta_waiting" | "off" | "unchecked" | "up_to_date"

export interface PanelLine {
    state: UpdateState
    tone: UpdateTone
    text: string
    hint?: string
}

const DAY = 24 * 60 * 60 * 1000

export const isPrerelease = (v: string) => /^v?\d+\.\d+\.\d+-/.test(v)

/** "12 Oct, 04:00" in the browser's time. */
export function dateTime(iso: string) {
    return new Date(iso).toLocaleString(isFarsi() ? intlLocale() : undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
}

/** "Tue 4 Nov, 04:00": a scheduled time, where the weekday matters. */
export function weekdayTime(iso: string) {
    return new Date(iso).toLocaleString(isFarsi() ? intlLocale() : undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
}

export function took(row: Pick<PanelUpdate, "started_at" | "finished_at">) {
    const s = Math.max(0, Math.round((Date.parse(row.finished_at) - Date.parse(row.started_at)) / 1000))
    return s < 90 ? i18n.t("lib:updates.seconds", { n: s }) : i18n.t("lib:updates.minutes", { n: Math.round(s / 60) })
}

export const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / (1 << 20)))} MB`

/** How a check or download got through. */
export function routeLabel(route: string | undefined, mirror: string) {
    if (route === "proxy") return i18n.t("lib:updates.route.proxy")
    if (route === "mirror") {
        try { return new URL(mirror).host } catch { return i18n.t("lib:updates.route.mirror") }
    }
    return "github.com"
}

/** What the Panel version card leads with: the one thing that matters now. */
export function panelLine(st: UpdateStatus, now = Date.now()): PanelLine {
    const t = (key: string, vars?: TOptions) => i18n.t(`lib:updates.line.${key}`, vars ?? {}) as string
    const job = st.job && st.job.phase !== "done" ? st.job : undefined
    const last = st.history[0]
    const offer = st.available
    const check = st.check

    if (job) {
        return job.kind === "rollback"
            ? { state: "running", tone: "warn", text: t("rollingBack", { version: job.to }), hint: t("started", { at: dateTime(job.started_at) }) }
            : { state: "running", tone: "warn", text: t("updating", { version: job.to }), hint: t("started", { at: dateTime(job.started_at) }) }
    }
    if (st.schedule) {
        return { state: "scheduled", tone: "warn", text: t("scheduled", { version: st.schedule.version, at: weekdayTime(st.schedule.at) }), hint: t("scheduledHint") }
    }
    if (last && last.kind === "update" && last.result !== "ok" && offer?.version === last.to) {
        return {
            state: "failed", tone: "danger",
            text: last.result === "rolled_back" ? t("rolledBackFailed", { version: last.to }) : t("failed", { version: last.to }),
            hint: last.reason,
        }
    }
    if (offer) {
        return {
            state: "available", tone: "warn", text: t("available", { version: offer.version }),
            // not-root installs say why in the card's notice
            hint: st.kind.name === "docker" || st.kind.name === "source" ? st.kind.why : t("youRun", { version: st.current, channel: st.channel }),
        }
    }
    if (check?.blocked && check.latest) {
        return { state: "blocked", tone: "warn", text: t("available", { version: check.latest.version }), hint: check.blocked }
    }
    if (last && last.result === "ok" && last.to === st.current && now - Date.parse(last.finished_at) < 7 * DAY) {
        return last.kind === "rollback"
            ? { state: "updated", tone: "ok", text: t("rolledBack", { version: last.to }), hint: t("rolledBackHint", { at: dateTime(last.finished_at) }) }
            : { state: "updated", tone: "ok", text: t("updated", { version: last.to }), hint: t("updatedHint", { at: dateTime(last.finished_at), took: took(last) }) }
    }
    if (check?.error) {
        return { state: "check_failed", tone: "off", text: t("checkFailed"), hint: check.error }
    }
    if (isPrerelease(st.current) && st.channel === "stable") {
        return { state: "beta_waiting", tone: "off", text: t("betaWaiting"), hint: t("betaWaitingHint") }
    }
    if (!st.check_enabled) {
        return { state: "off", tone: "off", text: t("checksOff"), hint: check ? t("checksOffLast") : t("checksOffNow") }
    }
    if (!check) {
        return { state: "unchecked", tone: "off", text: t("unchecked"), hint: t("uncheckedHint") }
    }
    return {
        state: "up_to_date", tone: "ok", text: t("upToDate"),
        hint: check.latest ? t("newest", { version: check.latest.version, channel: check.channel }) : undefined,
    }
}

/** Release notes as plain lines: headings, bullets and the min_from comment dropped. */
export function plainNotes(md: string): string[] {
    return md.split("\n")
        .map(l => l.trim())
        .filter(l => l && !l.startsWith("<!--") && !l.startsWith("#"))
        .map(l => l.replace(/^[-*]\s+/, "").replace(/\*\*|`/g, ""))
}
