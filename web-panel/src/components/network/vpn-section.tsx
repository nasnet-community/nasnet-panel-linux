import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router"
import { useTranslation } from "react-i18next"
import { Plus, TriangleAlert } from "lucide-react"
import { Loaded } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { VpnAddDialog } from "@/components/network/vpn-add-dialog"
import { deleteVPN, deleteWhat, turnOffVPN, turnOnVPN } from "@/components/network/vpn-changes"
import { VpnChecksCard } from "@/components/network/vpn-checks-card"
import { VpnDropCard } from "@/components/network/vpn-drop-card"
import { VpnHero } from "@/components/network/vpn-hero"
import { VpnList } from "@/components/network/vpn-list"
import { JoinDialog } from "@/components/network/vpn-role"
import { ChangeDialog } from "@/components/router/change-flow"
import { Section } from "@/components/router/parts"
import type { RouterData } from "@/components/router/router-frame"
import type { Change } from "@/components/router/use-armed-change"
import { lineNames } from "@/lib/line-names"
import { sizeText } from "@/lib/net-format"
import { isDomesticSlot } from "@/lib/network-labels"
import { panelSays } from "@/lib/panel-says"
import { useMode, useNetworkOverview } from "@/lib/queries"
import { useDeleteVPNProfile, useNasNetVPN, useResetVPNTraffic, useVPNProfiles, useVPNStatus } from "@/lib/queries/use-network"
import { useRouterHealth } from "@/lib/queries/use-router-health"
import { toast } from "@/lib/toast"
import { dayAtTime } from "@/lib/when"
import { mainRow, vpnRows, type VpnRow } from "@/lib/vpn-rows"
import type { VPNProfile } from "@/lib/types/network"

type Open = { what: "add" } | { what: "edit" | "join"; id: number } | { what: "change"; change: Change }

/** The VPN clients on the WAN page, where /wan#vpn lands. */
export function VpnSection({ data }: { data: RouterData }) {
    const ref = useRef<HTMLDivElement>(null)
    const { hash, key } = useLocation()
    // before that the page can be too short to scroll this far
    const { isLoading } = useVPNProfiles()
    useEffect(() => {
        if (hash === "#vpn" && !isLoading) ref.current?.scrollIntoView({ block: "start" })
    }, [hash, key, isLoading])
    return <div id="vpn" ref={ref} className="scroll-mt-6"><Clients data={data} /></div>
}

