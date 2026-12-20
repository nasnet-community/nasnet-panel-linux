import { useRef, type MouseEvent, type PointerEvent } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Router, SatelliteDish } from "lucide-react"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { Checkbox } from "@/components/ui/checkbox"
import { CountryFlag } from "@/components/ui/country-flag"
import { Skeleton } from "@/components/ui/skeleton"
import { HOST_COLORS } from "@/components/node/overview/overview-helpers"
import { chart } from "@/lib/design/palette"
import { nodeAddress, outageReasonLabel } from "@/lib/node-kind"
import { useLongPress } from "@/lib/hooks/use-long-press"
import { cn, formatBytes, formatSpeed } from "@/lib/utils"
import {
    agentVersionOf, clockTime, downUp, outagesText, problemsOf, shortDuration, speedOf, uptimeText, usageTone, usersOf, usersOnline,
    type NodeView, type Sort, type SortKey, type Tone,
} from "./facts"
import { CopyIP, IssueChip, NodeTags, StatusDot, statusText } from "./node-status"
import { NodeMenu, type NodeActions } from "./node-menu"
import { UptimeStrip } from "./uptime-strip"

interface Column {
    key: SortKey
    label: string
    className: string
}

// The table drops columns by its own width: Agent first, the strip last.
const COLUMNS: Column[] = [
    { key: "name", label: "table.node", className: "min-w-[200px]" },
    { key: "status", label: "table.status", className: "w-[128px]" },
    { key: "users", label: "table.users", className: "w-[92px]" },
    { key: "today", label: "table.today", className: "w-[132px]" },
    { key: "now", label: "table.now", className: "hidden w-[96px] @min-[1020px]:table-cell" },
    { key: "cpu", label: "table.cpu", className: "hidden w-[60px] @min-[760px]:table-cell" },
    { key: "memory", label: "table.memory", className: "hidden w-[60px] @min-[760px]:table-cell" },
    { key: "disk", label: "table.disk", className: "hidden w-[60px] @min-[760px]:table-cell" },
    { key: "uptime", label: "table.uptime", className: "hidden w-[150px] @min-[900px]:table-cell" },
    { key: "agent", label: "table.agent", className: "hidden w-[96px] @min-[1100px]:table-cell" },
]

const TONE_TEXT: Record<Tone, string> = { "": "", warn: "text-warning-text", crit: "text-destructive-text" }

function Mini({ value, color, tone }: { value?: number; color: string; tone: Tone }) {
    if (value === undefined) return <span className="text-muted-foreground">—</span>
    return (
        <div className="grid gap-1.5 pe-1">
            <span className={cn("text-[13px] font-medium tabular-nums", TONE_TEXT[tone])}>{Math.round(value)}%</span>
            <span className="h-[3px] overflow-hidden rounded-full bg-foreground/8">
                <span className="block h-full" style={{ width: `${Math.min(value, 100)}%`, background: tone === "crit" ? chart.red : tone === "warn" ? chart.amber : color }} />
            </span>
        </div>
    )
}

/** The second line under a row's status: why it's down, or its worst problem. */
function statusNote(v: NodeView, now: number): { text: string; className?: string } | null {
    const n = v.node
    if (v.status === "down") return { text: n.last_offline_reason ? outageReasonLabel(n.last_offline_reason, v.local) : i18n.t("nodes:notice.offline") }
    if (v.status === "maintenance") return n.maintenance_since ? { text: i18n.t("nodes:table.for", { duration: shortDuration(now - Date.parse(n.maintenance_since)) }) } : null
    const worst = problemsOf(v).find((i) => i.tone === "crit") ?? problemsOf(v)[0]
    if (worst) return { text: worst.text, className: worst.tone === "crit" ? "text-destructive-text" : "text-warning-text" }
    if (v.stale && v.stats?.received_at) return { text: i18n.t("nodes:card.lastReading", { time: clockTime(v.stats.received_at) }) }
    return null
}

export interface NodesTableProps {
    views: NodeView[]
    now: number
    loading: boolean
    sort: Sort
    onSort: (key: SortKey) => void
    actions: NodeActions
    selectMode: boolean
    selected: ReadonlySet<number>
    onToggle: (view: NodeView) => void
    onToggleAll: (select: boolean) => void
    onActivate: (view: NodeView, e: MouseEvent) => void
}

