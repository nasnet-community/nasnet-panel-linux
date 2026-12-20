import type { MouseEvent } from "react"
import { AlertTriangle, Download, FileDiff, OctagonX, Router, SatelliteDish, Undo2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { shortDuration, type IssueKind, type NodeIssue, type NodeView } from "./facts"

const ISSUE_ICON: Record<IssueKind, typeof AlertTriangle> = {
    xray: OctagonX,
    memory: AlertTriangle,
    disk: AlertTriangle,
    cpu: AlertTriangle,
    drift: FileDiff,
    agent: Download,
}

const ISSUE_TONE: Record<NodeIssue["tone"] | "neutral", string> = {
    crit: "bg-destructive-soft text-destructive-text",
    warn: "bg-warning-soft text-warning-text",
    info: "bg-info-soft text-info-text",
    neutral: "bg-muted text-muted-foreground",
}

export function IssueChip({ issue, iconOnly, className }: { issue: NodeIssue; iconOnly?: boolean; className?: string }) {
    const Icon = ISSUE_ICON[issue.kind]
    return (
        <span
            title={issue.hint ?? issue.text}
            className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium", ISSUE_TONE[issue.tone], iconOnly && "h-5 px-1", className)}
        >
            <Icon className="size-3.5" aria-hidden />
            {iconOnly ? <span className="sr-only">{issue.text}</span> : issue.text}
        </span>
    )
}

export function StatusDot({ view, className }: { view: NodeView; className?: string }) {
    const { t } = useTranslation("nodes")
    const label = view.status === "down" ? t("status.down") : view.status === "maintenance" ? t("status.inMaintenance") : view.status === "pending" ? t("status.neverConnected") : view.stale ? t("status.onlinePaused") : t("status.online")
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            className={cn(
                "size-2.5 shrink-0 rounded-full",
                view.status === "down" && "bg-destructive ring-4 ring-destructive/20",
                view.status === "maintenance" && "bg-info",
                view.status === "pending" && "ring-2 ring-inset ring-warning",
                view.status === "online" && (view.stale ? "bg-muted-foreground" : "bg-success"),
                className,
            )}
        />
    )
}

/** "Up 2d 19h", "Down 12m", "Maintenance", "Never connected". */
export function statusText(view: NodeView, now: number): { text: string; className: string } {
    const n = view.node
    switch (view.status) {
        case "down":
            return { text: n.last_disconnected_at ? i18n.t("nodes:status.downFor", { duration: shortDuration(now - Date.parse(n.last_disconnected_at)) }) : i18n.t("nodes:status.down"), className: "font-semibold text-destructive-text" }
        case "maintenance":
            return { text: i18n.t("nodes:status.maintenance"), className: "font-medium text-info-text" }
        case "pending":
            return { text: i18n.t("nodes:status.neverConnected"), className: "text-muted-foreground" }
        default: {
            const since = n.last_connected_at ?? n.created_at
            return { text: i18n.t("nodes:status.upFor", { duration: shortDuration(now - Date.parse(since)) }), className: "text-muted-foreground" }
        }
    }
}

export function NodeTags({ view, iconsOnly }: { view: NodeView; iconsOnly?: boolean }) {
    const { t } = useTranslation("nodes")
    const n = view.node
    const starlink = !!n.starlink_settings?.enabled && !n.is_stealth
    if (n.connect_mode !== "reverse" && !starlink && !view.local) return null
    const chip = "inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border px-2 text-[12px] text-muted-foreground"
    return (
        <>
            {view.local && (
                <span className={cn(chip, "border-transparent bg-status-info-soft text-status-info", iconsOnly && "px-1.5")} title={t("tags.localHint")}>
                    <Router className="size-3.5" aria-hidden />
                    <span className={cn(iconsOnly ? "sr-only" : "@max-[420px]:sr-only")}>{t("tags.local")}</span>
                </span>
            )}
            {n.connect_mode === "reverse" && (
                <span className={cn(chip, iconsOnly && "px-1.5")} title={t("tags.reverseHint")}>
                    <Undo2 className="size-3.5" aria-hidden />
                    <span className={cn(iconsOnly ? "sr-only" : "@max-[420px]:sr-only")}>{t("tags.reverse")}</span>
                </span>
            )}
            {starlink && (
                <span className={cn(chip, iconsOnly && "px-1.5")} title={t("tags.starlinkHint")}>
                    <SatelliteDish className="size-3.5" aria-hidden />
                    <span className={cn(iconsOnly ? "sr-only" : "@max-[420px]:sr-only")}>Starlink</span>
                </span>
            )}
        </>
    )
}

export function CopyIP({ ip, className }: { ip: string; className?: string }) {
    const { t } = useTranslation("nodes")
    const copy = async (e: MouseEvent) => {
        e.stopPropagation()
        if (await copyToClipboard(ip)) toast.success(t("menu.ipCopied"), { description: ip })
    }
    return (
        <button type="button" onClick={copy} title={t("menu.copyIp")} dir="ltr" className={cn("shrink-0 font-mono text-[12px] text-muted-foreground hover:text-foreground", className)}>
            {ip}
        </button>
    )
}
