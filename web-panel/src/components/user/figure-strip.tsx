import { useTranslation } from "react-i18next"
import { ArrowRight, ChevronDown } from "lucide-react"
import i18n from "@/i18n"
import type { Subscription, UserDetails, UserOverview } from "@/lib/types"
import { deriveSubscription } from "@/lib/subscription-derived"
import { cn } from "@/lib/utils"
import { fmtAgo } from "@/components/access-history/format"
import { daysUntil, fmtSize, fmtUTCDay, isEnded, panelState } from "./format"

export type UserTab = "subscriptions" | "activity" | "profile"

type ToneKey = "muted" | "warn" | "bad"
const toneClass: Record<ToneKey, string> = {
    muted: "text-muted-foreground",
    warn: "text-amber-600 dark:text-amber-400",
    bad: "text-red-600 dark:text-red-400",
}

interface Tile {
    id: string
    label: string
    value: string
    unit?: string
    valueMuted?: boolean
    sub: string
    tone: ToneKey
    edge: string
    tab: UserTab
}

function serviceTile(user: UserDetails, subs: Subscription[], overview?: UserOverview): Tile {
    const t = i18n.t.bind(i18n)
    const base = { id: "service", label: t("users:figures.service"), edge: "border-s-zinc-300 dark:border-s-zinc-200", tab: "subscriptions" as const }
    if (subs.length === 0) {
        return { ...base, value: t("users:figures.none"), valueMuted: true, sub: t("users:noSubscription.title"), tone: "muted" }
    }
    const live = subs.filter(s => !isEnded(s))
    const active = subs.filter(s => s.status === "active").length
    const value = { value: String(active), unit: t("users:figures.activeUnit") }
    const exhausted = live.filter(s => s.status === "traffic_exhausted")
    if (exhausted.length) return { ...base, ...value, sub: exhausted.length === 1 ? t("users:figures.oneOutOfData", { id: String(exhausted[0].id) }) : t("users:figures.manyOutOfData", { n: exhausted.length }), tone: "bad" }
    const banPaused = live.filter(s => panelState(s, user.is_banned) === "banPaused")
    if (banPaused.length) return { ...base, ...value, sub: t("users:figures.pausedByBan", { n: banPaused.length }), tone: "warn" }
    const expiring = live.filter(s => panelState(s, user.is_banned) === "expiring")
    if (expiring.length) {
        const soonest = Math.min(...expiring.map(s => Math.max(0, daysUntil(deriveSubscription(s)!.effectiveEndDate!))))
        return { ...base, ...value, sub: t("users:figures.expiresIn", { count: soonest }), tone: "warn" }
    }
    const runsOut = (overview?.subscriptions ?? [])
        .map(o => o.forecast)
        .filter((f): f is NonNullable<typeof f> => !!f?.will_exhaust_first && !!f.exhaustion_date)
        .map(f => f.exhaustion_date!)
        .sort()[0]
    if (runsOut) return { ...base, ...value, sub: t("users:figures.runsOut", { date: fmtUTCDay(runsOut) }), tone: "warn" }
    const paused = live.filter(s => s.status === "paused").length
    if (paused) return { ...base, ...value, sub: t("users:figures.paused", { n: paused }), tone: "muted" }
    const ends = live.map(s => deriveSubscription(s)!.effectiveEndDate).filter((e): e is string => !!e).map(daysUntil).filter(n => n >= 0)
    if (ends.length) return { ...base, ...value, sub: t("users:figures.expiresIn", { count: Math.min(...ends) }), tone: "muted" }
    const ended = subs.length - live.length
    return { ...base, ...value, sub: ended ? t("users:figures.ended", { n: ended }) : t("users:figures.noExpiry"), tone: "muted" }
}

