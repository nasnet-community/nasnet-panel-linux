import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { CopyableText } from "@/components/ui/copyable-text"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ChangeFlow } from "@/components/router/change-flow"
import { roleChange } from "@/components/router/line-changes"
import { Field, Segment } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { attachmentLabel, groupAddresses } from "@/lib/network-labels"
import { caveats, choiceValue, ROLE_CHOICES, slotHolder } from "@/lib/router-ports"
import { hasSpeed, speedLabel } from "@/lib/uplink-detail"
import { useSetInterfaceLabel } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import type { PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView } from "@/lib/types/network"

interface Props {
    port: NetworkInterfaceView
    interfaces: NetworkInterfaceView[]
    mode: PanelMode
    onClose: () => void
}

/** What a port is for. Advanced has every job, the name and what the card is. */
export function PortDialog({ port, interfaces, mode, onClose }: Props) {
    const { t, i18n } = useTranslation("router")
    const full = mode === "advanced"
    const setLabel = useSetInterfaceLabel()
    const now = choiceValue(port)
    const [picked, setPicked] = useState(now)
    const [name, setName] = useState(port.label)
    const [change, setChange] = useState<Change | null>(null)
    const choice = ROLE_CHOICES.find((c) => c.value === picked)
    const notes = caveats(port, interfaces)
    const { primary, extra } = groupAddresses(port.addrs)

    const home = interfaces.some((i) => i.role === "lan" && i.id !== port.id) ? "lan_member" : "lan"
    const isHome = picked === "lan" || picked === "lan_member"

    const save = async () => {
        const renamed = name.trim() !== port.label
        if (renamed) {
            try {
                await setLabel.mutateAsync({ key: port.key, label: name.trim() })
                toast.success(t("devices.nameSaved"))
            } catch (error) {
                toast.error(t("devices.nameFailed"), { description: error instanceof Error ? error.message : undefined })
                return
            }
        }
        if (choice && picked !== now) setChange(roleChange(interfaces, port, choice))
        else onClose()
    }

    const facts: [string, React.ReactNode][] = full ? [
        [t("ports.card"), [attachmentLabel(port.source), port.driver].filter(Boolean).join(", ")],
        [t("ports.speed"), hasSpeed(port.speed_mbit) ? speedLabel(port.speed_mbit) : t("ports.noSpeed")],
        ["MAC", port.perm_mac ? <CopyableText key="mac" text={port.perm_mac} className="font-mono text-xs" /> : t("ports.noMac")],
        [t("line.address"), primary
            ? <span key="addr" className="grid gap-1">{[primary, ...extra].map((a) => <CopyableText key={a} text={a} className="font-mono text-xs" />)}</span>
            : t("lines.noAddress")],
    ] : []

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void save() }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t("ports.changeTitle", { port: port.if_name })}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t(port.present ? "ports.changeLead" : "ports.goneLead")}</DialogDescription>
                        </DialogHeader>
                        {full && (
                            <Field label={t("line.name")}>
                                {(c) => <Input {...c} className="h-11" maxLength={63} placeholder={port.if_name} value={name} onChange={(e) => setName(e.target.value)} />}
                            </Field>
                        )}
                        {full ? (
                            <Field label={t("ports.usedFor")} hint={choice?.note}>
                                {(c) => (
                                    <Select dir={i18n.dir()} value={picked} onValueChange={setPicked} disabled={!port.present}>
                                        <SelectTrigger className="h-11! w-full" {...c}><SelectValue>{choice?.label}</SelectValue></SelectTrigger>
                                        <SelectContent>
                                            {ROLE_CHOICES.map((o) => {
                                                const holder = o.slot ? slotHolder(interfaces, o.slot, port.key) : null
                                                return (
                                                    <SelectItem key={o.value} value={o.value} disabled={!!holder} className="max-md:min-h-11">
                                                        {holder ? t("ports.heldBy", { label: o.label, holder }) : o.label}
                                                    </SelectItem>
                                                )
                                            })}
                                        </SelectContent>
                                    </Select>
                                )}
                            </Field>
                        ) : (
                            <div className="space-y-1.5">
                                <p className="text-sm font-semibold">{t("ports.usedFor")}</p>
                                <Segment
                                    size="lg"
                                    label={t("ports.usedFor")}
                                    value={isHome ? "home" : "unassigned"}
                                    options={[{ value: "home", label: t("ports.home") }, { value: "unassigned", label: t("roles.unassigned") }]}
                                    onChange={(v) => setPicked(v === "unassigned" ? v : port.role === "lan" || port.role === "lan_member" ? now : home)}
                                />
                                <p className="text-sm text-text-secondary">{t(isHome ? "ports.homeHint" : "ports.unusedHint")}</p>
                            </div>
                        )}
                        {facts.length > 0 && (
                            <dl className="divide-y divide-border-subtle border-y border-border-subtle text-sm">
                                {facts.map(([label, value]) => (
                                    <div key={label} className="grid grid-cols-[112px_minmax(0,1fr)] gap-3 py-2.5">
                                        <dt className="text-text-secondary">{label}</dt>
                                        <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                        {full && notes.length > 0 && (
                            <ul className="space-y-2 text-sm">
                                {notes.map((note) => <li key={note} className="flex gap-2.5"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-text" />{note}</li>)}
                            </ul>
                        )}
                        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                            <Button type="submit" loading={setLabel.isPending}>{t("line.save")}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}
