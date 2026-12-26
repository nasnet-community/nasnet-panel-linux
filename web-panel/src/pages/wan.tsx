import { useState } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Info, TriangleAlert } from "lucide-react"
import { Reveal, Rows } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { VpnSection } from "@/components/network/vpn-section"
import { AddLineDialog } from "@/components/router/add-line-dialog"
import { ChangeDialog } from "@/components/router/change-flow"
import { orderChange, useForHome as homeChange } from "@/components/router/line-changes"
import { LineDialog } from "@/components/router/line-dialog"
import { LinesCard } from "@/components/router/lines-card"
import { OrderCard } from "@/components/router/order-card"
import { TEXT_ACTION } from "@/components/router/parts"
import { PortDialog } from "@/components/router/port-dialog"
import { PortsCard } from "@/components/router/ports-card"
import { RouterFrame, type RouterData } from "@/components/router/router-frame"
import { UplinkDetailSheet } from "@/components/router/uplink-detail-sheet"
import type { Change } from "@/components/router/use-armed-change"
import { useMode, useNetworkOverview } from "@/lib/queries"
import { useVPNStatus } from "@/lib/queries/use-network"
import { useRouterHealth } from "@/lib/queries/use-router-health"
import { missingRoleHint, uncoveredWarnings } from "@/lib/network-labels"
import { kindOf } from "@/lib/router-ports"
import type { NetworkInterfaceView } from "@/lib/types/network"

export default function WANPage() {
    const { t } = useTranslation("layout")
    return (
        <RouterFrame title={t("nav.wan")}>
            {(data) => <Lines data={data} />}
        </RouterFrame>
    )
}

type Open =
    | { what: "add" }
    | { what: "line" | "details" | "port"; id: number }
    | { what: "change"; change: Change }

function Lines({ data }: { data: RouterData }) {
    const { state, interfaces } = data
    const { t } = useTranslation("router")
    const { mode } = useMode()
    const health = useRouterHealth()
    const vpn = useVPNStatus()
    const overview = useNetworkOverview()
    const [open, setOpen] = useState<Open | null>(null)
    const close = () => setOpen(null)

    const uplinks = health.data?.uplinks ?? []
    const tunnels = vpn.data?.tunnels ?? []
    const byId = (id: number) => interfaces.find((i) => i.id === id)
    const labelOf = (ifName: string) => interfaces.find((i) => i.if_name === ifName)?.label || ifName
    const shown = open && "id" in open ? byId(open.id) : undefined
    const measured = uplinks.find((u) => u.if_name === shown?.if_name)
    const homeHint = missingRoleHint(interfaces)
    const warnings = [...uncoveredWarnings(state?.warnings), ...(homeHint && state?.takeover_done ? [homeHint] : [])]

    const askOrder = (kind: Parameters<typeof orderChange>[1], wanted: number[]) => {
        const change = orderChange(interfaces, kind, wanted)
        if (change) setOpen({ what: "change", change })
    }

    return (
        <>
            {state && !state.takeover_done && (
                <Alert variant="info">
                    <Info className="h-4 w-4" />
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        {t("page.notSetUp")}
                        <Link to="/setup" className={TEXT_ACTION}>{t("page.setUp")}</Link>
                    </AlertDescription>
                </Alert>
            )}
            <Reveal open={warnings.length > 0}>
                <Rows as="div" on={warnings.join()} className="grid grid-cols-1 gap-6">
                    {warnings.map((warning) => (
                        <Alert key={warning} variant="warning">
                            <TriangleAlert className="h-4 w-4" />
                            <AlertDescription>{warning}</AlertDescription>
                        </Alert>
                    ))}
                </Rows>
            </Reveal>

            <LinesCard
                mode={mode}
                data={{ interfaces, health: uplinks, tunnels, uplinks: state?.uplinks ?? [], overview: overview.data?.lines ?? [] }}
                onAdd={() => setOpen({ what: "add" })}
                onChange={(line) => setOpen({ what: "line", id: line.id })}
                onDetails={(line) => setOpen({ what: "details", id: line.id })}
            />
            {mode === "advanced" && <OrderCard interfaces={interfaces} health={uplinks} vpnOn={tunnels.length > 0} onOrder={askOrder} />}
            <VpnSection data={data} />
            <PortsCard
                mode={mode}
                interfaces={interfaces}
                health={uplinks}
                home={overview.data?.home}
                onUseForHome={(port) => setOpen({ what: "change", change: homeChange(interfaces, port) })}
                onChange={(port: NetworkInterfaceView) => setOpen({ what: "port", id: port.id })}
            />

            {open?.what === "add" && <AddLineDialog interfaces={interfaces} mode={mode} onClose={close} />}
            {open?.what === "line" && shown && <LineDialog key={shown.id} line={shown} interfaces={interfaces} health={measured} mode={mode} onOtherJob={() => setOpen({ what: "port", id: shown.id })} onClose={close} />}
            {open?.what === "port" && shown && <PortDialog key={shown.id} port={shown} interfaces={interfaces} mode={mode} onClose={close} />}
            {shown && measured && (
                <UplinkDetailSheet
                    open={open?.what === "details"}
                    onOpenChange={(next) => !next && close()}
                    up={measured}
                    iface={shown}
                    group={uplinks.filter((u) => kindOf(u.slot) === kindOf(measured.slot))}
                    labelOf={labelOf}
                    vpn={health.data?.vpn}
                    onConfigure={() => setOpen({ what: "line", id: shown.id })}
                />
            )}
            <ChangeDialog change={open?.what === "change" ? open.change : null} onClose={close} />
        </>
    )
}