export function buildTiles(user: UserDetails, subs: Subscription[], overview?: UserOverview): Tile[] {
    const online = overview?.online_ips ?? 0
    const lastSeen = user.last_active_at || overview?.last_seen_at
    const lifetime = user.total_data_upload + user.total_data_download
    const traffic = overview?.traffic_30d ?? 0
    const t = i18n.t.bind(i18n)
    return [
        serviceTile(user, subs, overview),
        {
            id: "online", label: t("users:figures.onlineNow"), edge: "border-s-amber-500", tab: "subscriptions",
            value: subs.length || online ? String(online) : "—", unit: subs.length || online ? t("users:figures.ips") : undefined, valueMuted: !subs.length && !online,
            sub: online > 0 ? t("users:figures.ips30d", { n: overview?.ips_30d ?? 0 }) : lastSeen ? t("users:figures.lastSeen", { ago: fmtAgo(lastSeen) }) : t("users:format.neverConnected"),
            tone: "muted",
        },
        {
            id: "traffic", label: t("users:figures.traffic"), edge: "border-s-blue-500", tab: "subscriptions",
            value: traffic > 0 ? fmtSize(traffic) : "—", valueMuted: traffic <= 0,
            sub: traffic > 0 ? t("users:figures.last30d") : lifetime > 0 ? t("users:figures.nothing30d") : t("users:figures.noUsage"),
            tone: "muted",
        },
        {
            id: "data", label: t("users:figures.dataUsed"), edge: "border-s-emerald-500", tab: "subscriptions",
            value: lifetime > 0 ? fmtSize(lifetime) : "—", valueMuted: lifetime <= 0,
            sub: lifetime > 0 ? t("users:figures.across", { count: subs.length }) : t("users:figures.noUsage"),
            tone: "muted",
        },
    ]
}

export function FigureStrip({ tiles, onNavigate }: { tiles: Tile[]; onNavigate: (tab: UserTab) => void }) {
    return (
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3">
            {tiles.map(t => (
                <button
                    key={t.id}
                    type="button"
                    onClick={() => onNavigate(t.tab)}
                    className={cn(
                        "group flex min-w-0 flex-col gap-1 rounded-xl border-s-[3px] bg-card px-3.5 pb-3.5 pt-3 text-start transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-[18px] sm:pb-4 sm:pt-[15px]",
                        t.edge,
                    )}
                >
                    <span className="flex items-center justify-between">
                        <span className="text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">{t.label}</span>
                        <ArrowRight className="hidden size-3.5 rtl:rotate-180 text-muted-foreground/40 transition-colors group-hover:text-muted-foreground/70 sm:block" />
                    </span>
                    <span className="mt-0.5 flex items-baseline gap-1.5">
                        <span className={cn("text-[19px] font-extrabold leading-snug tracking-tight sm:text-xl", t.valueMuted && "text-muted-foreground")}>{t.value}</span>
                        {t.unit && <span className="text-[13px] text-foreground/80 sm:text-sm">{t.unit}</span>}
                    </span>
                    <span className={cn("text-[12px] leading-snug", toneClass[t.tone])}>{t.sub}</span>
                </button>
            ))}
        </div>
    )
}

/** Phone: the strip folded into one sticky line once it scrolls away. */
export function FigureTicker({ tiles, onExpand }: { tiles: Tile[]; onExpand: () => void }) {
    const { t } = useTranslation("users")
    const [service, online, traffic, used] = tiles
    return (
        <button type="button" onClick={onExpand} aria-label={t("figures.showSummary")} className="flex h-10 w-full items-center justify-between gap-2.5 border-b border-border bg-background/95 px-4 text-[12px] text-muted-foreground backdrop-blur">
            <span className="flex min-w-0 items-center gap-3.5 overflow-hidden whitespace-nowrap">
                <span><b className="font-mono font-semibold text-foreground">{service.value}</b> {service.unit ?? ""}</span>
                <span className="inline-flex items-center gap-1.5"><span className={cn("size-1.5 rounded-full", online.value !== "0" && online.value !== "—" ? "bg-emerald-500" : "bg-zinc-500")} /><b className="font-mono font-semibold text-foreground">{online.value}</b> {t("figures.tickerOnline")}</span>
                <span><b className="font-mono font-semibold text-foreground">{traffic.value}</b> {t("figures.ticker30d")}</span>
                <span><b className="font-mono font-semibold text-foreground">{used.value}</b> {t("figures.tickerUsed")}</span>
            </span>
            <ChevronDown className="size-3.5 shrink-0" />
        </button>
    )
}
