import { AlertTriangle, RefreshCw } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import type { Node } from "@/lib/types"
import { fmtAgo, fmtDayTime, dateLoc } from "./format"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"

/** A node counts as behind once its last hourly summary is this old. */
const STALE_MS = 2 * 60 * 60 * 1000

export type SyncState = "ok" | "behind" | "never"

export interface NodeSync {
    node: Node
    state: SyncState
    last?: string
}

/** Access-log freshness for the nodes that collect access logs. */
export function nodeSyncs(nodes: Node[], now: number = Date.now()): NodeSync[] {
    return nodes
        .filter(n => n.enable_access_log)
        .map(n => {
            const last = n.last_access_log_synced_at
            if (!last) return { node: n, state: "never" as const }
            return { node: n, last, state: now - new Date(last).getTime() > STALE_MS ? "behind" as const : "ok" as const }
        })
}

/** Short note for a node whose data stops early, e.g. "no data since Sep 9". */
export function staleNotes(syncs: NodeSync[]): Map<number, string> {
    const out = new Map<number, string>()
    for (const s of syncs) {
        if (s.state === "never") out.set(s.node.id, i18n.t("logs:accessHistory.sync.neverSyncedNote"))
        if (s.state === "behind" && s.last) {
            out.set(s.node.id, i18n.t("logs:accessHistory.sync.noDataSince", { date: new Date(s.last).toLocaleDateString(dateLoc(), { month: "short", day: "numeric" }) }))
        }
    }
    return out
}

export function syncDotClass(state: SyncState | undefined, online: boolean): string {
    if (!online) return "bg-destructive"
    if (state === "behind" || state === "never") return "bg-warning"
    return "bg-success"
}

export function syncTitle(s: NodeSync | undefined, online: boolean): string {
    const base = online ? i18n.t("logs:accessHistory.sync.online") : i18n.t("logs:accessHistory.sync.offline")
    if (!s) return i18n.t("logs:accessHistory.sync.titleOff", { base })
    if (s.state === "never") return i18n.t("logs:accessHistory.sync.titleNever", { base })
    return i18n.t("logs:accessHistory.sync.titleLast", { base, time: fmtDayTime(s.last!) })
}

export function SyncBadge({ syncs }: { syncs: NodeSync[] }) {
    const { t } = useTranslation("logs")
    if (syncs.length === 0) return null
    const behind = syncs.filter(s => s.state !== "ok")
    const newestOk = syncs.filter(s => s.state === "ok").map(s => s.last!).sort().pop()
    const label = behind.length === 0
        ? <>{t("accessHistory.sync.synced")} <span className="font-mono">{newestOk ? fmtAgo(newestOk) : ""}</span></>
        : behind.length === 1 ? t("accessHistory.sync.oneBehind", { name: behind[0].node.name }) : t("accessHistory.sync.nodesBehind", { count: behind.length })
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs transition-colors",
                        behind.length > 0
                            ? "border border-warning/30 bg-warning-soft text-warning-text hover:bg-warning-soft"
                            : "bg-secondary text-secondary-foreground hover:bg-secondary/80",
                    )}
                >
                    {behind.length > 0 ? <AlertTriangle className="size-3.5" /> : <RefreshCw className="size-3 text-muted-foreground" />}
                    {label}
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[300px] space-y-2.5 p-4">
                <p className="text-sm font-semibold">{t("accessHistory.sync.howFresh")}</p>
                <div className="grid grid-cols-[10px_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2 text-sm">
                    {syncs.map(s => (
                        <span key={s.node.id} className="contents">
                            <span className={cn("size-[7px] rounded-full", syncDotClass(s.state, s.node.is_online))} />
                            <span>{s.node.name}</span>
                            <span className="truncate text-muted-foreground">
                                {s.state === "never" ? t("accessHistory.sync.neverSynced") : s.state === "ok" ? t("accessHistory.sync.syncedAgo", { ago: fmtAgo(s.last!) }) : t("accessHistory.sync.lastSynced", { time: fmtDayTime(s.last!) })}
                            </span>
                        </span>
                    ))}
                </div>
                {behind.length > 0 && (
                    <p className="border-t border-border pt-2 text-[13px] text-muted-foreground">
                        {behind.length === 1
                            ? t("accessHistory.sync.missingOne", { name: behind[0].node.name })
                            : t("accessHistory.sync.missingMany")}
                    </p>
                )}
            </PopoverContent>
        </Popover>
    )
}
