import type { ReactNode } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PathRow } from "@/components/dashboard/parts"
import { pathWords } from "@/components/dashboard/router-story"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import { useHomeVPNRun } from "@/lib/queries"
import { Fact, Facts, Mono } from "@/pages/setup/server/parts"
import { Failed } from "./failed"
import { PortClosed } from "./port-closed"
import { SignIn } from "./sign-in"
import { Stages } from "./stages"
import { lineName, portOf } from "./story"
import { MAIN } from "./styles"
import type { TabData } from "./types"
import { useLookAgain, type useTurn } from "./use-actions"

interface BodyProps {
    data: TabData
    power: ReturnType<typeof useTurn>
    /** It can't be turned on without one. */
    noLine: boolean
}

/** What a state shows and offers between its first sentence and the way in. */
export function HeroBody({ data, power, noLine }: BodyProps) {
    const { t } = useTranslation("homeVpn")
    switch (data.kind) {
        case "switched_off": return (
            <div className="flex flex-wrap items-center gap-3">
                <Button className={MAIN} loading={power.busy} disabled={noLine} onClick={() => power.turn(true)}>{t("off.turnOn")}</Button>
                {noLine && <span className="text-sm text-text-secondary">{t("off.noLine")}</span>}
            </div>
        )
        case "vpn_down": return <div><Button asChild className={MAIN}><Link to="/vpn">{t("vpnDown.open")}</Link></Button></div>
        case "line_down": return <div><Button asChild className={MAIN}><Link to="/wan">{t("lineDown.open")}</Link></Button></div>
        case "port_closed": return <PortClosed data={data} />
        case "address_changed": return <NewAddress data={data} />
        case "vps_down": return <SilentVPS data={data} />
        case "held":
        case "setting_up": return <WithRun data={data}>{(run) => <Stages run={run} port={portOf(data.view)} line={lineName(data.view)} title={t("settingUp.setup")} />}</WithRun>
        case "failed": return <WithRun data={data}>{(run) => <Failed data={data} run={run} />}</WithRun>
        case "needs_login": return <WithRun data={data}>{(run) => <SignIn data={data} run={run} />}</WithRun>
        default: return null
    }
}

/** The view is there first. Then the job comes, or can't be read. */
function WithRun({ data: { run, runFailed }, children }: { data: TabData; children: (run: NonNullable<TabData["run"]>) => ReactNode }) {
    const { t } = useTranslation("homeVpn")
    const { refetch, isFetching } = useHomeVPNRun({ enabled: false })
    if (run) return children(run)
    if (!runFailed) return <Skeleton className="h-48 w-full" />
    return (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-text-secondary">
            {t("settingUp.unread")}
            <Button variant="outline" className={MAIN} loading={isFetching} onClick={() => void refetch()}>{t("tryAgain")}</Button>
        </div>
    )
}

/** Things to do, each with its button. */
function Offers({ children, className = "" }: { children: ReactNode; className?: string }) {
    return <div className={`rounded-lg border border-border bg-surface-alt ${className}`}>{children}</div>
}

function Offer({ title, text, children }: { title: string; text: string; children: ReactNode }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-border px-3.5 py-3.5 not-first:border-t">
            <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="text-sm text-pretty text-text-secondary">{text}</p>
            </div>
            {children}
        </div>
    )
}

function NewAddress({ data: { view, open } }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const change = view.address_changed
    return (
        <>
            {change && (
                <Facts className="md:[&>div]:grid-cols-[80px_minmax(0,1fr)_auto]">
                    <Fact label={t("fact.newIP")} value={<Mono>{change.to}</Mono>} detail={view.own_domain ? undefined : t("addressChanged.used")} />
                    <Fact label={t("fact.oldIP")} value={<span className="text-text-secondary"><Mono>{change.from}</Mono></span>} />
                </Facts>
            )}
            {!view.own_domain && (
                <Offers className="mt-auto">
                    <Offer title={t("addressChanged.again")} text={t("addressChanged.againSub")}>
                        <Button variant="outline" className="max-md:h-11" onClick={() => open({ what: "address", domain: true })}>{t("addressChanged.useDomain")}</Button>
                    </Offer>
                </Offers>
            )}
        </>
    )
}

function SilentVPS({ data }: { data: TabData }) {
    const { t } = useTranslation("homeVpn")
    const again = useLookAgain(data)
    const { overview } = data
    return (
        <>
            <Offers>
                <Offer title={t("vpsDown.waits")} text={t("vpsDown.waitsSub")}>
                    <Button className="max-md:h-11" loading={again.busy} onClick={again.look}>{t("tryAgain")}</Button>
                </Offer>
                <Offer title={t("vpsDown.other")} text={t("vpsDown.otherSub")}>
                    <Button asChild variant="outline" className="max-md:h-11"><Link to={`${SET_UP_VPN_SERVER}&way=vps`}>{t("vpsDown.setUp")}</Link></Button>
                </Offer>
            </Offers>
            <div>
                <h3 className="mb-1 text-[15px] leading-6 font-semibold">{t("vpsDown.now")}</h3>
                <ul>
                    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-3.5">
                        <span className="min-w-0">
                            <b className="block text-base leading-5 font-semibold">{t("vpsDown.people")}</b>
                            <span className="block text-sm text-text-secondary">{t("vpsDown.peopleSub")}</span>
                        </span>
                        <b className="text-sm font-semibold text-destructive-text">{t("vpsDown.cant")}</b>
                    </li>
                    {overview?.paths.map((p) => <PathRow key={p.id} title={t(`vpsDown.${p.id}`)} {...pathWords(p, overview)} />)}
                </ul>
            </div>
        </>
    )
}
