import { useTranslation } from "react-i18next"
import { Check, CircleDashed, TriangleAlert, X, type LucideIcon } from "lucide-react"
import type { OverviewServer, ServerOverview } from "@/lib/types/setup"
import { Columns, type AxisMark } from "./columns"
import { BlockedSites } from "./blocked-sites"
import { named, pct, rate, rateParts, size, ticks } from "./format"
import { condition, serverName, type ServerCondition } from "./names"
import { Bar, Card, Mono, TextLink } from "./parts"
import { DataTable, NameCell, TwoLines } from "./data-table"
import { RecentEvents } from "./recent-events"
import { busiest, shownServers } from "./server-facts"
import { StateWord } from "./state-word"
import type { Tone } from "./tone"

const SHOWN_NODES = 6

const LOOK: Record<ServerCondition, [Tone, LucideIcon]> = {
    good: ["good", Check],
    busy: ["warn", TriangleAlert],
    problem: ["bad", TriangleAlert],
    offline: ["bad", X],
    maintenance: ["quiet", CircleDashed],
    off: ["quiet", CircleDashed],
}

export default function ServerTables({ overview: o }: { overview: ServerOverview }) {
    const { t } = useTranslation("dashboard")
    const rows = shownServers(o.servers, SHOWN_NODES)
    const top = busiest(o.servers)
    // A server that is away measures nothing, and 0% would say it does.
    const away = (s: OverviewServer) => ["offline", "off"].includes(condition(s) ?? "off")
    const share = (s: OverviewServer, n: number) => away(s) ? t("none") : <span className="grid max-w-36 grid-cols-[minmax(0,1fr)_34px] items-center gap-x-2.5"><Bar pct={n} /><span className="text-end">{pct(n)}</span></span>
    return (
        <>
            <section className="rounded-xl border bg-card px-4 pb-1.5 shadow-sm md:px-6">
                <DataTable
                    title={t("table.nodes")}
                    hint={o.servers.length > 1 ? (top.name ? t("table.busiest", { rate: rate(top.bps), name: named(serverName(top.name)) }) : t("table.quiet")) : undefined}
                    tracks="minmax(0,1fr) 110px 132px 132px 132px 60px 136px"
                    rows={rows}
                    rowKey={(s) => String(s.node_id)}
                    name={(s) => <NameCell name={serverName(s.name)} sub={s.address && <Mono>{s.address}</Mono>} />}
                    columns={[
                        {
                            head: t("table.state"),
                            cell: (s) => {
                                const c = condition(s)
                                return c ? <StateWord tone={LOOK[c][0]} icon={LOOK[c][1]}>{t(`condition.${c}`)}</StateWord> : t("none")
                            },
                        },
                        { head: t("table.cpu"), cell: (s) => share(s, s.cpu_pct) },
                        { head: t("table.memory"), cell: (s) => share(s, s.memory_pct) },
                        { head: t("table.disk"), cell: (s) => share(s, s.disk_pct) },
                        { head: t("table.people"), cell: (s) => String(s.people), end: true },
                        { head: t("table.now"), cell: (s) => away(s) ? t("none") : <TwoLines first={rate(s.rx_bps + s.tx_bps)} second={rateParts(s.rx_bps, s.tx_bps)} />, end: true },
                    ]}
                />
                {rows.length < o.servers.length && <p className="border-t border-border-subtle py-3"><TextLink to="/nodes">{t("table.allNodes", { n: String(o.servers.length) })}</TextLink></p>}
            </section>
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-6">
                    <PeakHours peak={o.peak} />
                    <RecentEvents role="server" className="flex-1" />
                </div>
                <div className="flex min-w-0 flex-col gap-6">
                    <TopPeople o={o} />
                    <BlockedSites />
                </div>
            </div>
        </>
    )
}

const hour = (h: number) => `${String(h % 24 || (h ? 24 : 0)).padStart(2, "0")}:00`
const mark = (h: number, only?: AxisMark["only"]): AxisMark => ({ at: h, label: hour(h), align: h === 0 ? "start" : h === 24 ? "end" : "middle", only })
const AXIS = [mark(0), mark(6, "wide"), mark(8, "phone"), mark(12, "wide"), mark(16, "phone"), mark(18, "wide"), mark(24)]

function PeakHours({ peak }: { peak: ServerOverview["peak"] }) {
    const { t } = useTranslation("dashboard")
    const { from_hour: from, to_hour: to, average, hours } = peak
    const people = (n: number) => t("peopleCount", { count: n, n: String(+n.toFixed(1)) })
    const top = Math.max(0, ...hours)
    // Busy hours can run past midnight.
    const busy = (h: number) => (from <= to ? h >= from && h < to : h >= from || h < to)
    const said = top > 0 ? t("peak.busiest", { from: hour(from), to: hour(to), people: people(Math.round(average)) }) : t("peak.none")
    return (
        <Card title={t("peak.title")} right={<span className="text-sm text-text-secondary">{t("peak.what")}</span>}>
            {top > 0 && <p className="mb-2 text-sm text-text-secondary">{said}</p>}
            <Columns
                label={said}
                empty={t("peak.none")}
                columns={Array.from({ length: 24 }, (_, h) => ({
                    id: String(h),
                    title: t("chart.hour", { from: hour(h), to: hour(h + 1) }),
                    values: [hours[h] ?? 0],
                    color: busy(h) ? "var(--text-secondary)" : "var(--border-strong)",
                }))}
                series={[{ name: t("peak.what"), color: "var(--text-secondary)" }]}
                ticks={ticks(top).filter((n) => Number.isInteger(n)).map((n) => ({ value: n, label: String(n) }))}
                axis={AXIS}
                format={people}
                peak={people}
            />
        </Card>
    )
}

function TopPeople({ o }: { o: ServerOverview }) {
    const { t } = useTranslation("dashboard")
    const shown = o.top.filter((p) => p.bytes > 0).slice(0, 6)
    const most = shown[0]?.bytes ?? 0
    const others = Math.max(0, o.people.total - shown.length)
    const rest = o.month.total - shown.reduce((a, p) => a + p.bytes, 0)
    return (
        <Card title={t("top.title")} right={<span className="text-sm text-text-secondary">{t("top.when")}</span>} className="flex-1">
            {!shown.length && <p className="py-2 text-sm text-text-secondary">{t("top.none")}</p>}
            <ol className="flex flex-1 flex-col">
                {shown.map((p) => (
                    <li key={p.name} className="flex max-h-20 flex-1 flex-col justify-center gap-2.5 border-border-subtle py-3 not-first:border-t">
                        <span className="flex items-baseline justify-between gap-3 text-sm">
                            <b dir="auto" title={p.name} className="min-w-0 truncate text-base leading-5 font-medium">{p.name}</b>
                            <span className="shrink-0 tabular-nums">{size(p.bytes)}</span>
                        </span>
                        <Bar pct={(p.bytes / most) * 100} color="var(--text-secondary)" />
                    </li>
                ))}
            </ol>
            {shown.length > 0 && others > 0 && rest > 0 && (
                <p className="flex justify-between gap-3 border-t border-border-subtle pt-3.5 pb-1 text-sm text-text-secondary">
                    <span>{t("top.others", { count: others, n: String(others) })}</span>
                    <span className="tabular-nums">{size(rest)}</span>
                </p>
            )}
        </Card>
    )
}
