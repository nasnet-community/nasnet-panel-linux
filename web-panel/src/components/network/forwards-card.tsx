import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Plus, TriangleAlert } from "lucide-react"
import { Late, Rows } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ForwardDialog } from "@/components/network/forward-dialog"
import { useAskExposure } from "@/components/network/use-ask-exposure"
import { ruleText } from "@/components/router/change-flow"
import { Section, TextAction } from "@/components/router/parts"
import { needsConfirm, verdictsFromError } from "@/lib/api/network"
import { deviceName } from "@/lib/network-labels"
import { linesOf, portTitle } from "@/lib/router-ports"
import { useLANDevices, usePortForwards, useSavePortForward } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import type { PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView, PortForward } from "@/lib/types/network"

interface Props {
    interfaces: NetworkInterfaceView[]
    mode: PanelMode
    /** Where the home network is, for the examples. */
    home?: string
}

/** Ways in from the internet to one device at home. */
export function ForwardsCard({ interfaces, mode, home }: Props) {
    const { t } = useTranslation("router")
    const full = mode === "advanced"
    const rows = usePortForwards()
    const devices = useLANDevices()
    const save = useSavePortForward()
    const ask = useAskExposure()
    const [open, setOpen] = useState<PortForward | "new" | null>(null)

    const known = devices.data?.devices ?? []
    const target = (pf: PortForward) => {
        const device = known.find((d) => d.ips.includes(pf.to_addr))
        return device && (device.label || device.hostname) ? deviceName(device).name : null
    }
    const lines = [...linesOf(interfaces, "domestic"), ...linesOf(interfaces, "foreign")]
    const over = (key: string) => {
        const line = lines.find((l) => l.key === key)
        return key === "" ? t("forwards.everyLine") : line ? portTitle(line) : t("forwards.goneLine")
    }

    const turn = async (pf: PortForward, enabled: boolean, confirmed = false) => {
        try {
            await save.mutateAsync({ ...pf, enabled, confirmed })
            toast.success(t(enabled ? "forwards.turnedOn" : "forwards.turnedOff", { port: pf.dport }))
        } catch (error) {
            const verdicts = verdictsFromError(error)
            if (!confirmed && needsConfirm(error)) {
                if (await ask(verdicts)) await turn(pf, enabled, true)
                return
            }
            toast.error(t("line.failed"), { description: verdicts.map(ruleText).join(" ") || (error instanceof Error ? error.message : undefined) })
        }
    }

    const list = rows.data ?? []
    return (
        <Section
            title={t("forwards.title")}
            lead={t("forwards.lead")}
            action={<Button size="sm" className="max-md:h-11" onClick={() => setOpen("new")}><Plus aria-hidden />{t("forwards.add")}</Button>}
        >
            {rows.isLoading && <Late><Skeleton className="h-24 w-full" /></Late>}
            {rows.isError && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>{t("forwards.readError")} {rows.error?.message}</AlertDescription>
                </Alert>
            )}
            {rows.data && list.length === 0 && <p className="border-t border-border-subtle pt-4 text-sm text-text-secondary">{t("forwards.none")}</p>}
            {list.length > 0 && (
                <Rows on={list.map((pf) => pf.id).join()} className="divide-y divide-border-subtle border-t border-border-subtle">
                    {list.map((pf) => {
                        const name = target(pf)
                        const more = [pf.comment, full && [pf.proto.toUpperCase(), over(pf.uplink_key)].join(t("lines.comma"))].filter(Boolean)
                        return (
                            <li key={pf.id} className="flex min-h-16 items-center gap-4 py-2.5">
                                <div className="min-w-0 flex-1">
                                    <p className="font-medium [overflow-wrap:anywhere]">
                                        <Trans
                                            t={t}
                                            i18nKey={pf.proto === "udp" && !full ? "forwards.rowUdp" : "forwards.row"}
                                            values={{ port: pf.dport, to: name ?? pf.to_addr }}
                                            components={{ d: <bdi className={name ? undefined : "font-mono text-sm"} /> }}
                                        />
                                    </p>
                                    {more.map((line) => <p key={String(line)} className="truncate text-sm text-text-secondary"><bdi>{line}</bdi></p>)}
                                    {full && <p className="font-mono text-xs text-text-secondary"><bdi dir="ltr">{pf.to_addr}:{pf.to_port}</bdi></p>}
                                </div>
                                <TextAction aria-label={t("forwards.changePort", { port: pf.dport })} onClick={() => setOpen(pf)}>{t("lines.change")}</TextAction>
                                <Switch
                                    checked={pf.enabled}
                                    disabled={save.isPending}
                                    aria-label={t("forwards.port", { port: pf.dport })}
                                    onCheckedChange={(on) => void turn(pf, on)}
                                />
                            </li>
                        )
                    })}
                </Rows>
            )}
            {open && (
                <ForwardDialog
                    forward={open === "new" ? null : open}
                    all={list}
                    devices={known.filter((d) => !d.guest)}
                    lines={lines}
                    mode={mode}
                    example={home?.split("/")[0].replace(/\d+$/, "20") ?? "10.77.0.20"}
                    onClose={() => setOpen(null)}
                />
            )}
        </Section>
    )
}
