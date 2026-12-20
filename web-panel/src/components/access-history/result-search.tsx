import { useState } from "react"
import { Link } from "react-router"
import { ChevronDown, ChevronRight, ExternalLink, Search } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type {
    AccessHistoryGlobalHit,
    AccessHistoryGlobalSubscription,
    AccessHistoryGlobalValueAggregate,
    AccessHistorySearchKind,
} from "@/lib/types"
import { fmtAgo, fmtDayTime, fmtInt, fmtShortTime, fmtUTC } from "./format"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"

const KIND_TAG: Partial<Record<AccessHistorySearchKind, { label: string; className: string }>> = {
    rejected_domain: { label: "accessHistory.results.tagRejected", className: "text-destructive-text bg-destructive-soft border-destructive/30" },
    source_ip: { label: "accessHistory.results.tagSourceIp", className: "text-info-text bg-info-soft border-info/30" },
}

/** Accepted values stay untagged; only the unusual kinds get a tag. */
function KindTag({ kind }: { kind: AccessHistorySearchKind }) {
    const { t } = useTranslation("logs")
    const tag = KIND_TAG[kind]
    if (!tag) return null
    return <span className={cn("ms-2 inline-flex shrink-0 items-center rounded border px-1.5 py-px align-middle text-[11px] font-medium", tag.className)}>{t(tag.label)}</span>
}

function subName(row: { subscription_id: number; subscription_label?: string }): string {
    if (row.subscription_id === 0) return i18n.t("logs:accessHistory.results.unattached")
    return row.subscription_label || i18n.t("logs:accessHistory.results.subId", { id: row.subscription_id })
}

function ShareBar({ pct }: { pct: number }) {
    return (
        <span className="flex h-[3px] w-full justify-end rounded-full bg-muted">
            <span className="h-[3px] rounded-full bg-muted-foreground/55" style={{ width: `${Math.max(1.5, pct)}%` }} />
        </span>
    )
}

function EmptyCard({ title, hint }: { title: string; hint: string }) {
    return (
        <Card className="items-center gap-1.5 p-10 text-center">
            <p className="text-sm font-medium">{title}</p>
            <p className="text-[13px] text-muted-foreground">{hint}</p>
        </Card>
    )
}

// ─── Subscriptions ──────────────────────────────────────────────────

interface SubscriptionActions {
    onOpenProfile: (id: number, label: string) => void
    onSearchWithin: (id: number, label: string) => void
    onOpenSubscription: (id: number) => void
}

