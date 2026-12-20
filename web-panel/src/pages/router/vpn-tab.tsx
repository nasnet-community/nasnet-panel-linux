import { useState } from "react"
import { toast } from "@/lib/toast"
import { useTranslation } from "react-i18next"
import { ShieldAlert, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { VpnPool } from "@/components/network/vpn-pool"
import {
    useDisableVPNProfile,
    useEnableVPNProfile,
    useVPNProfiles,
    useVPNStatus,
} from "@/lib/queries/use-network"
import { useRouterHealth } from "@/lib/queries/use-router-health"
import { verdictsFromError } from "@/lib/api/network"
import type { Verdict } from "@/lib/types/network"

interface Props {
    /** A change is already armed, so a second one must wait for it. */
    armed: boolean
    onApplied: () => void
}

export function VpnTab({ armed, onApplied }: Props) {
    const { t } = useTranslation("router")
    const profiles = useVPNProfiles()
    const status = useVPNStatus()
    const health = useRouterHealth()
    const enable = useEnableVPNProfile()
    const disable = useDisableVPNProfile()
    const [verdicts, setVerdicts] = useState<Verdict[]>([])

    async function run(fn: () => Promise<{ verdicts?: Verdict[] } | unknown>, done: string) {
        setVerdicts([])
        try {
            const res = await fn()
            // Warnings arrive with a 200; the error path never sees them.
            const ok = res as { verdicts?: Verdict[] } | undefined
            setVerdicts(ok?.verdicts ?? [])
            toast.success(done)
            onApplied()
        } catch (err) {
            // Verdicts render as alerts; anything else would vanish silently.
            const vs = verdictsFromError(err)
            setVerdicts(vs)
            if (vs.length === 0) {
                toast.error(err instanceof Error ? err.message : t("vpnTab.applyFailed"))
            }
        }
    }

    function name(id: number): string {
        return profiles.data?.find((p) => p.id === id)?.name ?? t("vpnTab.theVpn")
    }

    const st = status.data
    const tunnels = st?.tunnels ?? []
    // Unread status is not an empty pool: claiming either way would be a guess.
    const known = !status.isLoading && !status.isError && !!st
    const on = tunnels.length > 0
    const connected = tunnels.some((tn) => tn.connected)
    // A dead uplink and a dead pool look the same from the tunnel's side.
    const uplinksDown = (st?.uplinks?.length ?? 0) > 0 && !st?.uplinks.some((u) => u.up)

    return (
        <div className="space-y-4">
            {/* The kill switch is not a setting, so it is stated rather than
                offered — and what it is doing right now differs by state. */}
            {known && !on ? (
                <Alert variant="warning">
                    <ShieldAlert className="h-4 w-4" />
                    <AlertDescription>
                        {t("vpnTab.noVpn")}
                    </AlertDescription>
                </Alert>
            ) : (
                known &&
                !connected && (
                    <Alert variant="warning">
                        <TriangleAlert className="h-4 w-4" />
                        <AlertDescription>
                            {uplinksDown
                                ? t("vpnTab.uplinksDown")
                                : t("vpnTab.noneAnswering")}
                        </AlertDescription>
                    </Alert>
                )
            )}

            {profiles.isError && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        {t("vpnTab.profilesError")} {profiles.error?.message}
                    </AlertDescription>
                </Alert>
            )}

            {status.isError && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        {t("vpnTab.statusError")} {status.error?.message}
                    </AlertDescription>
                </Alert>
            )}

            {verdicts.map((v) => (
                <Alert key={v.rule + v.message} variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        <span className="text-text-tertiary font-mono text-xs">{v.rule}</span>{" "}
                        {v.message}
                    </AlertDescription>
                </Alert>
            ))}

            <VpnPool
                profiles={profiles.data}
                loading={profiles.isLoading}
                tunnels={tunnels}
                health={health.data?.vpn?.tunnels ?? []}
                poolLossPct={health.data?.vpn?.loss_pct}
                poolRTTms={health.data?.vpn?.median_rtt_ms}
                uplinks={st?.uplinks ?? []}
                strategy={st?.strategy ?? "spread"}
                carrier={st?.carrier}
                armed={armed}
                busy={enable.isPending || disable.isPending}
                onEnable={(id) =>
                    void run(() => enable.mutateAsync(id), t("vpnTab.added", { name: name(id) }))
                }
                onDisable={(id) =>
                    void run(() => disable.mutateAsync(id), t("vpnTab.removed", { name: name(id) }))
                }
            />
        </div>
    )
}
