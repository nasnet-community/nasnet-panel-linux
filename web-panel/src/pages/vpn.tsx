import { useEffect, useState } from "react"
import { useSearchParams } from "react-router"
import { useTranslation } from "react-i18next"
import { TriangleAlert } from "lucide-react"
import { Loaded } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { OwnVpnCard } from "@/components/network/own-vpn-card"
import { VpnAddDialog } from "@/components/network/vpn-add-dialog"
import { turnOffVPN, turnOnVPN } from "@/components/network/vpn-changes"
import { VpnChecksCard } from "@/components/network/vpn-checks-card"
import { VpnDropCard } from "@/components/network/vpn-drop-card"
import { VpnHero } from "@/components/network/vpn-hero"
import { VpnListCard } from "@/components/network/vpn-list-card"
import { ChangeDialog } from "@/components/router/change-flow"
import { RouterFrame, type RouterData } from "@/components/router/router-frame"
import type { Change } from "@/components/router/use-armed-change"
import { lineNames } from "@/lib/line-names"
import { isDomesticSlot } from "@/lib/network-labels"
import { useMode, useNetworkOverview } from "@/lib/queries"
import { useNasNetVPN, useVPNProfiles, useVPNStatus } from "@/lib/queries/use-network"
import { useRouterHealth } from "@/lib/queries/use-router-health"
import { mainRow, vpnRows } from "@/lib/vpn-rows"
import type { VPNProfile } from "@/lib/types/network"

export default function VPNPage() {
    const { t } = useTranslation("layout")
    return (
        <RouterFrame title={t("nav.vpn")}>
            {(data) => <Tunnels data={data} />}
        </RouterFrame>
    )
}

type Open = { what: "add" } | { what: "edit"; id: number } | { what: "change"; change: Change }

function Tunnels({ data: { state, interfaces, armed } }: { data: RouterData }) {
    const { t } = useTranslation("router")
    const { mode } = useMode()
    const full = mode === "advanced"
    const profiles = useVPNProfiles()
    const status = useVPNStatus()
    const health = useRouterHealth()
    const overview = useNetworkOverview()
    const nasnet = useNasNetVPN()
    const [params, setParams] = useSearchParams()
    const [open, setOpen] = useState<Open | null>(null)
    const close = () => setOpen(null)
    // /vpn?add=1 opens it once: a reload or a step back must not open it again
    const asked = params.has("add")
    const [answered, setAnswered] = useState(false)
    if (asked !== answered) {
        setAnswered(asked)
        if (asked) setOpen({ what: "add" })
    }
    useEffect(() => {
        if (!asked) return
        setParams((p) => {
            const rest = new URLSearchParams(p)
            rest.delete("add")
            return rest
        }, { replace: true })
    }, [asked, setParams])

    if (profiles.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />
    if (!profiles.data) return <Warning>{t("vpn.readError")} {profiles.error?.message}</Warning>

    const vpns = profiles.data
    const rows = vpnRows(vpns, { overview: overview.data, status: status.data, health: health.data })
    const pool = { profiles: vpns, strategy: status.data?.strategy ?? "order", swap: !full } as const
    const turn = (vpn: VPNProfile, on: boolean) => setOpen({ what: "change", change: on ? turnOnVPN(vpn, pool) : turnOffVPN(vpn, pool) })
    const add = () => setOpen({ what: "add" })
    const edit = (vpn: VPNProfile) => setOpen({ what: "edit", id: vpn.id })
    const editing = open?.what === "edit" ? vpns.find((p) => p.id === open.id) : undefined
    const domestic = state?.uplinks?.some((u) => isDomesticSlot(u.slot)) ? lineNames(state, "domestic") : null
    const drop = <VpnDropCard many={rows.filter((r) => r.profile.enabled).length > 1} line={domestic} drop={overview.data?.last_vpn_drop} />
    return (
        <Loaded ready className="space-y-6">
            {status.isError && !status.data && <Warning>{t("vpn.statusError")} {status.error?.message}</Warning>}
            <VpnHero data={{ rows, interfaces, status: status.data, health: health.data, overview: overview.data, nasnet: nasnet.data }} mode={mode} onTurnOn={(vpn) => turn(vpn, true)} />
            {full && <VpnListCard rows={rows} nasnet={nasnet.data} status={status.data} armed={armed} onAdd={add} onChange={edit} onSwitch={turn} />}
            <div className="grid gap-6 lg:grid-cols-2">
                {full ? <VpnChecksCard main={mainRow(rows)} /> : <OwnVpnCard rows={rows} nasnet={nasnet.data} onAdd={add} onChange={edit} onSwitch={turn} />}
                {drop}
            </div>

            <VpnAddDialog open={open?.what === "add"} onOpenChange={(next) => !next && close()} mode={mode} />
            <VpnAddDialog
                key={editing?.id ?? "none"}
                open={!!editing}
                onOpenChange={(next) => !next && close()}
                profile={editing}
                mode={mode}
                nasnet={nasnet.data}
                onTurnOff={editing && (() => turn(editing, false))}
            />
            <ChangeDialog change={open?.what === "change" ? open.change : null} onClose={close} />
        </Loaded>
    )
}

function Warning({ children }: { children: React.ReactNode }) {
    return (
        <Alert variant="warning">
            <TriangleAlert className="h-4 w-4" />
            <AlertDescription>{children}</AlertDescription>
        </Alert>
    )
}
