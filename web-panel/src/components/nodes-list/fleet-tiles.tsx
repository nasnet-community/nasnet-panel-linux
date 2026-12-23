import type { ReactNode } from "react"
import { Activity, Globe, Server, Users } from "lucide-react"
import { StatCard } from "@nasnet-community/ui"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { Sparkline } from "@/components/ui/sparkline"
import { chart } from "@/lib/design/palette"
import type { NodeStatsHistoryBulkMap } from "@/lib/api/nodes"
import { cn, formatBytes } from "@/lib/utils"
import { clockTime, downUp, problemsOf, shortDuration, speedOf, splitBytes, usersOnline, worstTone, type NodeView } from "./facts"

interface FleetFigures {
    online: number
    total: number
    anyDown: boolean
    line: { text: string; className: string }
    extra: string[]
    users: number
    usersSeries: number[]
    peak?: { users: number; at: number }
    today?: { down: number; up: number }
    yesterday: number
    live: { down: number; up: number }
    liveSeries: number[]
}

function figures(views: NodeView[], history: NodeStatsHistoryBulkMap | undefined, now: number): FleetFigures {
    const down = views.filter((v) => v.status === "down")
    const looks = views.filter((v) => v.group === 2)
    const crit = looks.filter((v) => worstTone(v) === "crit")
    const maint = views.filter((v) => v.status === "maintenance")
    const plural = (n: number) => i18n.t("nodes:fleet.needsLook", { count: n })

    let line: FleetFigures["line"]
    if (down.length === 1) line = { text: down[0].node.last_disconnected_at ? i18n.t("nodes:fleet.oneDownFor", { name: down[0].node.name, duration: shortDuration(now - Date.parse(down[0].node.last_disconnected_at)) }) : i18n.t("nodes:fleet.oneDown", { name: down[0].node.name }), className: "text-destructive-text" }
    else if (down.length > 1) line = { text: i18n.t("nodes:fleet.manyDown", { count: down.length }), className: "text-destructive-text" }
    else if (looks.length === 1 && crit.length === 1) line = { text: `${crit[0].node.name}: ${problemsOf(crit[0])[0].text}`, className: "text-destructive-text" }
    else if (looks.length) line = { text: plural(looks.length), className: crit.length ? "text-destructive-text" : "text-warning-text" }
    else line = { text: views.length ? i18n.t("nodes:fleet.allHealthy") : i18n.t("nodes:fleet.noNodes"), className: "" }
    const extra = [down.length && looks.length ? plural(looks.length) : "", maint.length ? i18n.t("nodes:fleet.inMaintenance", { count: maint.length }) : ""].filter(Boolean)

    // Maintenance pauses sales, not traffic: those users still count.
    const online = views.filter((v) => v.node.is_online)
    const serving = online
    const users = serving.reduce((s, v) => s + (usersOnline(v) ?? 0), 0)

    // Peak users per 15-minute bucket, summed across nodes.
    const byT = new Map<number, number>()
    for (const v of views) for (const p of v.digest?.series ?? []) byT.set(p.t, (byT.get(p.t) ?? 0) + p.users)
    const buckets = [...byT.entries()].sort((a, b) => a[0] - b[0])
    const best = buckets.reduce<[number, number] | undefined>((m, b) => (!m || b[1] > m[1] ? b : m), undefined)

    const withDigest = views.filter((v) => v.digest)
    const today = withDigest.length
        ? withDigest.reduce((s, v) => ({ down: s.down + v.digest!.today.downlink, up: s.up + v.digest!.today.uplink }), { down: 0, up: 0 })
        : undefined
    const yesterday = withDigest.reduce((s, v) => s + v.digest!.yesterday, 0)

    const live = serving.reduce((s, v) => {
        const sp = speedOf(v)
        return { down: s.down + (sp?.down ?? 0), up: s.up + (sp?.up ?? 0) }
    }, { down: 0, up: 0 })
    const rows = serving.map((v) => history?.[String(v.node.id)] ?? []).filter((r) => r.length)
    const len = Math.min(...rows.map((r) => r.length))
    const liveSeries = rows.length ? Array.from({ length: len }, (_, i) => rows.reduce((s, r) => s + r[r.length - len + i].up_speed + r[r.length - len + i].down_speed, 0)) : []

    return {
        online: online.length,
        total: views.length,
        anyDown: down.length > 0,
        line,
        extra,
        users,
        usersSeries: buckets.map((b) => b[1]),
        peak: best && best[1] > 0 ? { users: best[1], at: best[0] * 1000 } : undefined,
        today,
        yesterday,
        live,
        liveSeries,
    }
}

