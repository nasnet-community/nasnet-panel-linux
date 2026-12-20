import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import type { CertType, DomainSource, NodeCertRow, StrictBlockerReason } from "@/lib/types"
import { formatRelativeTime } from "@/lib/utils"

export type Tone = "ok" | "warn" | "danger" | "muted"

export function expiryTone(days: number | null | undefined): Tone {
    if (days == null) return "muted"
    if (days <= 7) return "danger"
    if (days <= 30) return "warn"
    return "ok"
}

export const toneText: Record<Tone, string> = {
    ok: "text-emerald-500",
    warn: "text-amber-500",
    danger: "text-red-500",
    muted: "text-muted-foreground",
}

export const toneBadge: Record<Tone, string> = {
    ok: "border-emerald-400/30 text-emerald-500",
    warn: "border-amber-400/30 text-amber-500",
    danger: "border-red-400/30 text-red-500",
    muted: "text-muted-foreground",
}

export function daysLabel(days: number | null | undefined): string {
    if (days == null) return "—"
    if (days < 0) return i18n.t("certificates:helpers.expired")
    if (days === 0) return i18n.t("certificates:helpers.today")
    return i18n.t("certificates:helpers.days", { days })
}

export interface PresentedState {
    label: string
    tone: Tone
    hint: string
}

export function presentedState(row: NodeCertRow): PresentedState {
    const p = row.presented
    if (!p && row.is_stealth) {
        return { label: i18n.t("certificates:helpers.renewsOnRestart"), tone: "muted", hint: i18n.t("certificates:helpers.renewsOnRestartHint") }
    }
    if (!p) {
        return {
            label: i18n.t("certificates:helpers.notSeenYet"),
            tone: "muted",
            hint: row.online ? i18n.t("certificates:helpers.notConnectedSinceUpdate") : i18n.t("certificates:helpers.nodeOffline"),
        }
    }
    if (p.match === "current") {
        return { label: i18n.t("certificates:helpers.presentsCurrent"), tone: "ok", hint: i18n.t("certificates:helpers.presentsCurrentHint", { time: formatRelativeTime(p.seen_at), mode: p.mode }) }
    }
    if (p.match === "older") {
        return {
            label: p.revoked ? i18n.t("certificates:helpers.presentsRevoked") : i18n.t("certificates:helpers.presentsOlder"),
            tone: p.revoked ? "danger" : "warn",
            hint: i18n.t("certificates:helpers.presentsOlderHint"),
        }
    }
    return { label: i18n.t("certificates:helpers.unknownCert"), tone: "danger", hint: i18n.t("certificates:helpers.unknownCertHint") }
}

export function blockerLabel(reason: StrictBlockerReason): string {
    switch (reason) {
        case "not_seen": return i18n.t("certificates:helpers.blocker.not_seen")
        case "presents_revoked": return i18n.t("certificates:helpers.blocker.presents_revoked")
        case "presents_unknown": return i18n.t("certificates:helpers.blocker.presents_unknown")
        case "id_mismatch": return i18n.t("certificates:helpers.blocker.id_mismatch")
    }
}

export function sourceLabel(source: DomainSource, nodes: string[]): string {
    switch (source) {
        case "acme-http": return "ACME · HTTP"
        case "acme-dns": return "ACME · DNS"
        case "file": return nodes.length ? i18n.t("certificates:helpers.fileOn", { nodes: nodes.join(i18n.t("certificates:shared.listSeparator")) }) : i18n.t("certificates:helpers.fileOnNode")
        case "uploaded": return i18n.t("certificates:helpers.uploaded")
    }
}

export function certTypeLabel(type: CertType): string {
    switch (type) {
        case "ca": return i18n.t("certificates:helpers.type.ca")
        case "agent": return i18n.t("certificates:helpers.type.agent")
        case "master": return i18n.t("certificates:helpers.type.master")
        case "public": return i18n.t("certificates:helpers.type.public")
    }
}

export function certErrorMessage(err: unknown): string {
    if (err instanceof ApiError) {
        switch (err.code) {
            case "CERT_AGENT_OUTDATED": return i18n.t("certificates:helpers.errors.agentOutdated")
            case "NODE_OFFLINE": return i18n.t("certificates:helpers.errors.nodeNotConnected")
            case "NODE_STEALTH": return i18n.t("certificates:helpers.errors.stealth")
            case "CERT_INSTALL_REJECTED": return err.message
            case "STRICT_MODE_NOT_READY": return i18n.t("certificates:helpers.errors.strictNotReady")
            case "CA_PROTECTED": return i18n.t("certificates:helpers.errors.caProtected")
            case "CERT_CONFIRM_MISMATCH": return i18n.t("certificates:helpers.errors.confirmMismatch")
        }
        return err.message
    }
    return err instanceof Error ? err.message : i18n.t("certificates:helpers.errors.generic")
}

/** True when the server refused because the cert is a live node's current one. */
export function isCurrentCertRefusal(err: unknown): boolean {
    return err instanceof ApiError && err.code === "CERT_CONFIRM_MISMATCH"
}

export function downloadText(content: string, filename: string) {
    const url = URL.createObjectURL(new Blob([content], { type: "application/x-pem-file" }))
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
}
