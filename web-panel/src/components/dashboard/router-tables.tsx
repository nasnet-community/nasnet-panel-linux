import { useTranslation } from "react-i18next"
import { Check, CircleDashed, Clock, LoaderCircle, TriangleAlert, X, type LucideIcon } from "lucide-react"
import { useNodes, useNodesStatsBulk, useServerOverview } from "@/lib/queries"
import { useRouterHealth } from "@/lib/queries/use-router-health"
import { isLocalNode } from "@/lib/node-kind"
import type { NetworkOverview, OverviewLine, OverviewVPN } from "@/lib/types/setup"
import { duration, loss, ltr, named, pct, rate, rateParts, size, sizeParts } from "./format"
import { condition, isRunning, serverName } from "./names"
import { Bar, Card, Mono, PathRow } from "./parts"
import { DataTable, NameCell, TwoLines } from "./data-table"
import { BlockedRow } from "./blocked-sites"
import { RecentEvents } from "./recent-events"
import { handshake } from "./router-story"
import { nearLimit } from "./server-facts"
import { Spark } from "./spark"
import { StateWord } from "./state-word"
import type { Tone } from "./tone"
import { useNow } from "./use-clock"

const TRACKS = "minmax(0,1.5fr) 128px 84px 64px 52px 180px 132px 148px"

const LINE: Record<OverviewLine["state"], [Tone, LucideIcon]> = {
    working: ["good", Check],
    slow: ["warn", TriangleAlert],
    down: ["bad", X],
}
const VPN: Record<OverviewVPN["state"], [Tone, LucideIcon]> = {
    in_use: ["good", Check],
    spare: ["quiet", Clock],
    connecting: ["warn", LoaderCircle],
    down: ["bad", X],
    off: ["quiet", CircleDashed],
}

export default function RouterTables({ overview: o, offset }: { overview: NetworkOverview; offset: number }) {
    const { t } = useTranslation("dashboard")
    const health = useRouterHealth().data
    const now = useNow(5000, offset)
    const range = (x: { ms_low: number | null; ms_high: number | null }) =>
        x.ms_low === null || x.ms_high === null ? t("none") : t("table.range", { low: String(Math.round(x.ms_low)), high: ltr(`${Math.round(x.ms_high)} ms`) })
    const time = (n: number | null) => (n === null ? t("none") : ltr(`${n < 10 ? +n.toFixed(1) : Math.round(n)} ms`))
    return (
        <>
            <section className="rounded-xl border bg-card px-4 pb-1.5 shadow-sm md:px-6">
                <DataTable
                    title={t("table.lines")}
                    tracks={TRACKS}
                    rows={o.lines}
                    rowKey={(l) => l.if_name}
                    name={(l) => <NameCell name={l.label || l.if_name} sub={<><Mono>{l.if_name}</Mono>{l.address && <> {t("table.at")} <Mono>{l.address}</Mono></>}</>} />}
                    columns={[
                        { head: t("table.state"), cell: (l) => <StateWord tone={LINE[l.state]?.[0] ?? "quiet"} icon={LINE[l.state]?.[1] ?? CircleDashed}>{t(`lineState.${l.state}`)}</StateWord> },
                        { head: t("table.gateway"), cell: (l) => time(l.gateway_ms), end: true },
                        { head: t("table.internet"), cell: (l) => time(l.internet_ms), end: true },
                        { head: t("table.loss"), cell: (l) => loss(l.loss_pct), end: true },
                        { head: t("table.latency"), cell: (l) => <Spark history={health?.uplinks?.find((u) => u.if_name === l.if_name)?.history} label={range(l)} /> },
                        { head: t("table.now"), cell: (l) => <TwoLines first={rate(l.rx_bps + l.tx_bps)} second={rateParts(l.rx_bps, l.tx_bps)} /> },
                        { head: t("table.today"), cell: (l) => <TwoLines first={size(l.today_rx + l.today_tx)} second={sizeParts(l.today_rx, l.today_tx)} /> },
                    ]}
                />
                {o.vpns.length > 0 && (
                    <div className="-mx-4 border-t px-4 md:-mx-6 md:px-6">
                        <DataTable
                            title={t("table.pool")}
                            hint={o.vpns.length > 1 ? t("table.poolHint") : undefined}
                            tracks={TRACKS}
                            rows={o.vpns}
                            rowKey={(v) => String(v.id)}
                            name={(v) => <NameCell name={v.name} sub={v.source === "nasnet" ? t("table.free") : v.server ? <Mono>{v.server}</Mono> : t("table.own")} />}
                            columns={[
                                { head: t("table.state"), cell: (v) => <StateWord tone={VPN[v.state]?.[0] ?? "quiet"} icon={VPN[v.state]?.[1] ?? CircleDashed}>{t(`vpnState.${v.state}`)}</StateWord> },
                                { head: t("table.handshake"), cell: (v) => handshake(v, now), end: true },
                                { head: t("table.internet"), cell: (v) => time(v.internet_ms), end: true },
                                { head: t("table.loss"), cell: (v) => (v.state === "off" ? t("none") : loss(v.loss_pct)), end: true },
                                { head: t("table.latency"), cell: (v) => <Spark history={health?.vpn?.tunnels?.find((x) => x.profile_id === v.id)?.history} label={range(v)} /> },
                                { head: t("table.now"), cell: (v) => <TwoLines first={rate(v.rx_bps + v.tx_bps)} second={v.line ? t("table.over", { line: named(v.line) }) : null} /> },
                                {
                                    head: t("table.share"),
                                    cell: (v) => (
                                        <>
                                            <span className="flex justify-between gap-2"><span>{size(v.today_rx + v.today_tx)}</span><b className="font-semibold">{pct(v.share_pct)}</b></span>
                                            <span className="mt-1.5 block"><Bar pct={v.share_pct} color="var(--info)" /></span>
                                        </>
                                    ),
                                },
                            ]}
                        />
                    </div>
                )}
            </section>
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <RecentEvents role="router" offset={offset} />
                <ThisRouter now={now} />
            </div>
        </>
    )
}