export function FleetTiles({ views, history, now, compact, loading }: { views: NodeView[]; history?: NodeStatsHistoryBulkMap; now: number; compact?: boolean; loading?: boolean }) {
    const { t } = useTranslation("nodes")
    const f = figures(views, history, now)
    const today = f.today ? f.today.down + f.today.up : undefined
    const live = f.live.down + f.live.up
    const pip = (v: NodeView) => {
        const tone = worstTone(v)
        return cn(
            "size-2 rounded-full",
            v.status === "down" || tone === "crit" ? "bg-destructive"
                : v.status === "maintenance" ? "bg-info"
                : v.status === "pending" ? "ring-[1.5px] ring-inset ring-warning"
                : tone === "warn" ? "bg-warning"
                : v.stale ? "bg-muted-foreground" : "bg-success",
        )
    }
    const variant = compact ? "tile" : "card"
    const dash = (v: ReactNode, show: boolean) => (show ? v : "—")
    return (
        <div className={cn("grid grid-cols-2 gap-3 md:gap-4", !compact && "lg:grid-cols-4")}>
            <StatCard
                variant={variant}
                icon={Server}
                label={t("fleet.nodesOnline")}
                value={<span className={cn(f.anyDown && "text-destructive-text")}>{loading ? "—" : f.online}</span>}
                unit={t("fleet.of", { total: f.total })}
                hint={loading ? undefined : <span className={f.line.className}>{f.line.text}{!compact && f.extra.map((e) => <span key={e} className="text-muted-foreground">{t("fleet.separator")}{e}</span>)}</span>}
            >
                {!compact && views.length > 0 && (
                    <div className="flex flex-wrap gap-1">{views.map((v) => <span key={v.node.id} className={pip(v)} title={v.node.name} />)}</div>
                )}
            </StatCard>
            <StatCard
                variant={variant}
                icon={Users}
                label={t("fleet.usersOnline")}
                value={loading ? "—" : f.users}
                hint={f.peak ? t("fleet.peak", { users: f.peak.users, time: clockTime(f.peak.at) }) : undefined}
            >
                {!compact && f.usersSeries.length > 2 && <Sparkline data={f.usersSeries} color={chart.blue} height={34} />}
            </StatCard>
            <StatCard
                variant={variant}
                icon={Globe}
                label={t("fleet.trafficToday")}
                value={dash(today !== undefined && splitBytes(today)[0], today !== undefined)}
                unit={today ? splitBytes(today)[1] : undefined}
                hint={f.today && today ? downUp(f.today.down, f.today.up) : undefined}
            >
                {!compact && f.yesterday > 0 && <p className="text-xs text-muted-foreground">{t("fleet.yesterday", { value: formatBytes(f.yesterday, 1) })}</p>}
            </StatCard>
            <StatCard
                variant={variant}
                icon={Activity}
                label={t("fleet.throughputNow")}
                value={live ? splitBytes(live, true)[0] : "—"}
                unit={live ? splitBytes(live, true)[1] : undefined}
                hint={live ? downUp(f.live.down, f.live.up, true) : undefined}
            >
                {!compact && f.liveSeries.length > 2 && <Sparkline data={f.liveSeries} color={chart.emerald} height={34} />}
            </StatCard>
        </div>
    )
}