export function NodesTable(p: NodesTableProps) {
    const { t } = useTranslation("nodes")
    const allChecked = p.views.length > 0 && p.views.every((v) => p.selected.has(v.node.id))
    const some = p.views.some((v) => p.selected.has(v.node.id))
    const click = (v: NodeView, e: MouseEvent) => {
        // Portaled content (the ⋯ menu) bubbles here through React, not the DOM.
        if (!e.currentTarget.contains(e.target as globalThis.Node)) return
        if ((e.target as HTMLElement).closest("a, button, input, label, [role=checkbox], [role=menuitem]")) return
        p.onActivate(v, e)
    }
    return (
        <div className="@container overflow-x-auto rounded-md border">
            <table className="w-full border-collapse text-start text-sm">
                <thead className="bg-surface-alt">
                    <tr className="h-10 border-b">
                        {p.selectMode && (
                            <th className="w-10 ps-4 pe-1 align-middle">
                                <div className="flex"><Checkbox
                                    aria-label={t("table.selectAll")}
                                    checked={allChecked ? true : some ? "indeterminate" : false}
                                    onCheckedChange={() => p.onToggleAll(!allChecked)}
                                /></div>
                            </th>
                        )}
                        {COLUMNS.map((c, i) => {
                            const active = p.sort.key === c.key
                            return (
                                <th
                                    key={c.key}
                                    className={cn("pe-3 text-start font-medium", i === 0 && !p.selectMode && "ps-4", c.className)}
                                    aria-sort={active ? (p.sort.dir === "asc" ? "ascending" : "descending") : undefined}
                                >
                                    <button
                                        type="button"
                                        onClick={() => p.onSort(c.key)}
                                        title={c.key === "status" ? t("table.problemsFirst") : undefined}
                                        className={cn(
                                            "inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground transition-colors hover:text-foreground",
                                            active && "text-foreground",
                                        )}
                                    >
                                        {t(c.label)}
                                        {active ? (p.sort.dir === "asc" ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />) : <ArrowUpDown className="size-3.5 opacity-30" />}
                                    </button>
                                </th>
                            )
                        })}
                        <th className="w-12"><span className="sr-only">{t("table.actions")}</span></th>
                    </tr>
                </thead>
                <tbody>
                    {p.loading
                        ? Array.from({ length: 3 }, (_, i) => (
                            <tr key={i} className="h-16 border-t border-border first:border-t-0">
                                <td colSpan={COLUMNS.length + 2} className="px-4"><Skeleton className="h-8 w-full" /></td>
                            </tr>
                        ))
                        : p.views.map((v) => {
                            const n = v.node
                            const st = statusText(v, p.now)
                            const note = statusNote(v, p.now)
                            const faded = v.status === "down" || v.status === "maintenance" ? "opacity-45" : ""
                            const speed = v.status === "online" ? speedOf(v) : undefined
                            const live = speed ? speed.up + speed.down : 0
                            const users = usersOnline(v)
                            const usersTotal = usersOf(v)
                            const agent = agentVersionOf(v)
                            const agentDue = v.agentDue
                            const xray = v.stats?.xray_version || n.xray_version
                            const today = v.digest ? v.digest.today.uplink + v.digest.today.downlink : undefined
                            const selected = p.selected.has(n.id)
                            return (
                                <tr
                                    key={n.id}
                                    tabIndex={0}
                                    onClick={(e) => click(v, e)}
                                    onAuxClick={(e) => e.button === 1 && e.currentTarget.contains(e.target as globalThis.Node) && p.onActivate(v, e)}
                                    onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) p.onActivate(v, e as unknown as MouseEvent) }}
                                    className={cn(
                                        "h-16 cursor-pointer border-t border-border first:border-t-0 hover:bg-surface-alt/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                        v.status === "down" && "bg-destructive-soft/60 hover:bg-destructive-soft",
                                        selected && "bg-surface-alt",
                                    )}
                                >
                                    {p.selectMode && (
                                        <td className="ps-4 pe-1 align-middle">
                                            <Checkbox checked={selected} aria-label={t("card.select", { name: n.name })} onCheckedChange={() => p.onToggle(v)} />
                                        </td>
                                    )}
                                    <td className={cn("max-w-0 py-2 pe-3", !p.selectMode && "ps-4")}>
                                        <div className="flex min-w-0 items-center gap-2">
                                            <StatusDot view={v} />
                                            <span className="truncate text-[14.5px] font-semibold">{n.name}</span>
                                            <NodeTags view={v} iconsOnly />
                                            {v.issues.map((i) => <IssueChip key={i.kind} issue={i} iconOnly />)}
                                        </div>
                                        <div className="mt-0.5 flex min-w-0 items-center gap-2 ps-[18px] text-[12.5px] text-muted-foreground">
                                            <CountryFlag code={n.country_code} className="h-3 w-[18px]" />
                                            {nodeAddress(n) === n.ip && <CopyIP ip={n.ip} />}
                                            <span className="truncate" title={n.datacenter}>{n.datacenter || (v.local ? t("tags.local") : "")}</span>
                                        </div>
                                    </td>
                                    <td className="py-2 pe-3">
                                        <div className={cn("whitespace-nowrap text-sm tabular-nums", st.className, v.status === "online" && "font-medium text-foreground")}>{st.text}</div>
                                        {note && <div className={cn("truncate text-[12px] text-muted-foreground", note.className)}>{note.text}</div>}
                                    </td>
                                    <td className={cn("py-2 pe-3", faded)}>
                                        <div className="text-sm font-semibold tabular-nums">{users ?? "—"}</div>
                                        {usersTotal !== undefined && <div className="whitespace-nowrap text-[12px] text-muted-foreground">{t("table.ofActive", { total: usersTotal })}</div>}
                                    </td>
                                    <td className={cn("py-2 pe-3", faded)}>
                                        {today === undefined ? <Skeleton className="h-4 w-16" /> : (
                                            <>
                                                <div className="whitespace-nowrap text-sm font-semibold tabular-nums">{today ? formatBytes(today, 1) : "—"}</div>
                                                {today > 0 && <div className="whitespace-nowrap text-[12px] tabular-nums text-muted-foreground">{downUp(v.digest!.today.downlink, v.digest!.today.uplink)}</div>}
                                            </>
                                        )}
                                    </td>
                                    <td className={cn("hidden py-2 pe-3 @min-[1020px]:table-cell", faded)}>
                                        <span className="whitespace-nowrap text-sm font-semibold tabular-nums">{live ? formatSpeed(live) : "—"}</span>
                                    </td>
                                    <td className={cn("hidden py-2 pe-3 @min-[760px]:table-cell", faded)}><Mini value={v.stats?.cpu_percent} color={HOST_COLORS.cpu} tone={usageTone("cpu", v.stats?.cpu_percent)} /></td>
                                    <td className={cn("hidden py-2 pe-3 @min-[760px]:table-cell", faded)}><Mini value={v.stats?.memory_percent} color={HOST_COLORS.memory} tone={usageTone("memory", v.stats?.memory_percent)} /></td>
                                    <td className={cn("hidden py-2 pe-3 @min-[760px]:table-cell", faded)}><Mini value={v.stats?.disk_percent} color={HOST_COLORS.disk} tone={usageTone("disk", v.stats?.disk_percent)} /></td>
                                    <td className="hidden py-2 pe-3 @min-[900px]:table-cell">
                                        {v.digest ? (
                                            <div className="grid gap-1">
                                                <UptimeStrip days={v.digest.uptime.days} compact />
                                                <span className="whitespace-nowrap text-[12px] tabular-nums text-muted-foreground">
                                                    {v.digest.uptime.days.length ? t("table.uptimeLine", { pct: uptimeText(v.digest.uptime.pct), outages: outagesText(v.digest.uptime.outages) }) : t("table.noRecord")}
                                                </span>
                                            </div>
                                        ) : <Skeleton className="h-6 w-28" />}
                                    </td>
                                    <td className="hidden py-2 pe-3 @min-[1100px]:table-cell">
                                        <div className="font-mono text-[12.5px]">{v.local ? t("table.builtIn") : agent || "—"}</div>
                                        <div className={cn("whitespace-nowrap text-[12px] text-muted-foreground", agentDue && "text-info-text")}>
                                            {agentDue ? t("table.updateReady") : xray ? `Xray ${xray}` : ""}
                                        </div>
                                    </td>
                                    <td className="py-2 pe-2 text-end"><NodeMenu view={v} actions={p.actions} /></td>
                                </tr>
                            )
                        })}
                </tbody>
            </table>
        </div>
    )
}

