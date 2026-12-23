import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { HomeNetworkDialog } from "@/components/network/home-network-dialog"
import { Section, TextAction } from "@/components/router/parts"
import type { PanelMode } from "@/lib/types/setup"
import type { LANView } from "@/lib/types/network"

interface Props {
    lan: LANView
    mode: PanelMode
    /** The line the panel stays open on. */
    line: string
}

/** This router's own address at home and what it hands out. */
export function HomeNetworkCard({ lan, mode, line }: Props) {
    const { t } = useTranslation("router")
    const [open, setOpen] = useState(false)
    const full = mode === "advanced"
    const mono = <span className="font-mono text-sm" dir="ltr" />
    const rows: [string, React.ReactNode][] = [
        [t("lan.thisRouter"), <span key="a" className="font-mono text-sm" dir="ltr">{full ? lan.cidr : lan.cidr.split("/")[0]}</span>],
        [t("lan.devicesGet"), lan.dhcp_range_low && lan.dhcp_range_high
            ? <Trans key="r" t={t} i18nKey="lan.range" values={{ low: lan.dhcp_range_low, high: lan.dhcp_range_high }} components={{ a: mono, b: mono }} />
            : t("lan.rangeAuto")],
    ]
    if (full) {
        rows.push([t("lan.lease"), t("lan.hours", { count: lan.lease_hours })])
        rows.push([t("lan.closed"), t(lan.input_firewall ? "lan.closedOn" : "lan.closedOff")])
    }
    return (
        <Section
            title={t("lan.title")}
            action={!lan.enabled && <Button size="sm" className="max-md:h-11" onClick={() => setOpen(true)}>{t("lan.turnOn")}</Button>}
        >
            {lan.enabled
                ? (
                    <dl className="divide-y divide-border-subtle">
                        {rows.map(([label, value]) => (
                            <div key={label} className="grid min-h-[50px] grid-cols-[84px_minmax(0,1fr)_auto] items-center gap-4 text-sm">
                                <dt className="text-text-secondary">{label}</dt>
                                <dd className="[overflow-wrap:anywhere]">{value}</dd>
                                <dd><TextAction aria-label={t("lines.changeName", { name: label })} onClick={() => setOpen(true)}>{t("lines.change")}</TextAction></dd>
                            </div>
                        ))}
                    </dl>
                )
                : <p className="pb-1 text-sm text-text-secondary">{t("lan.off")}</p>}
            {open && <HomeNetworkDialog lan={lan} mode={mode} line={line} onClose={() => setOpen(false)} />}
        </Section>
    )
}