const gb = (n: number) => String(n < 10 ? +n.toFixed(1) : Math.round(n))

function ThisRouter({ now }: { now: number }) {
    const { t } = useTranslation("dashboard")
    const { data: overview } = useServerOverview()
    const local = useNodes().data?.find(isLocalNode)
    const stats = useNodesStatsBulk(local ? [local.id] : [], !!local).data?.[String(local?.id)]?.stats
    const h = overview?.health
    if (!h && !stats) return null

    const cpu = h?.cpu_pct ?? stats!.cpu_percent
    const memory = h?.memory_pct ?? stats!.memory_percent
    const disk = h?.disk_pct ?? stats!.disk_percent
    const up = h?.uptime_seconds || stats?.system_uptime
    const of = (used?: number, total?: number) => (used && total ? t("table.of", { used: gb(used), total: ltr(`${gb(total)} GB`) }) : null)
    const meters = [
        { id: "cpu", pct: cpu, text: pct(cpu) },
        { id: "memory", pct: memory, text: (stats && of(stats.memory_used_mb / 1024, stats.memory_total_mb / 1024)) ?? pct(memory) },
        { id: "disk", pct: disk, text: (stats && of(stats.disk_used_gb, stats.disk_total_gb)) ?? pct(disk) },
    ]
    const near = nearLimit(overview?.people.attention ?? [])
    const soon = near.filter((p) => p.kind === "ending" && p.ends_at)
    const first = Math.min(...soon.map((p) => Math.ceil((Date.parse(p.ends_at!) - now) / 86_400_000)))
    const running = overview?.servers.filter((s) => isRunning(condition(s))).length ?? 0
    const names = overview?.servers.map((s) => named(serverName(s.name, "router"))) ?? []
    return (
        <Card title={t("router.title")} right={up ? <span className="text-sm text-text-secondary">{t("router.on", { time: duration(up) })}</span> : undefined}>
            <ul>
                {meters.map((m) => (
                    <li key={m.id} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle py-2 text-sm not-first:border-t">
                        <span className="text-text-secondary">{t(`table.${m.id}`)}</span>
                        <Bar pct={m.pct} />
                        <span className="min-w-20 text-end font-medium tabular-nums">{m.text}</span>
                    </li>
                ))}
            </ul>
            {overview && (
                <ul className="border-t border-border-subtle">
                    <PathRow
                        title={t("router.subscriptions")}
                        sub={near.length > soon.length
                            ? t("router.peopleNear", { people: t("peopleCount", { count: overview.people.total, n: String(overview.people.total) }), count: near.length, n: String(near.length) })
                            : soon.length ? t("router.peopleEnding", { people: t("peopleCount", { count: overview.people.total, n: String(overview.people.total) }), count: soon.length, n: String(soon.length), time: duration(Math.max(1, first) * 86_400) })
                            : t("peopleCount", { count: overview.people.total, n: String(overview.people.total) })}
                        end={t("router.connected", { count: overview.people.connected, n: String(overview.people.connected) })}
                        to="/subscriptions"
                    />
                    <PathRow
                        title={t("router.nodes")}
                        sub={names.length > 3 ? t("router.manyNodes", { first: names[0], n: String(names.length - 1) }) : names.join(t("router.and"))}
                        end={t("router.working", { count: running, n: String(running) })}
                        to="/nodes"
                    />
                    <BlockedRow />
                </ul>
            )}
        </Card>
    )
}
