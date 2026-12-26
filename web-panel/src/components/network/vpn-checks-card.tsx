import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Rows, Swap } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { ConnectionChecksDialog } from "@/components/router/connection-checks-dialog"
import { Section, TextAction } from "@/components/router/parts"
import { flattenSettings } from "@/lib/domain/setting"
import { panelSays } from "@/lib/panel-says"
import { useSaveSettings, useSettings } from "@/lib/queries/use-settings"
import { CHECK_PRESETS, groupLossKey, readShared, sameTarget, wholeNumber } from "@/lib/router-checks"
import { toast } from "@/lib/toast"
import type { VpnRow } from "@/lib/vpn-rows"

// every foreign slot shares one list, and the VPNs are tested with that one
const SLOT = "secondary"

/** What each VPN is tested against and when it counts as slow. */
export function VpnChecksCard({ main }: { main?: VpnRow }) {
    const { t } = useTranslation("router")
    const settings = useSettings()
    const save = useSaveSettings()
    const [open, setOpen] = useState(false)
    const [typed, setTyped] = useState<string | null>(null)
    const values = flattenSettings(settings.data)
    const { active, loss } = readShared(SLOT, (key) => values[key])
    const answers = main?.health?.targets ?? []
    const wrong = typed !== null && !wholeNumber(typed, 1, 100)

    const keep = () => {
        if (typed === null || wrong) return
        if (typed.trim() === loss) return setTyped(null)
        save.mutate({ [groupLossKey(SLOT)]: typed.trim() }, {
            onSuccess: () => { setTyped(null); toast.success(t("vpn.checks.lossSaved", { pct: typed.trim() })) },
            onError: (error) => toast.error(t("line.failed"), { description: panelSays(error.message) }),
        })
    }

    return (
        <Section
            title={t("vpn.checks.title")}
            lead={<>{t("vpn.checks.lead", { seconds: 5 })} {main && answers.length > 0 && t("vpn.checks.times", { name: main.profile.name })}</>}
            action={<TextAction aria-label={t("lines.changeName", { name: t("vpn.checks.title") })} disabled={!settings.data} onClick={() => setOpen(true)}>{t("lines.change")}</TextAction>}
        >
            <Rows on={active.map((target) => target.address).join()} className="mt-1 divide-y divide-border-subtle border-y border-border-subtle">
                {active.map((target) => {
                    const last = answers.find((a) => a.address === target.address)
                    const name = target.label || CHECK_PRESETS.foreign.find((p) => sameTarget(p, target))?.label
                    return (
                        <li key={target.address} className="flex min-h-[38px] items-center gap-2 py-1.5 text-sm">
                            <span className="min-w-0 flex-1 truncate"><bdi className="font-mono text-xs" dir="ltr">{target.address}</bdi>{name && <span className="text-xs text-text-secondary">{t("lines.comma")}<bdi>{name}</bdi></span>}</span>
                            <span className="shrink-0 tabular-nums">{last && (last.ok ? <bdi dir="ltr">{t("lines.ms", { ms: Math.round(last.rtt_ms) })}</bdi> : t("lines.noAnswer"))}</span>
                        </li>
                    )
                })}
            </Rows>
            <form noValidate className="pt-3" onSubmit={(e) => { e.preventDefault(); keep() }}>
                <label className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1">{t("vpn.checks.loss")}</span>
                    <Input
                        dir="ltr"
                        inputMode="numeric"
                        className="h-9 w-16 text-end tabular-nums max-md:h-11"
                        aria-invalid={wrong ? true : undefined}
                        aria-describedby="vpn-loss-says"
                        disabled={!settings.data || save.isPending}
                        value={typed ?? loss}
                        onChange={(e) => setTyped(e.target.value)}
                        onBlur={keep}
                    />
                    <span className="w-4 text-text-secondary">%</span>
                </label>
                <Swap as="div" fit on={wrong}>{wrong
                    ? <p id="vpn-loss-says" role="alert" className="mt-2 text-sm text-destructive-text">{t("line.lossError")}</p>
                    : <p id="vpn-loss-says" className="mt-2 text-sm text-text-secondary">{t("vpn.checks.slow")}</p>}</Swap>
            </form>
            <ConnectionChecksDialog open={open} onOpenChange={setOpen} slot={SLOT} lineLabel="" everyVpn />
        </Section>
    )
}
