import type { ReactNode } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { RefreshCw } from "lucide-react"
import { VpnRoute, type MachineLine, type MachinePort, type RouteVpn } from "@/components/machine"
import { Reveal, Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { NasNetActions, NasNetSays } from "@/components/network/nasnet-status"
import { namesOf } from "@/components/network/vpn-changes"
import { TEXT_ACTION } from "@/components/router/parts"
import { useRetryVPN } from "@/lib/queries"
import { ltr, sizeText } from "@/lib/net-format"
import { isBeside, isRadio, linesOf, portTitle } from "@/lib/router-ports"
import { toast } from "@/lib/toast"
import { clock, dayAndTime } from "@/lib/when"
import { isNasNet, mainRow, serverOf, type VpnRow } from "@/lib/vpn-rows"
import type { RouterHealth } from "@/lib/types/health"
import type { NetworkOverview, PanelMode } from "@/lib/types/setup"
import type { NasNetVPN, NetworkInterfaceView, VPNPoolStatus, VPNProfile } from "@/lib/types/network"

export interface VpnData {
    rows: VpnRow[]
    interfaces: NetworkInterfaceView[]
    status?: VPNPoolStatus
    health?: RouterHealth
    overview?: NetworkOverview
    nasnet?: NasNetVPN
}

interface Props {
    data: VpnData
    mode: PanelMode
    onTurnOn: (vpn: VPNProfile) => void
}

const host = (server: string) => server.replace(/:\d+$/, "").replace(/^\[|\]$/g, "")

/** Which VPN carries the foreign sites, and the way they take. */
export function VpnHero({ data, mode, onTurnOn }: Props) {
    const { t } = useTranslation("router")
    const retry = useRetryVPN()
    const { rows, overview, nasnet, status } = data
    const full = mode === "advanced"
    const main = mainRow(rows)
    const used = rows.filter((r) => r.state === "in_use")
    const spare = rows.find((r) => r.state === "spare")
    const free = rows.find((r) => isNasNet(r.profile) && !r.profile.unreadable)
    const lines = status?.uplinks ?? []
    const linesDown = lines.length > 0 && !lines.some((l) => l.up)

    const reconnect = () => retry.mutate(undefined, {
        onSuccess: () => toast.success(t("vpn.reconnecting")),
        onError: (error) => toast.error(t("line.failed"), { description: error.message }),
    })

    const again = <Button variant="outline" className="max-md:h-11" loading={retry.isPending} onClick={reconnect}><RefreshCw aria-hidden />{t("vpn.reconnect")}</Button>
    const facts: [string, ReactNode][] = []
    let title: string
    let lead: ReactNode
    let action: ReactNode

    if (!main) {
        title = t("vpn.noneOn")
        lead = <>{t("vpn.noneLead")}{!free && nasnet && nasnet.status !== "none" && <span className="mt-1 block"><NasNetSays view={nasnet} /></span>}</>
        action = free
            ? <Button className="max-md:h-11" onClick={() => onTurnOn(free.profile)}>{t("vpn.turnOnName", { name: free.profile.name })}</Button>
            : nasnet && <NasNetActions view={nasnet} main />
    } else {
        const name = main.profile.name
        const today = rows.reduce((sum, r) => ({ rx: sum.rx + (r.seen?.today_rx ?? 0), tx: sum.tx + (r.seen?.today_tx ?? 0) }), { rx: 0, tx: 0 })
        const server = serverOf(main)
        const since = main.seen?.since
        if (main.state === "in_use") {
            const together = used.length > 1
            title = together ? t("vpn.together", { count: used.length }) : t(full ? "vpn.inUse" : "vpn.working", { name })
            lead = together ? t("vpn.togetherLead", { names: namesOf(used.map((r) => r.profile)) })
                : full && spare ? t("vpn.spareLead", { name: spare.profile.name })
                    : t(isNasNet(main.profile) ? "vpn.freeLead" : "vpn.ownLead")
            if (since) facts.push([t("vpn.connected"), t("vpn.since", { when: dayAndTime(since) })])
        } else {
            title = t(main.state === "connecting" ? "vpn.connecting" : "vpn.notWorking", { name })
            lead = lines.length === 0 && status
                ? <>{t("vpn.noLine")} <Link to="/wan" className={TEXT_ACTION}>{t("wifi.openWan")}</Link></>
                : t(linesDown ? "vpn.lineDown" : main.state === "connecting" ? "vpn.connectingLead" : "vpn.downLead")
            if (since && main.state === "down") facts.push([t("vpn.down"), t("vpn.since", { when: dayAndTime(since) })])
            if (overview?.vpn_retry) facts.push([t("vpn.nextTry"), t("vpn.at", { time: ltr(clock(overview.vpn_retry.next_try_unix * 1000)) })])
        }
        if (server && used.length < 2) facts.unshift([t("vpn.serverNow"), main.seen?.place || <span key="s" className="font-mono text-sm" dir="ltr">{host(server)}</span>])
        if (overview) facts.push([t("vpn.today"), t("vpn.downUp", { down: sizeText(today.rx), up: sizeText(today.tx) })])
        action = (!full || main.state !== "in_use") && again
    }

    return (
        <section aria-labelledby="vpn-is" className="grid overflow-hidden rounded-xl border border-border bg-surface shadow-sm lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)]">
            <div className="grid content-start gap-5 p-4 md:p-8">
                <Swap as="div" fit on={title}>
                    <h2 id="vpn-is" className="text-[26px] leading-[34px] font-semibold tracking-tight">{title}</h2>
                    <div className="mt-1.5 text-text-secondary">{lead}</div>
                </Swap>
                <Reveal open={facts.length > 0}>
                    <Rows as="dl" on={facts.map(([label]) => label).join()} className="divide-y divide-border-subtle">
                        {facts.map(([label, value]) => (
                            <div key={label} className="grid min-h-12 grid-cols-[132px_minmax(0,1fr)] items-center gap-3 py-2 max-md:grid-cols-[112px_minmax(0,1fr)]">
                                <dt className="text-sm text-text-secondary">{label}</dt>
                                <dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
                            </div>
                        ))}
                    </Rows>
                </Reveal>
                <Reveal open={!!action} className="flex flex-wrap gap-2">{action}</Reveal>
            </div>
            <div className="grid min-w-0 items-center border-border bg-surface-alt px-4 py-7 max-lg:border-t lg:border-s">
                <Way data={data} />
            </div>
        </section>
    )
}

const PATH = { working: "live", blocked: "down", down: "down", waiting: "checking", not_set: "idle" } as const
const SHIELD = { in_use: "working", spare: "outline", connecting: "connecting", down: "down", off: "none" } as const

function Way({ data: { rows, interfaces, status, health, overview } }: { data: VpnData }) {
    const { t } = useTranslation("router")
    const present = interfaces.filter((i) => i.assignable && i.present)
    const radio = present.find((i) => isRadio(i))
    const ports = present.filter((i) => !isRadio(i)).map((i): MachinePort => ({
        id: i.key, name: i.if_name, usb: isBeside(i), state: !i.carrier ? "dark" : i.role === "unassigned" ? "cable" : "works",
    }))
    const lines = linesOf(interfaces, "foreign").map((l): MachineLine => {
        const verdict = health?.uplinks.find((h) => h.if_name === l.if_name)?.verdict
        const works = verdict ? ["up", "degraded", "forced-up"].includes(verdict) : l.healthy
        return { id: l.key, port: l === radio ? "wifi" : l.present ? l.key : null, label: portTitle(l), detail: l.if_name, kind: "foreign", state: works ? "live" : verdict === "" ? "checking" : "down" }
    })
    const vpns = rows.filter((r) => r.profile.enabled).map((r): RouteVpn => {
        const ms = r.seen?.internet_ms ? ltr(t("lines.ms", { ms: Math.round(r.seen.internet_ms) })) : ""
        const says = r.state === "in_use" ? [r.seen?.place, ms] : r.state === "spare" ? [t("vpn.draw.ready"), ms] : [t(r.state === "down" ? "vpn.draw.down" : "vpn.draw.connecting")]
        return { id: r.profile.id, label: r.profile.name, detail: says.filter(Boolean).join(t("lines.comma")) || undefined, state: SHIELD[r.state], over: r.tunnel?.via?.key ?? status?.uplinks[0]?.key }
    })
    const foreign = overview?.paths.find((p) => p.id === "foreign")?.state
    return (
        <VpnRoute
            ports={ports}
            wifi={!!radio}
            lines={lines}
            vpns={vpns.length > 0 ? vpns : [{ id: "none", label: t("vpn.draw.none"), state: "none" }]}
            sites={{ label: t("vpn.draw.sites"), state: vpns.length === 0 ? "idle" : foreign ? PATH[foreign] : "idle" }}
        />
    )
}
