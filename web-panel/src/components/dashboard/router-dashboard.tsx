import { lazy, Suspense, useState } from "react"
import { Link } from "react-router"
import type { TFunction } from "i18next"
import { useTranslation } from "react-i18next"
import { ArchiveRestore, Clock, Unplug } from "lucide-react"
import { RouterDrawing } from "@/components/machine"
import { PendingChange } from "@/components/router/pending-change"
import { Loaded, Reveal, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { QueryError } from "@/components/ui/query-error"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { useHomeVPN, useNetworkHistory, useNetworkInterfaces, useNetworkOverview, useRetryVPN } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import type { NetworkInterfaceView } from "@/lib/types/network"
import type { NetworkHistory, NetworkOverview, PanelMode, PathId } from "@/lib/types/setup"
import { Band, BandSkeleton } from "./band"
import { BasicDashboard } from "./basic-dashboard"
import { Columns, type AxisMark } from "./columns"
import { deviceIcon, mainVPN, routerDrawing } from "./drawing"
import { clock, countdown, duration, named, rate, size, sizeDownUp, sizeTicks } from "./format"
import { CheckRow, HERO_GAP, Heading, Hero, HeroSkeleton, IconRow, Lead, Mono, PAGE, PathRow, TextButton, TextLink } from "./parts"
import { pathWords, routerStory, theVPN } from "./router-story"
import { RouterVPNServer, VPNServerBand } from "./router-vpn-server"
import { byHour, todayLane } from "./timeline"
import { clockOffset, useNow } from "./use-clock"
import { isMissing } from "./use-events-feed"

const RouterTables = lazy(() => import("./router-tables"))

const SHOWN_DEVICES = 4
// As wide as the card on phones, where it is the thing to press.
const MAIN = "self-start max-lg:h-11 max-lg:w-full"
const COLOR: Record<PathId, string> = { domestic: "var(--text-tertiary)", foreign: "var(--info)" }

export function RouterDashboard({ mode }: { mode: PanelMode }) {
    const { t } = useTranslation("dashboard")
    const overview = useNetworkOverview()
    const history = useNetworkHistory()
    const interfaces = useNetworkInterfaces()
    const o = overview.data
    const setUp = !!o && o.state !== "not_set_up"
    const { data: vpnServer } = useHomeVPN({ poll: true, enabled: setUp })
    const offset = clockOffset(history.data?.to, history.dataUpdatedAt)
    // Coming back to this page, everything is known already and nothing has to arrive.
    const [arriving] = useState(!o || history.isPending)

    const page = () => {
        if (o) {
            return (
                <>
                    {/* Signing in at a new address ends up here. */}
                    <PendingChange />
                    <VPNServerBand view={vpnServer} />
                    <RouterHero o={o} vpnServer={vpnServer} interfaces={interfaces.data ?? []} offset={offset} />
                    {setUp ? <Today o={o} history={history.data} waiting={history.isPending} arriving={arriving} offset={offset} /> : <Restore />}
                    {setUp && mode === "advanced" && <Suspense fallback={null}><RouterTables overview={o} offset={offset} /></Suspense>}
                </>
            )
        }
        if (isMissing(overview.error)) return <BasicDashboard role="router" />
        return overview.error && <><h1 className="sr-only">{t("title")}</h1><QueryError title={t("error.router")} description={overview.error.message} onRetry={() => void overview.refetch()} isRetrying={overview.isFetching} /></>
    }
    return <Loaded ready={!!o || !!overview.error} className={PAGE} skeleton={<><HeroSkeleton role="router" /><BandSkeleton rows={2} /></>}>{page()}</Loaded>
}

function RouterHero({ o, vpnServer, interfaces, offset }: { o: NetworkOverview; vpnServer: HomeVPNView | undefined; interfaces: NetworkInterfaceView[]; offset: number }) {
    const { t } = useTranslation("dashboard")
    const now = useNow(5000, offset)
    const story = routerStory(o, now, vpnServer)
    const phone = useIsMobile()
    const calm = ["fine", "attention", "add_vpn", "people", "new_codes"].includes(story.kind)
    return (
        <Hero
            story={story.kind}
            top={
                <>
                    <Swap as="div" fit on={story.title}><Lead title={story.title}>{story.lead}</Lead></Swap>
                    {story.kind === "setup" && <Button asChild className={MAIN}><Link to="/setup">{t("setup.finish")}</Link></Button>}
                    {story.kind === "add_vpn" && <Button asChild className={MAIN}><Link to="/wan?add=vpn#vpn">{t("addVpn")}</Link></Button>}
                    {story.kind === "people" && <Button asChild className={MAIN}><Link to="/vpn-server">{t("vpnServer.open")}</Link></Button>}
                    {story.kind === "new_codes" && <Button asChild className={MAIN}><Link to="/vpn-server">{t("vpnServer.newCodes")}</Link></Button>}
                    <Reveal open={story.kind === "vpn"}><VPNActions o={o} offset={offset} /></Reveal>
                    <Reveal open={story.kind === "line"}><LineActions /></Reveal>
                </>
            }
            drawing={<RouterDrawing {...routerDrawing(o, interfaces, phone)} title={story.title} className="w-full" />}
        >
            {story.kind === "setup" ? <SetupChecks interfaces={interfaces} /> : (
                <Swap as="div" on={calm} className="lg:flex-1">
                    <div className={`flex h-full flex-col ${HERO_GAP}`}>
                        <div className={calm ? undefined : "max-lg:pt-2.5 lg:mt-auto"}>
                            {!calm && <Heading>{t("rightNow")}</Heading>}
                            <ul>
                                {o.paths.map((p) => <PathRow key={p.id} title={t(`path.${p.id}`)} {...pathWords(p, o)} />)}
                                {!calm && <PathRow title={t("home.title")} sub={homeWords(o, t)} end={t("devices", { count: o.home.wired + o.home.wifi, n: String(o.home.wired + o.home.wifi) })} to="/lan" />}
                                <RouterVPNServer view={vpnServer} />
                            </ul>
                        </div>
                        {calm && <Devices o={o} />}
                    </div>
                </Swap>
            )}
        </Hero>
    )
}

function homeWords({ home }: NetworkOverview, t: TFunction<"dashboard">): string {
    const live = home.wifi_live.state
    if (!home.wifi_name || live === "off") return t("home.cableOnly", { n: String(home.wired) })
    if (live === "starting" || live === "failed") return t(live === "failed" ? "home.wifiFailed" : "home.wifiStarting", { wired: String(home.wired), name: named(home.wifi_name) })
    return t("home.both", { wired: String(home.wired), wifi: String(home.wifi), name: named(home.wifi_name) })
}

function Devices({ o }: { o: NetworkOverview }) {
    const { t } = useTranslation("dashboard")
    const { home } = o
    const n = home.wired + home.wifi
    const joins = home.wifi_name && (home.wifi_live.state === "on" || home.wifi_live.state === "unknown")
    return (
        <div className="lg:mt-auto">
            <Heading right={<TextLink to="/lan">{t("home.all")}</TextLink>}>{n ? t("home.connected", { count: n, n: String(n) }) : t("home.none")}</Heading>
            {n === 0 && <p className="text-sm text-text-secondary">{joins ? t("home.howBoth", { name: home.wifi_name }) : t("home.howCable")}</p>}
            <ul>
                {home.devices.slice(0, SHOWN_DEVICES).map((d) => (
                    <IconRow
                        key={d.mac}
                        icon={deviceIcon(d)}
                        title={d.name || d.ip || d.mac}
                        sub={t(`by.${d.by}`)}
                        end={rate(d.rx_bps + d.tx_bps)}
                    />
                ))}
            </ul>
        </div>
    )
}

const BOX = "rounded-lg border bg-surface-alt"
const BOX_ROW = "flex flex-wrap items-center gap-x-3 gap-y-2.5 px-3.5 py-3"

function VPNActions({ o, offset }: { o: NetworkOverview; offset: number }) {
    const { t } = useTranslation("dashboard")
    const retry = useRetryVPN()
    const vpn = theVPN(mainVPN(o))
    const tryNow = () => retry.mutate(undefined, {
        onSuccess: () => toast.success(t("retry.started", { vpn })),
        onError: (e) => toast.error(e.message),
    })
    return (
        <div className={BOX}>
            <div className={BOX_ROW}>
                <Clock className="mt-px size-[18px] shrink-0 self-start text-warning-text" aria-hidden />
                <div className="min-w-0 flex-1">
                    <NextTry at={o.vpn_retry?.next_try_unix} offset={offset} trying={retry.isPending} />
                    {o.vpn_retry && <p className="text-sm text-text-secondary">{t("retry.every", { time: duration(o.vpn_retry.every_seconds) })}</p>}
                </div>
                <TextButton onClick={tryNow} disabled={retry.isPending}>{t("retry.now")}</TextButton>
            </div>
            <div className={`${BOX_ROW} border-t`}>
                <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">{t("own.title")}</p>
                    <p className="text-sm text-text-secondary">{t("own.sub")}</p>
                </div>
                <Button asChild className={MAIN}><Link to="/wan?add=vpn#vpn">{t("own.button")}</Link></Button>
            </div>
        </div>
    )
}

/** On its own, so only this line is drawn again every second. */
function NextTry({ at, offset, trying }: { at?: number; offset: number; trying: boolean }) {
    const { t } = useTranslation("dashboard")
    const now = useNow(1000, offset)
    const left = at ? at - now / 1000 : 0
    const state = trying || (at && left <= 0) ? "trying" : at ? "next" : "waiting"
    return <p role="timer" className="text-sm font-semibold tabular-nums"><Swap on={state}>{t(`retry.${state}`, { time: countdown(left) })}</Swap></p>
}

function LineActions() {
    const { t } = useTranslation("dashboard")
    return (
        <div className={`${BOX} ${BOX_ROW}`}>
            <Unplug className="size-[18px] shrink-0 text-warning-text" aria-hidden />
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{t("line.check")}</p>
                <p className="text-sm text-text-secondary">{t("line.checkSub")}</p>
            </div>
            <Button asChild variant="outline" size="sm" className="max-lg:h-11"><Link to="/wan">{t("line.open")}</Link></Button>
        </div>
    )
}

function SetupChecks({ interfaces }: { interfaces: NetworkInterfaceView[] }) {
    const { t } = useTranslation("dashboard")
    const address = window.location.hostname
    const online = interfaces.find((i) => i.assignable && i.carrier && i.addrs.length > 0)
    return (
        <div className="max-lg:pt-2.5 lg:mt-auto">
            <Heading>{t("rightNow")}</Heading>
            <ul>
                <CheckRow done title={t("setup.panel")} sub={<>{t("setup.panelSub")} <Mono>{address}</Mono></>} end={t("state.working")} />
                {online && <CheckRow done title={t("setup.router")} sub={<>{t("setup.routerSub")} <Mono>{online.if_name}</Mono>{t("setup.routerFor")}</>} end={t("state.connected")} />}
                <CheckRow done={false} title={t("setup.home")} sub={t("setup.homeSub")} end={t("state.notYet")} />
                <CheckRow done={false} title={t("setup.wifi")} sub={t("setup.wifiSub")} end={t("state.notYet")} />
                <CheckRow done={false} title={t("path.foreign")} sub={t("setup.foreignSub")} end={t("state.notYet")} />
            </ul>
        </div>
    )
}

function Restore() {
    const { t } = useTranslation("dashboard")
    return (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-2.5 text-sm">
            <ArchiveRestore className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">{t("setup.before")}</span>
            <TextLink to="/backup">{t("setup.restore")}</TextLink>
        </p>
    )
}

const mark = (h: number, only?: AxisMark["only"]): AxisMark => ({ at: h, label: `${String(h).padStart(2, "0")}:00`, align: h === 0 ? "start" : h === 24 ? "end" : "middle", only })
const AXIS = [mark(0), mark(6, "wide"), mark(8, "phone"), mark(12, "wide"), mark(16, "phone"), mark(18, "wide"), mark(24)]

function Today({ o, history, waiting, arriving, offset }: { o: NetworkOverview; history: NetworkHistory | undefined; waiting: boolean; arriving: boolean; offset: number }) {
    const { t } = useTranslation("dashboard")
    const now = useNow(60_000, offset)
    const hours = history && byHour(history.hours, now)
    const amount = (p: { rx: number; tx: number }) => p.rx + p.tx
    const totals = { domestic: amount(o.today.domestic), foreign: amount(o.today.foreign) }
    const order: PathId[] = ["domestic", "foreign"]
    const stack: PathId[] = ["foreign", "domestic"]
    const vpnRoute = !!o.paths.find((p) => p.id === "foreign")?.vpn

    const columns = Array.from({ length: 24 }, (_, h) => ({
        id: String(h),
        title: t("chart.hour", { from: clock(new Date(2026, 0, 1, h)), to: `${String(h + 1).padStart(2, "0")}:00` }),
        values: stack.map((id) => hours?.[id][h] ?? 0),
    }))
    const sums = columns.map((c) => c.values[0] + c.values[1])
    const top = Math.max(...sums)
    const peak = sums.indexOf(top)
    return (
        <Loaded ready={!waiting} skeleton={<BandSkeleton rows={2} />}>
        <Band
            title={t("today.title")}
            total={size(amount(o.today))}
            detail={sizeDownUp(o.today.rx, o.today.tx)}
            chart={hours && (
                <Columns
                    label={t("today.chart", { total: size(amount(o.today)), top: size(top), at: clock(new Date(2026, 0, 1, peak)) })}
                    empty={t(amount(o.today) > 0 ? "today.noHours" : "today.empty")}
                    grow={arriving}
                    columns={columns}
                    series={stack.map((id) => ({ name: t(`path.${id}`), color: COLOR[id] }))}
                    ticks={sizeTicks(top)}
                    axis={AXIS}
                    format={size}
                    peak={size}
                    total={t("chart.total")}
                />
            )}
            rows={order.map((id) => ({
                id,
                name: t(`path.${id}`),
                sub: id === "domestic" ? t("today.direct") : vpnRoute ? t("today.vpn") : undefined,
                end: size(totals[id]),
                color: COLOR[id],
                lane: history && todayLane(history.spans, o.paths.find((p) => p.id === id), id, now),
            }))}
        />
        </Loaded>
    )
}