export function SubscriptionsTable({
    rows,
    windowHours,
    nodeNames,
    ...actions
}: { rows: AccessHistoryGlobalSubscription[]; windowHours: number; nodeNames: Map<number, string> } & SubscriptionActions) {
    const { t } = useTranslation("logs")
    const [open, setOpen] = useState<number | null>(null)
    if (rows.length === 0) return <EmptyCard title={t("accessHistory.results.noSubscription")} hint={t("accessHistory.results.noSubscriptionHint")} />
    const top = rows[0].hits || 1
    const cols = "grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)_120px_64px_92px_32px]"
    return (
        <Card className="gap-0 overflow-hidden py-0">
            <div className={cn("hidden h-[38px] items-center gap-x-3 border-b border-border px-3.5 text-[13px] font-medium text-muted-foreground md:grid", cols)}>
                <span>{t("accessHistory.results.subscription")}</span>
                <span>{t("accessHistory.results.matchedValues")}</span>
                <span className="text-end">{t("accessHistory.results.hits")}</span>
                <span className="text-end">{t("accessHistory.results.active")}</span>
                <span className="text-end">{t("accessHistory.results.lastSeen")}</span>
                <span />
            </div>
            {rows.map(r => {
                const isOpen = open === r.subscription_id
                const name = subName(r)
                const vals = r.top_values ?? []
                const more = r.values - Math.min(1, vals.length)
                const toggle = () => setOpen(isOpen ? null : r.subscription_id)
                return (
                    <div key={r.subscription_id} className="border-b border-border/50 last:border-b-0">
                        <div
                            role="button"
                            tabIndex={0}
                            aria-expanded={isOpen}
                            onClick={toggle}
                            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle() } }}
                            className={cn("cursor-pointer px-3.5 transition-colors hover:bg-muted/30 focus-visible:bg-muted/30 focus-visible:outline-none", isOpen && "bg-muted/30")}
                        >
                            {/* Desktop row */}
                            <div className={cn("hidden min-h-[46px] items-center gap-x-3 md:grid", cols)}>
                                <span className="flex min-w-0 items-baseline gap-1.5">
                                    {r.subscription_id > 0 && <span className="font-mono text-[13px] text-muted-foreground">#{r.subscription_id}</span>}
                                    <span className={cn("truncate text-sm font-medium", r.subscription_id === 0 && "italic text-muted-foreground")}>{name}</span>
                                </span>
                                <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                                    {vals[0] && <span className="min-w-0 shrink truncate rounded-[5px] bg-muted px-1.5 py-0.5 font-mono text-[13px]">{vals[0].value}</span>}
                                    {more > 0 && <span className="shrink-0 whitespace-nowrap text-[13px] text-muted-foreground">{t("accessHistory.results.more", { n: fmtInt(more) })}</span>}
                                </span>
                                <span className="flex flex-col items-end gap-[5px]">
                                    <span className="font-mono text-sm font-semibold tabular-nums">{fmtInt(r.hits)}</span>
                                    <ShareBar pct={(r.hits / top) * 100} />
                                </span>
                                <span className="text-end font-mono text-[13px] text-muted-foreground tabular-nums">{t("accessHistory.results.hoursShort", { n: fmtInt(r.hours) })}</span>
                                <span className="text-end text-[13px] text-muted-foreground" title={fmtDayTime(r.last_seen)}>{fmtAgo(r.last_seen)}</span>
                                <span className="flex justify-end text-muted-foreground">
                                    {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4 rtl:rotate-180" />}
                                </span>
                            </div>
                            {/* Phone row */}
                            <div className="flex flex-col gap-1.5 py-3 md:hidden">
                                <span className="flex items-baseline justify-between gap-3">
                                    <span className="flex min-w-0 items-baseline gap-1.5">
                                        {r.subscription_id > 0 && <span className="font-mono text-[13px] text-muted-foreground">#{r.subscription_id}</span>}
                                        <span className="truncate text-[15px] font-medium">{name}</span>
                                    </span>
                                    <span className="font-mono text-sm font-semibold tabular-nums">{fmtInt(r.hits)}</span>
                                </span>
                                <span className="flex min-w-0 items-center gap-1.5">
                                    {vals[0] && <span className="min-w-0 shrink truncate rounded-[5px] bg-muted px-1.5 py-0.5 font-mono text-[13px]">{vals[0].value}</span>}
                                    {more > 0 && <span className="shrink-0 text-[13px] text-muted-foreground">{t("accessHistory.results.more", { n: fmtInt(more) })}</span>}
                                </span>
                                <span className="text-[13px] text-muted-foreground">{t("accessHistory.results.phoneActive", { n: fmtInt(r.hours), ago: fmtAgo(r.last_seen) })}</span>
                            </div>
                        </div>
                        {isOpen && (
                            <SubscriptionDetail row={r} name={name} windowHours={windowHours} nodeNames={nodeNames} {...actions} />
                        )}
                    </div>
                )
            })}
        </Card>
    )
}

