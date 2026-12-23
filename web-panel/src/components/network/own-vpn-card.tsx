import { useTranslation } from "react-i18next"
import { Plus } from "lucide-react"
import { Reveal, Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { NasNetActions, NasNetSays } from "@/components/network/nasnet-status"
import { Section, TextAction } from "@/components/router/parts"
import { isNasNet, type VpnRow } from "@/lib/vpn-rows"
import type { NasNetVPN, VPNProfile } from "@/lib/types/network"

interface Props {
    rows: VpnRow[]
    nasnet?: NasNetVPN
    onAdd: () => void
    onChange: (vpn: VPNProfile) => void
    onSwitch: (vpn: VPNProfile, on: boolean) => void
}

/** Easy: a VPN of your own instead of the free one. */
export function OwnVpnCard({ rows, nasnet, onAdd, onChange, onSwitch }: Props) {
    const { t } = useTranslation("router")
    const own = rows.filter((r) => !isNasNet(r.profile))
    const free = rows.find((r) => isNasNet(r.profile))
    const anyOn = rows.some((r) => r.profile.enabled)
    return (
        <Section
            title={t("vpn.own")}
            lead={t(free ? "vpn.ownHint" : "vpn.ownOnly")}
            action={<Button size="sm" className="max-md:h-11" onClick={onAdd}><Plus aria-hidden />{t("vpn.add")}</Button>}
        >
            {own.length > 0 && (
                <Rows on={own.map((r) => r.profile.id).join()} className="mt-1 divide-y divide-border-subtle border-t border-border-subtle">
                    {own.map((r) => <OwnRow key={r.profile.id} row={r} onChange={() => onChange(r.profile)} onSwitch={(on) => onSwitch(r.profile, on)} />)}
                </Rows>
            )}
            <p className="mt-1 border-t border-border-subtle pt-3 text-sm text-text-secondary">{t("vpn.worksWith")} {free && t("vpn.comesBack", { name: free.profile.name })}</p>
            {/* with nothing on, the top of the page offers it */}
            <Reveal open={!free && !!nasnet && anyOn} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
                {nasnet && <>
                    <p className="min-w-0 flex-1 text-sm text-text-secondary"><span className="block font-medium text-foreground">{t("nasnet.name")}</span><NasNetSays view={nasnet} /></p>
                    <NasNetActions view={nasnet} />
                </>}
            </Reveal>
        </Section>
    )
}

function OwnRow({ row, onChange, onSwitch }: { row: VpnRow; onChange: () => void; onSwitch: (on: boolean) => void }) {
    const { t } = useTranslation("router")
    const { profile: p, state } = row
    return (
        <li className="flex min-h-[72px] flex-wrap items-center gap-x-4 gap-y-1 py-3">
            <div className="min-w-0 flex-1">
                <p className="truncate font-medium"><bdi>{p.name}</bdi></p>
                {p.unreadable
                    ? <p className="text-sm text-warning-text">{t("vpn.unreadable")}</p>
                    : <p className="truncate text-start font-mono text-xs text-text-secondary"><bdi dir="ltr">{p.config.peer.endpoint}</bdi></p>}
            </div>
            <TextAction aria-label={t("lines.changeName", { name: p.name })} onClick={onChange}>{t("lines.change")}</TextAction>
            <Swap on={state} className="text-sm text-text-secondary">{t(`vpn.is.${state}`)}</Swap>
            <Switch checked={p.enabled} disabled={!!p.unreadable && !p.enabled} aria-label={p.name} onCheckedChange={onSwitch} />
        </li>
    )
}