function Clients({ data: { state, interfaces, armed } }: { data: RouterData }) {
    const { t } = useTranslation("router")
    const { mode } = useMode()
    const full = mode === "advanced"
    const profiles = useVPNProfiles()
    const status = useVPNStatus()
    const health = useRouterHealth()
    const overview = useNetworkOverview()
    const nasnet = useNasNetVPN()
    const remove = useDeleteVPNProfile()
    const reset = useResetVPNTraffic()
    const confirm = useConfirm()
    const [params] = useSearchParams()
    const { hash } = useLocation()
    const navigate = useNavigate()
    const [open, setOpen] = useState<Open | null>(null)
    const close = () => setOpen(null)
    // ?add=vpn opens it once: a reload or a step back must not open it again
    const asked = params.get("add") === "vpn"
    const [answered, setAnswered] = useState(false)
    if (asked !== answered) {
        setAnswered(asked)
        if (asked) setOpen({ what: "add" })
    }
    useEffect(() => {
        if (!asked) return
        const rest = new URLSearchParams(params)
        rest.delete("add")
        // setParams would drop #vpn
        void navigate({ search: rest.toString(), hash }, { replace: true })
    }, [asked, params, hash, navigate])

    if (profiles.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />
    if (!profiles.data) return <Warning>{t("vpn.readError")} {profiles.error?.message}</Warning>

    const vpns = profiles.data
    const rows = vpnRows(vpns, { overview: overview.data, status: status.data, health: health.data })
    const strategy = status.data?.strategy ?? "order"
    const failed = (error: unknown) => void toast.error(t("line.failed"), { description: error instanceof Error ? panelSays(error.message) : undefined })

    const turn = (vpn: VPNProfile, on: boolean) => {
        const others = vpns.some((p) => p.enabled && p.id !== vpn.id)
        if (on && others && strategy === "order") return setOpen({ what: "join", id: vpn.id })
        // Easy has no word for sharing, so there one goes on in place of the others
        setOpen({ what: "change", change: (on ? turnOnVPN : turnOffVPN)(vpn, { profiles: vpns, strategy, swap: !full }) })
    }
    const askDelete = async (vpn: VPNProfile) => {
        if (vpn.enabled) return setOpen({ what: "change", change: deleteVPN(vpn, { profiles: vpns, strategy }) })
        const sure = await confirm({ title: t("vpn.delete.title", { name: vpn.name }), description: deleteWhat(vpn), confirmLabel: t("vpn.delete.action"), variant: "destructive" })
        if (sure) remove.mutate(vpn.id, { onSuccess: () => toast.success(t("vpn.delete.done", { name: vpn.name })), onError: failed })
    }
    const askReset = async ({ profile: vpn, seen }: VpnRow) => {
        const sure = await confirm({
            title: t("vpn.reset.title"),
            description: <>{t("vpn.reset.what", { name: vpn.name })}{seen?.total_since && <span className="mt-2 block tabular-nums">{t("vpn.reset.counted", { down: sizeText(seen.total_rx ?? 0), up: sizeText(seen.total_tx ?? 0), when: dayAtTime(seen.total_since) })}</span>}</>,
            confirmLabel: t("vpn.reset.go"),
            variant: "destructive",
        })
        if (sure) reset.mutate(vpn.id, { onSuccess: () => toast.success(t("vpn.reset.done", { name: vpn.name })), onError: failed })
    }

    const chosen = open && "id" in open ? vpns.find((p) => p.id === open.id) : undefined
    const domestic = state?.uplinks?.some((u) => isDomesticSlot(u.slot)) ? lineNames(state, "domestic") : null
    const drop = <VpnDropCard wide={!full} many={vpns.filter((p) => p.enabled).length > 1} line={domestic} drop={overview.data?.last_vpn_drop} />
    return (
        <Loaded ready className="space-y-6">
            {status.isError && !status.data && <Warning>{t("vpn.statusError")} {status.error?.message}</Warning>}
            <Section
                title={t("vpn.section")}
                lead={t("vpn.lead")}
                action={<Button variant="outline" size="sm" className="max-md:size-11" onClick={() => setOpen({ what: "add" })}><Plus aria-hidden /><span className="max-md:sr-only">{t("vpn.add")}</span></Button>}
            >
                <div className="-mx-4 mt-2 md:-mx-6">
                    <VpnHero data={{ rows, interfaces, status: status.data, health: health.data, overview: overview.data, nasnet: nasnet.data }} mode={mode} onTurnOn={(vpn) => turn(vpn, true)} />
                </div>
                <VpnList
                    rows={rows}
                    nasnet={nasnet.data}
                    status={status.data}
                    mode={mode}
                    armed={armed}
                    onEdit={(vpn) => setOpen({ what: "edit", id: vpn.id })}
                    onReset={(row) => void askReset(row)}
                    onDelete={(vpn) => void askDelete(vpn)}
                    onSwitch={turn}
                />
                {!full && <p className="border-t border-border-subtle pt-3 text-sm text-text-secondary">{t("vpn.worksWith")}</p>}
            </Section>
            {full ? <div className="grid gap-6 lg:grid-cols-2"><VpnChecksCard main={mainRow(rows)} />{drop}</div> : drop}

            <VpnAddDialog open={open?.what === "add"} onOpenChange={(next) => !next && close()} mode={mode} />
            <VpnAddDialog
                key={chosen?.id ?? "none"}
                open={open?.what === "edit" && !!chosen}
                onOpenChange={(next) => !next && close()}
                profile={chosen}
                mode={mode}
                nasnet={nasnet.data}
            />
            {open?.what === "join" && chosen && <JoinDialog vpn={chosen} profiles={vpns} onClose={close} />}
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
