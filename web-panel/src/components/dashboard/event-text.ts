import {
    Archive, CalendarPlus, CalendarX, CircleCheck, Database, Download, Gauge, Shield, ShieldCheck, TriangleAlert, User, UserPlus, type LucideIcon,
} from "lucide-react"
import i18n from "@/i18n"
import type { PanelRole } from "@/lib/types/setup"
import { duration, limit, named, size } from "./format"
import { serverName } from "./names"
import type { FeedEvent } from "./use-events-feed"

export const EVENT_LOOK: Record<string, [LucideIcon, string]> = {
    line_stopped: [TriangleAlert, "text-destructive-text"],
    line_back: [CircleCheck, "text-success-text"],
    vpn_stopped: [TriangleAlert, "text-destructive-text"],
    vpn_back: [ShieldCheck, "text-success-text"],
    vpn_took_over: [Shield, "text-muted-foreground"],
    signed_in: [User, "text-muted-foreground"],
    person_added: [UserPlus, "text-muted-foreground"],
    person_ended: [CalendarX, "text-warning-text"],
    person_used_up: [Gauge, "text-warning-text"],
    renewed: [CalendarPlus, "text-muted-foreground"],
    data_added: [Database, "text-muted-foreground"],
    panel_updated: [Download, "text-muted-foreground"],
    backup_saved: [Archive, "text-muted-foreground"],
    server_stopped: [TriangleAlert, "text-destructive-text"],
    server_back: [CircleCheck, "text-success-text"],
}

/** One event in words, or nothing for a kind this page doesn't know. */
export function eventText(e: FeedEvent, role: PanelRole): string | null {
    if (!EVENT_LOOK[e.kind]) return null
    const p = e.params ?? {}
    const word = (key: string) => named(String(p[key] ?? ""))
    const n = Number(p.days ?? 0)
    return i18n.t(`dashboard:events.${e.kind}`, {
        // what stopped with the VPN is told only when it did
        context: e.kind === "vpn_stopped" && p.blocked ? "blocked" : undefined,
        line: word("line"),
        vpn: word("vpn"),
        by: word("by"),
        name: word("name"),
        version: word("version"),
        server: named(serverName(String(p.server ?? ""), role)),
        count: n,
        n: String(n),
        time: duration(Number(p.seconds ?? 0)),
        size: e.kind === "data_added" ? limit(Number(p.bytes ?? 0)) : size(Number(p.bytes ?? 0)),
    })
}