function SubscriptionDetail({
    row,
    name,
    windowHours,
    nodeNames,
    onOpenProfile,
    onSearchWithin,
    onOpenSubscription,
}: { row: AccessHistoryGlobalSubscription; name: string; windowHours: number; nodeNames: Map<number, string> } & SubscriptionActions) {
    const { t } = useTranslation("logs")
    const vals = row.top_values ?? []
    const nodes = (row.node_ids ?? []).map(id => nodeNames.get(id) ?? t("accessHistory.results.nodeId", { id })).join(t("accessHistory.results.listSep"))
    const attached = row.subscription_id > 0
    return (
        <div className="grid gap-7 border-t border-border/50 bg-muted/30 px-3.5 pb-[18px] pt-4 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <div>
                <div className="grid grid-cols-[minmax(0,1fr)_84px_56px] pb-1.5 text-[13px] text-muted-foreground">
                    <span>{t("accessHistory.results.topValues")}</span><span className="text-end">{t("accessHistory.results.hits")}</span><span className="text-end">{t("accessHistory.results.active")}</span>
                </div>
                {vals.map(v => (
                    <div key={`${v.kind}-${v.value}`} className="grid h-[30px] grid-cols-[minmax(0,1fr)_84px_56px] items-center border-t border-border/50">
                        <span className="flex min-w-0 items-center"><span className="truncate font-mono text-[13px]">{v.value}</span><KindTag kind={v.kind} /></span>
                        <span className="text-end font-mono text-[13px] font-semibold tabular-nums">{fmtInt(v.count)}</span>
                        <span className="text-end font-mono text-[13px] text-muted-foreground tabular-nums">{t("accessHistory.results.hoursShort", { n: fmtInt(v.hours) })}</span>
                    </div>
                ))}
                {attached && row.values > vals.length && (
                    <button
                        type="button"
                        onClick={() => onSearchWithin(row.subscription_id, name)}
                        className="mt-2.5 text-[13px] text-foreground/80 underline underline-offset-[3px] hover:text-foreground"
                    >
                        {t("accessHistory.results.showAllValues", { count: row.values, n: fmtInt(row.values) })}
                    </button>
                )}
            </div>
            <div className="flex flex-col gap-4">
                <dl className="m-0 grid grid-cols-[100px_minmax(0,1fr)] gap-y-[7px] text-sm">
                    <dt className="text-muted-foreground">{t("accessHistory.results.firstSeen")}</dt><dd className="m-0">{fmtDayTime(row.first_seen)}</dd>
                    <dt className="text-muted-foreground">{t("accessHistory.results.lastSeen")}</dt><dd className="m-0">{fmtDayTime(row.last_seen)}</dd>
                    <dt className="text-muted-foreground">{t("accessHistory.results.active")}</dt><dd className="m-0">{t("accessHistory.results.activeOf", { n: fmtInt(row.hours), total: fmtInt(windowHours) })}</dd>
                    <dt className="text-muted-foreground">{t("accessHistory.results.clientEmails")}</dt><dd className="m-0">{fmtInt(row.emails)}</dd>
                    <dt className="text-muted-foreground">{t("accessHistory.results.nodes")}</dt><dd className="m-0 truncate">{nodes || "—"}</dd>
                </dl>
                {attached && (
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" onClick={() => onOpenProfile(row.subscription_id, name)}>{t("accessHistory.results.openProfile")}</Button>
                        <Button size="sm" variant="outline" onClick={() => onSearchWithin(row.subscription_id, name)}>
                            <Search className="size-3.5" />{t("accessHistory.results.searchWithin")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => onOpenSubscription(row.subscription_id)}>
                            {t("accessHistory.results.subscription")}<ExternalLink className="size-3.5" />
                        </Button>
                        {row.user_id > 0 && (
                            <Button size="sm" variant="ghost" asChild>
                                <Link to={`/users/${row.user_id}`}>{t("accessHistory.results.user")}<ExternalLink className="size-3.5" /></Link>
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </div>
    )
}

// ─── Values ─────────────────────────────────────────────────────────

const VALUES_PAGE = 20

export function ValuesTable({
    rows,
    total,
    onSearchValue,
}: { rows: AccessHistoryGlobalValueAggregate[]; total: number; onSearchValue: (value: string) => void }) {
    const { t } = useTranslation("logs")
    const [shown, setShown] = useState(VALUES_PAGE)
    if (rows.length === 0) return <EmptyCard title={t("accessHistory.results.noValue")} hint={t("accessHistory.results.noValueHint")} />
    const top = rows[0].count || 1
    const visible = rows.slice(0, shown)
    const cols = "md:grid-cols-[minmax(0,1fr)_150px_104px_64px_36px]"
    const phoneCols = "grid-cols-[minmax(0,1fr)_88px]"
    return (
        <Card className="gap-0 overflow-hidden py-0">
            <div className={cn("hidden h-[38px] items-center gap-x-3.5 border-b border-border px-3.5 text-[13px] font-medium text-muted-foreground md:grid", cols)}>
                <span>{t("accessHistory.results.value")}</span><span className="text-end">{t("accessHistory.results.hits")}</span><span className="text-end">{t("accessHistory.results.subscriptions")}</span><span className="text-end">{t("accessHistory.results.active")}</span><span />
            </div>
            {visible.map(r => (
                <button
                    key={`${r.kind}-${r.value}`}
                    type="button"
                    title={t("accessHistory.results.searchFor", { value: r.value })}
                    onClick={() => onSearchValue(r.value)}
                    className={cn("group grid w-full items-center gap-x-3.5 border-b border-border/50 px-3.5 py-2.5 text-start transition-colors hover:bg-muted/30 md:h-[43px] md:py-0", phoneCols, cols)}
                >
                    <span className="flex min-w-0 items-center"><span className="truncate font-mono text-sm">{r.value}</span><KindTag kind={r.kind} /></span>
                    <span className="flex flex-col items-end gap-[5px]">
                        <span className="font-mono text-sm font-semibold tabular-nums">{fmtInt(r.count)}</span>
                        <ShareBar pct={(r.count / top) * 100} />
                    </span>
                    <span className="hidden text-end font-mono text-[13px] text-muted-foreground tabular-nums md:block">{fmtInt(r.subscriptions)}</span>
                    <span className="hidden text-end font-mono text-[13px] text-muted-foreground tabular-nums md:block">{t("accessHistory.results.hoursShort", { n: fmtInt(r.hours) })}</span>
                    <span className="hidden justify-end text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 md:flex"><Search className="size-4" /></span>
                </button>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-sm text-muted-foreground">
                <span>{t("accessHistory.results.showingTop", { n: fmtInt(visible.length), total: fmtInt(total) })}</span>
                {shown < rows.length && (
                    <Button size="sm" variant="outline" onClick={() => setShown(s => s + 50)}>{t("accessHistory.results.show50More")}</Button>
                )}
            </div>
        </Card>
    )
}

// ─── Records ────────────────────────────────────────────────────────

export function RecordsTable({
    rows,
    total,
    truncated,
    limit,
    nodeNames,
    onRaiseLimit,
}: {
    rows: AccessHistoryGlobalHit[]
    total: number
    truncated: boolean
    limit: number
    nodeNames: Map<number, string>
    onRaiseLimit: () => void
}) {
    const { t } = useTranslation("logs")
    if (rows.length === 0) return <EmptyCard title={t("accessHistory.results.noRecords")} hint={t("accessHistory.results.noRecordsHint")} />
    const cols = "md:grid-cols-[118px_minmax(0,1fr)_80px_minmax(0,1.4fr)_80px]"
    return (
        <Card className="gap-0 overflow-hidden py-0">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-3 pt-3.5 text-sm text-muted-foreground">
                <span>{t("accessHistory.results.recordExplain")}</span>
                <span>{t("accessHistory.results.newestFirst")}</span>
            </div>
            <div className={cn("hidden h-9 items-center gap-x-3.5 border-y border-border px-3.5 text-[13px] font-medium text-muted-foreground md:grid", cols)}>
                <span>{t("accessHistory.results.hour")}</span><span>{t("accessHistory.results.subscription")}</span><span>{t("accessHistory.results.node")}</span><span>{t("accessHistory.results.value")}</span><span className="text-end">{t("accessHistory.results.count")}</span>
            </div>
            {rows.map((h, i) => (
                <div
                    key={`${h.bucket}-${h.node_id}-${h.email}-${h.kind}-${h.value}-${i}`}
                    className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-0.5 border-b border-border/50 px-3.5 py-2 transition-colors hover:bg-muted/30 md:h-[41px] md:py-0", cols)}
                >
                    <span className="font-mono text-[13px] text-foreground/80" title={fmtUTC(h.bucket)}>{fmtShortTime(h.bucket)}</span>
                    <span className="flex min-w-0 items-baseline gap-1.5 max-md:order-last max-md:col-span-2">
                        {h.subscription_id > 0
                            ? <><span className="font-mono text-[13px] text-muted-foreground">#{h.subscription_id}</span><span className="truncate text-sm">{h.subscription_label || t("accessHistory.results.subId", { id: h.subscription_id })}</span></>
                            : <span className="text-sm italic text-muted-foreground">{t("accessHistory.results.unattached")}</span>}
                    </span>
                    <span className="hidden text-[13px] text-muted-foreground md:block">{nodeNames.get(h.node_id) ?? t("accessHistory.results.nodeId", { id: h.node_id })}</span>
                    <span className="flex min-w-0 items-center max-md:col-span-2"><span className="truncate font-mono text-[13px]">{h.value}</span><KindTag kind={h.kind} /></span>
                    <span className="text-end font-mono text-sm font-semibold tabular-nums max-md:row-start-1 max-md:col-start-2">{fmtInt(h.count)}</span>
                </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-sm text-muted-foreground">
                <span>
                    {truncated
                        ? t("accessHistory.results.showingNewest", { n: fmtInt(rows.length), total: fmtInt(total) })
                        : t("accessHistory.results.recordsCount", { count: rows.length, n: fmtInt(rows.length) })}
                </span>
                {truncated && limit < 2000 && (
                    <Button size="sm" variant="outline" onClick={onRaiseLimit}>{t("accessHistory.results.showUpTo", { n: fmtInt(2000) })}</Button>
                )}
            </div>
        </Card>
    )
}
