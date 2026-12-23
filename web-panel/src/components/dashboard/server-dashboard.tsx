import { lazy, Suspense, useState } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Calendar, CircleCheck, Gauge, Plus, TriangleAlert } from "lucide-react"
import { ServerDrawing } from "@/components/machine"
import { Loaded, Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { QueryError } from "@/components/ui/query-error"
import { useServerOverview } from "@/lib/queries"
import { useNodeDailyTraffic, useNodeDisconnections } from "@/lib/queries/use-nodes"
import type { PanelMode, PersonAttention, ServerOverview } from "@/lib/types/setup"
import { useSubscriptionsStore } from "@/store/subscriptions-store"
import { AttentionDialog } from "./attention-dialogs"
import { Band, BandSkeleton, type BandRow } from "./band"
import { BasicDashboard } from "./basic-dashboard"
import { Columns, type Column } from "./columns"
import { serverDrawing } from "./drawing"
import { day, daysUntil, duration, limit, named, pct, size, sizeTicks } from "./format"
import { condition, isRunning, serverName, type ServerCondition } from "./names"
import { dayStart, monthAxis, monthDates, serverDayStart } from "./month-axis"
import { Heading, Hero, HeroSkeleton, Lead, PAGE, TextLink } from "./parts"
import { PeopleLine } from "./people-line"
import { monthLane } from "./timeline"
import { toneText, type Tone } from "./tone"
import { useNow } from "./use-clock"
import { isMissing } from "./use-events-feed"

const ServerTables = lazy(() => import("./server-tables"))
const NewPerson = lazy(() => import("@/components/subscription/create-manual-subscription-dialog").then((m) => ({ default: m.CreateManualSubscriptionDialog })))

const DAYS = 30
const SHOWN_PEOPLE = 3
const SHOWN_SERVERS = 3
const COLORS = ["var(--info)", "var(--text-tertiary)", "color-mix(in oklab, var(--info) 48%, var(--surface))"]
const REST = "var(--border-strong)"

export function ServerDashboard({ mode }: { mode: PanelMode }) {
    const { t } = useTranslation("dashboard")
    const { data: o, error, refetch, isFetching } = useServerOverview()
    // Coming back to this page, everything is known already and nothing has to arrive.
    const [arriving] = useState(!o)
    const page = () => {
        if (o) {
            return (
                <>
                    <ServerHero o={o} mode={mode} />
                    <Month o={o} arriving={arriving} />
                    {mode === "advanced" && <Suspense fallback={null}><ServerTables overview={o} /></Suspense>}
                </>
            )
        }
        if (isMissing(error)) return <BasicDashboard role="server" />
        return error && <><h1 className="sr-only">{t("title")}</h1><QueryError title={t("error.server")} description={error.message} onRetry={() => void refetch()} isRetrying={isFetching} /></>
    }
    return <Loaded ready={!!o || !!error} className={PAGE} skeleton={<><HeroSkeleton role="server" /><BandSkeleton rows={1} /></>}>{page()}</Loaded>
}

function ServerHero({ o, mode }: { o: ServerOverview; mode: PanelMode }) {
    const { t } = useTranslation("dashboard")
    const { connected, total, devices } = o.people
    const several = o.servers.length > 1
    const lead = [
        connected > 0 && (several
            ? t(`server.onDevicesAcross.${mode}`, { count: devices, n: String(devices), servers: String(o.servers.length) })
            : t("server.onDevices", { count: devices, n: String(devices) })),
        total > 0 ? t("server.access", { count: total, n: String(total) }) : t("server.noAccess"),
    ].filter(Boolean).join(" ")
    const title = connected ? t("server.connected", { count: connected, n: String(connected) }) : t(total ? "server.nobody" : "server.empty")
    return (
        <Hero
            top={<><Lead title={title}>{lead}</Lead><AddPerson /></>}
            drawing={<ServerDrawing {...serverDrawing(o)} title={title} className="w-full" />}
        >
            <Attention people={o.people.attention} />
            <div className="mt-auto flex flex-col gap-2 border-t border-border-subtle pt-3.5">
                {mode === "advanced" && <PeopleLine people={o.people} listed={SHOWN_PEOPLE} />}
                <Health o={o} mode={mode} />
            </div>
        </Hero>
    )
}

export function AddPerson() {
    const { t } = useTranslation("dashboard")
    const open = useSubscriptionsStore((s) => s.openCreateManualDialog)
    const wanted = useSubscriptionsStore((s) => s.createManualDialog.open)
    return (
        <>
            <Button className="self-start max-lg:h-11 max-lg:w-full" onClick={() => open()}><Plus className="size-4" aria-hidden />{t("server.addPerson")}</Button>
            {wanted && <Suspense fallback={null}><NewPerson /></Suspense>}
        </>
    )
}

// ── Who needs something ──────────────────────────────────────────────────

function Attention({ people }: { people: PersonAttention[] }) {
    const { t } = useTranslation("dashboard")
    const [chosen, setChosen] = useState<PersonAttention | null>(null)
    const [open, setOpen] = useState(false)
    const now = useNow(60_000)
    const shown = people.slice(0, SHOWN_PEOPLE)
    const more = people.length - SHOWN_PEOPLE
    return (
        <div className="max-lg:pt-2.5">
            <Heading right={more > 0 ? <TextLink to="/subscriptions">{t("attention.more", { count: more, n: String(more) })}</TextLink> : undefined}>
                {people.length ? t("attention.title", { count: people.length, n: String(people.length) }) : t("attention.nobody")}
            </Heading>
            {people.length === 0 && <p className="text-sm text-text-secondary">{t("attention.nobodySub")}</p>}
            <Rows on={shown.map((p) => p.subscription_id).join()}>
                {shown.map((p) => (
                    <li key={p.subscription_id} className="grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle py-2.5 not-first:border-t">
                        <span className="flex size-8 items-center justify-center rounded-md bg-surface-3 text-text-secondary">{needs(p) === "renew" ? <Calendar className="size-4" aria-hidden /> : <Gauge className="size-4" aria-hidden />}</span>
                        <span className="min-w-0">
                            <b dir="auto" title={p.name} className="block truncate text-base leading-5 font-semibold rtl:text-right ltr:text-left">{p.name}</b>
                            <Reason person={p} now={now} />
                        </span>
                        <Button variant="outline" size="sm" className="max-lg:h-11 max-lg:px-3.5 max-lg:text-base" aria-label={t(`attention.${needs(p)}For`, { name: p.name })} onClick={() => { setChosen(p); setOpen(true) }}>
                            {t(`attention.${needs(p)}`)}
                        </Button>
                    </li>
                ))}
            </Rows>
            {chosen && <AttentionDialog kind={needs(chosen)} person={chosen} open={open} onOpenChange={setOpen} />}
        </div>
    )
}

const needs = (p: Pick<PersonAttention, "kind">): "renew" | "addData" => (p.kind === "ending" || p.kind === "ended" ? "renew" : "addData")

function Reason({ person: p, now }: { person: PersonAttention; now: number }) {
    const { t } = useTranslation("dashboard")
    const row = (first: string, rest: string, tone: Tone) => (
        <span className="block truncate text-sm text-text-secondary"><b className={`font-medium ${toneText(tone)}`}>{first}</b>{rest && ` ${rest}`}</span>
    )
    if (p.kind === "data" || p.kind === "used_up") {
        const of = p.limit_bytes ? t("attention.of", { limit: limit(p.limit_bytes) }) : ""
        return p.kind === "data" ? row(t("attention.left", { size: size(p.left_bytes ?? 0) }), of, "warn") : row(t("attention.usedUp"), of, "bad")
    }
    if (!p.ends_at) return row(t(p.kind === "ended" ? "attention.ended" : "attention.endsSoon"), "", p.kind === "ended" ? "bad" : "warn")
    const on = t("attention.on", { day: day(p.ends_at) })
    if (p.kind === "ended") return row(t("attention.ended"), on, "bad")
    const days = daysUntil(p.ends_at, now)
    if (days <= 1) return row(t(days <= 0 ? "attention.endsToday" : "attention.endsTomorrow"), on, "warn")
    return row(t("attention.endsIn", { count: days, n: String(days) }), on, "warn")
}

// ── Health in one sentence ───────────────────────────────────────────────

const FULL = 85

function Health({ o, mode }: { o: ServerOverview; mode: PanelMode }) {
    const { t } = useTranslation("dashboard")
    const { state, cpu_pct, memory_pct, disk_pct } = o.health
    const several = o.servers.length > 1
    const lame = o.servers.filter((s) => { const c = condition(s); return c && c !== "good" })
    const full = o.servers.filter((s) => s.disk_pct >= FULL || s.memory_pct >= 90)
    let words: string, rest: string, tone: Tone
    if (several) {
        const n = String(o.servers.length)
        if (!lame.length) {
            words = t(`health.all.${mode}`, { n })
            rest = full.length ? t("health.fullOn", { name: named(serverName(full[0].name)) }) : t("health.allFine")
            tone = full.length ? "warn" : "good"
        } else {
            words = t(`health.some.${mode}`, { good: String(o.servers.length - lame.length), n })
            rest = t(`health.is.${condition(lame[0])}`, { name: named(serverName(lame[0].name)) })
            tone = lame.some((s) => !isRunning(condition(s))) ? "bad" : "warn"
        }
    } else {
        const c = o.servers[0] && condition(o.servers[0])
        const bad: ServerCondition = c && !isRunning(c) ? c : state
        words = t(`health.one.${bad}`)
        rest = isRunning(bad) ? (state === "good" ? t("health.numbers", { cpu: pct(cpu_pct), disk: pct(disk_pct) }) : t("health.allNumbers", { cpu: pct(cpu_pct), memory: pct(memory_pct), disk: pct(disk_pct) })) : ""
        tone = bad === "good" ? "good" : bad === "busy" || bad === "maintenance" || bad === "off" ? "warn" : "bad"
    }
    const Icon = tone === "good" ? CircleCheck : TriangleAlert
    return (
        <Swap as="div" on={words}>
            <p className="flex items-start gap-2.5 text-sm">
                <Icon className={`mt-0.5 size-4 shrink-0 ${toneText(tone)}`} aria-hidden />
                <Link to={mode === "easy" ? "/server" : "/nodes"} className="min-w-0 hover:underline"><b className={`font-semibold ${toneText(tone)}`}>{words}</b>{rest && <span className="text-text-secondary">{t("health.join", { rest })}</span>}</Link>
            </p>
        </Swap>
    )
}

// ── The last 30 days ─────────────────────────────────────────────────────

function useServerMonth(id: number, wanted: boolean) {
    const daily = useNodeDailyTraffic(id, DAYS, wanted && id > 0)
    const outages = useNodeDisconnections(id, DAYS * 24, 50, id > 0)
    return { daily: daily.data, outages: outages.data }
}

function Month({ o, arriving }: { o: ServerOverview; arriving: boolean }) {
    const { t } = useTranslation("dashboard")
    const now = useNow(60_000)
    // The order stays that of the list, so a server keeps its colour.
    const biggest = [...o.servers].sort((a, b) => b.month - a.month).slice(0, SHOWN_SERVERS)
    const shown = o.servers.filter((s) => biggest.includes(s))
    const several = shown.length > 1
    // A fixed number of hooks, whatever the number of servers.
    const months = [useServerMonth(shown[0]?.node_id ?? 0, several), useServerMonth(shown[1]?.node_id ?? 0, several), useServerMonth(shown[2]?.node_id ?? 0, several)]

    const byDate = new Map(o.month.days.map((d) => [d.date.slice(0, 10), d]))
    const dates = monthDates(now, DAYS)
    const start = serverDayStart(dates[0])
    const split = several && shown.every((_, i) => months[i].daily)
    const others = o.servers.length - shown.length

    const columns: Column[] = dates.map((date, i) => {
        const d = byDate.get(date)
        const total = d ? d.rx + d.tx : 0
        // that day may have another date here by now
        const title = i === DAYS - 1 ? t("today.title") : t("chart.day", { day: day(dayStart(date)) })
        if (!split) return { id: date, title, values: [total] }
        const parts = shown.map((_, i) => {
            const row = months[i].daily!.find((x) => x.date.slice(0, 10) === date)
            return row ? row.uplink + row.downlink : 0
        })
        return { id: date, title, values: others ? [...parts, Math.max(0, total - parts.reduce((a, b) => a + b, 0))] : parts }
    })
    const sums = columns.map((c) => c.values.reduce((a, b) => a + b, 0))
    const top = Math.max(...sums)
    const first = o.month.days.find((d) => d.rx + d.tx > 0)
    const span = { start, days: DAYS, now, began: first ? Math.max(start, serverDayStart(first.date)) : now }
    const series = split
        ? [...shown.map((s, i) => ({ name: serverName(s.name), color: COLORS[i] })), ...(others ? [{ name: t("month.others"), color: REST }] : [])]
        : [{ name: t("month.traffic"), color: several ? "var(--text-secondary)" : COLORS[0] }]

    const rows: BandRow[] = shown.map((s, i) => {
        const c = condition(s)
        const outages = months[i].outages
        return {
            id: String(s.node_id),
            name: serverName(s.name),
            color: split ? COLORS[i] : undefined,
            end: several ? size(s.month) : <ServerWord condition={c} />,
            sub: several
                ? (isRunning(c) || !c ? t("month.peopleNow", { count: s.people, n: String(s.people) }) : t(`condition.${c}`))
                : o.health.uptime_seconds > 0 ? t("month.running", { time: duration(o.health.uptime_seconds) }) : undefined,
            lane: outages && monthLane(outages, span, several || !o.health.uptime_seconds ? undefined : now - o.health.uptime_seconds * 1000),
        }
    })
    if (others) rows.push({ id: "others", name: t("month.moreServers", { count: others, n: String(others) }), color: split ? REST : undefined, end: size(o.servers.filter((s) => !shown.includes(s)).reduce((a, s) => a + s.month, 0)) })

    return (
        <Band
            title={t("month.title")}
            total={size(o.month.total)}
            detail={o.month.total > 0 ? t("month.perDay", { size: size(o.month.per_day) }) : undefined}
            chart={
                <Columns
                    label={t("month.chart", { total: size(o.month.total), top: size(top), day: day(dayStart(dates[Math.max(0, sums.indexOf(top))])) })}
                    empty={t("month.empty")}
                    grow={arriving}
                    columns={columns}
                    series={series}
                    ticks={sizeTicks(top)}
                    axis={monthAxis(dates, t("chart.today"))}
                    format={size}
                    peak={size}
                    total={t("chart.total")}
                />
            }
            rows={rows}
        />
    )
}

function ServerWord({ condition: c }: { condition: ServerCondition | undefined }) {
    const { t } = useTranslation("dashboard")
    if (!c) return null
    const tone = c === "good" ? "good" : c === "busy" ? "warn" : c === "offline" || c === "problem" ? "bad" : "quiet"
    return <span className={toneText(tone)}>{t(c === "good" ? "condition.online" : `condition.${c}`)}</span>
}
