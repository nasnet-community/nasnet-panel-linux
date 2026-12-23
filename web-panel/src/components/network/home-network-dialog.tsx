import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TriangleAlert } from "lucide-react"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { ChangeFlow } from "@/components/router/change-flow"
import { Field } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import i18n from "@/i18n"
import { updateLAN } from "@/lib/api/network"
import { homeDraft, homeErrors, moveHome, sameHome, type HomeDraft } from "@/lib/home-network"
import type { PanelMode } from "@/lib/types/setup"
import type { LANView } from "@/lib/types/network"

interface Props {
    lan: LANView
    mode: PanelMode
    line: string
    onClose: () => void
}

const host = (cidr: string) => cidr.split("/")[0]

export function HomeNetworkDialog({ lan, mode, line, onClose }: Props) {
    const { t } = useTranslation("router")
    const full = mode === "advanced"
    const [stored] = useState(() => homeDraft(lan))
    // It opens to turn it on when there is none yet.
    const [draft, setDraft] = useState<HomeDraft>(() => ({ ...stored, enabled: true }))
    // The range follows the address from here, so half-typed ones don't matter.
    const [base, setBase] = useState(draft)
    const [errors, setErrors] = useState<Record<string, string>>({})
    const [change, setChange] = useState<Change | null>(null)
    const [address, prefix = "24"] = draft.cidr.split("/")
    const noService = draft.enabled && !lan.resolver_ready

    const patch = (next: HomeDraft) => {
        setDraft(next)
        setErrors({})
    }

    const setAddress = (cidr: string) => {
        const { dhcp_range_low, dhcp_range_high } = moveHome(base, cidr)
        patch({ ...draft, cidr, dhcp_range_low, dhcp_range_high })
    }
    const setRange = (range: Partial<HomeDraft>) => {
        patch({ ...draft, ...range })
        setBase({ ...draft, ...range })
    }

    const save = () => {
        const clean = { ...draft, cidr: draft.cidr.trim(), dhcp_range_low: draft.dhcp_range_low.trim(), dhcp_range_high: draft.dhcp_range_high.trim() }
        const wrong = homeErrors(clean)
        setErrors(wrong)
        if (Object.keys(wrong).length > 0) return
        if (sameHome(stored, clean)) onClose()
        else setChange(homeChange(stored, clean))
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save() }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t(stored.enabled ? "lan.changeTitle" : "lan.onTitle")}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t("lan.changeLead")}</DialogDescription>
                        </DialogHeader>
                        {full && (
                            <Toggle label={t("lan.serve")} hint={t("lan.serveHint")} checked={draft.enabled} onChange={(enabled) => patch({ ...draft, enabled })} />
                        )}
                        <Reveal open={noService}><p role="alert" className="flex gap-2.5 text-sm"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-text" />{t("lan.noService")}</p></Reveal>
                        <Reveal open={draft.enabled} className="grid grid-cols-1 gap-5">
                            <div className={full ? "grid grid-cols-[minmax(0,1fr)_88px] items-start gap-3" : undefined}>
                                <Field label={t("lan.address")} hint={full ? undefined : t("lan.addressHint")} error={errors.address}>
                                    {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className="h-11 font-mono" placeholder="10.77.0.1" value={address} onChange={(e) => setAddress(`${e.target.value}/${prefix}`)} />}
                                </Field>
                                {full && (
                                    <Field label={t("line.prefix")}>
                                        {(c) => <Input {...c} dir="ltr" inputMode="numeric" className="h-11 font-mono" value={prefix} onChange={(e) => setAddress(`${address}/${e.target.value.replace(/\D/g, "").slice(0, 2)}`)} />}
                                    </Field>
                                )}
                            </div>
                            <div className="space-y-1.5">
                                <div className="grid items-start gap-3 min-[440px]:grid-cols-2">
                                    <Field label={t("lan.from")} error={errors.low}>
                                        {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className="h-11 font-mono" value={draft.dhcp_range_low} onChange={(e) => setRange({ dhcp_range_low: e.target.value })} />}
                                    </Field>
                                    <Field label={t("lan.to")} error={errors.high}>
                                        {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className="h-11 font-mono" value={draft.dhcp_range_high} onChange={(e) => setRange({ dhcp_range_high: e.target.value })} />}
                                    </Field>
                                </div>
                                <p className="text-sm text-text-secondary">{t("lan.rangeHint")}</p>
                            </div>
                            {full && (
                                <Field label={t("lan.leaseFor")} hint={t("lan.leaseHint")} error={errors.lease} className="max-w-56">
                                    {(c) => <Input {...c} dir="ltr" inputMode="numeric" className="h-11 font-mono" value={draft.lease_hours ? String(draft.lease_hours) : ""} onChange={(e) => patch({ ...draft, lease_hours: Number(e.target.value.replace(/\D/g, "")) })} />}
                                </Field>
                            )}
                        </Reveal>
                        {full && (
                            <Toggle label={t("lan.closed")} hint={t("lan.closedHint", { line })} checked={draft.input_firewall} onChange={(input_firewall) => patch({ ...draft, input_firewall })} />
                        )}
                        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                            <Button type="submit" disabled={noService}>{t(stored.enabled ? "line.save" : "lan.turnOn")}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (on: boolean) => void }) {
    return (
        <label className="flex items-start justify-between gap-4">
            <span>
                <span className="block text-sm font-semibold">{label}</span>
                <span className="mt-0.5 block text-sm text-text-secondary">{hint}</span>
            </span>
            <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
        </label>
    )
}

function homeChange(before: HomeDraft, after: HomeDraft): Change {
    const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:${key}`, values)
    const moves = host(before.cidr) !== host(after.cidr)
    const here = new URL(window.location.href)
    // only when this page came from the address that goes away
    const newOrigin = moves && here.hostname === host(before.cidr)
        ? `${here.protocol}//${host(after.cidr)}${here.port && `:${here.port}`}`
        : undefined
    const row = (label: string, from: string, to: string) => (from === to ? [] : [{ label, from, to }])
    const range = (d: HomeDraft) => t("lan.rangeText", { low: d.dhcp_range_low, high: d.dhcp_range_high })
    const closed = (d: HomeDraft) => t(d.input_firewall ? "lan.closedOn" : "lan.closedOff")
    const turns = before.enabled !== after.enabled
    return {
        title: t(!turns ? "lan.saveTitle" : after.enabled ? "lan.turnOnTitle" : "lan.turnOffTitle"),
        what: t(turns && !after.enabled ? "lan.turnOffWhat" : moves && before.enabled ? "lan.moveWhat" : "lan.saveWhat"),
        back: t("lan.back"),
        changes: turns ? undefined : [
            ...row(t("lan.address"), before.cidr, after.cidr),
            ...row(t("lan.devicesGet"), range(before), range(after)),
            ...row(t("lan.lease"), t("lan.hours", { count: before.lease_hours }), t("lan.hours", { count: after.lease_hours })),
            ...row(t("lan.closed"), closed(before), closed(after)),
        ],
        go: t(!turns ? "line.save" : after.enabled ? "lan.turnOn" : "lan.turnOff"),
        removes: turns && !after.enabled,
        // the one that can lock somebody out for good
        notes: after.input_firewall && !before.input_firewall ? [{ rule: "FIREWALL", level: "confirm", message: "" }] : undefined,
        steps: [async () => {
            const res = await updateLAN(after)
            if (!res.success || !res.data) throw new Error(res.error || t("change.noAnswer"))
            return res.data
        }],
        newOrigin,
        done: t(!turns ? "lan.saved" : after.enabled ? "lan.isOn" : "lan.isOff"),
    }
}