// ─── Phone ──────────────────────────────────────────────────────────

export interface NodeRowsPhoneProps {
    views: NodeView[]
    now: number
    selectMode: boolean
    selected: ReadonlySet<number>
    onActivate: (view: NodeView, e: MouseEvent) => void
    onToggle: (view: NodeView) => void
    onLongPress: (view: NodeView) => void
}

function PhoneRow({ view: v, now, selectMode, selected, onActivate, onToggle, onLongPress }: Omit<NodeRowsPhoneProps, "views" | "selected"> & { view: NodeView; selected: boolean }) {
    const n = v.node
    const pressed = useRef(false)
    const longPress = useLongPress({ onLongPress: () => { pressed.current = true; onLongPress(v) } })
    const pressHandlers = { ...longPress, onPointerDown: (e: PointerEvent) => { pressed.current = false; longPress.onPointerDown(e) } }
    const problems = problemsOf(v)
    const worst = problems.find((i) => i.tone === "crit") ?? problems[0] ?? v.issues[0]
    const today = v.digest ? v.digest.today.uplink + v.digest.today.downlink : undefined
    const users = usersOnline(v)
    const st = statusText(v, now)
    const { t } = useTranslation("nodes")
    return (
        <div
            role="link"
            tabIndex={0}
            {...pressHandlers}
            onClick={(e) => {
                if (pressed.current) { pressed.current = false; return }
                if ((e.target as HTMLElement).closest("button, [role=checkbox]")) return
                onActivate(v, e)
            }}
            className={cn(
                "grid min-h-16 cursor-pointer select-none grid-cols-[auto_minmax(0,1fr)_auto_16px] items-center gap-2.5 border-t border-border/40 px-3.5 py-3 first:border-t-0",
                v.status === "down" && "bg-destructive-soft/60",
                selected && "bg-muted/60",
            )}
        >
            {selectMode ? <Checkbox checked={selected} aria-label={t("card.select", { name: n.name })} onCheckedChange={() => onToggle(v)} /> : <StatusDot view={v} />}
            <div className="grid min-w-0 gap-0.5">
                <div className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold">
                    <span className="truncate">{n.name}</span>
                    {v.local && <Router className="size-3.5 shrink-0 text-status-info" aria-label={t("tags.local")} />}
                    {n.starlink_settings?.enabled && !n.is_stealth && <SatelliteDish className="size-3.5 shrink-0 text-muted-foreground" aria-label={t("tags.starlinkHint")} />}
                    {worst && <IssueChip issue={worst} iconOnly />}
                </div>
                <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground">
                    <CountryFlag code={n.country_code} className="h-3 w-[18px]" />
                    <span className="truncate">{n.datacenter || (v.local ? t("tags.local") : "")}</span>
                </div>
            </div>
            <div className="grid justify-items-end gap-0.5 whitespace-nowrap">
                {v.status === "online" ? (
                    <>
                        <span className="text-sm font-semibold tabular-nums">{users !== undefined ? t("table.online", { count: users }) : "—"}</span>
                        <span className="text-[12px] tabular-nums text-muted-foreground">{today ? t("table.bytesToday", { value: formatBytes(today, 1) }) : " "}</span>
                    </>
                ) : (
                    <>
                        <span className={cn("text-sm tabular-nums", st.className)}>{st.text}</span>
                        <span className="text-[12px] text-muted-foreground">{statusNote(v, now)?.text ?? " "}</span>
                    </>
                )}
            </div>
            <ChevronRight className="size-4 text-muted-foreground/60 rtl:rotate-180" aria-hidden />
        </div>
    )
}

export function NodeRowsPhone({ views, selected, ...rest }: NodeRowsPhoneProps) {
    return (
        <div className="overflow-hidden rounded-[14px] border bg-card">
            {views.map((v) => (
                <PhoneRow key={v.node.id} {...rest} view={v} selected={selected.has(v.node.id)} />
            ))}
        </div>
    )
}
