import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { AddressFields } from "@/components/router/address-fields"
import { ChangeFlow } from "@/components/router/change-flow"
import { ConnectionChecksDialog } from "@/components/router/connection-checks-dialog"
import { checkErrors, checksToSave, LineChecks, readChecks, type ChecksDraft } from "@/components/router/line-checks"
import { lineChange, removeLine } from "@/components/router/line-changes"
import { Field, TextAction } from "@/components/router/parts"
import { PortSelect } from "@/components/router/port-select"
import type { Change } from "@/components/router/use-armed-change"
import { flattenSettings } from "@/lib/domain/setting"
import { groupAddresses } from "@/lib/network-labels"
import { isCellular, isRadio, kindOf, linesOf, portTitle, unusedPorts } from "@/lib/router-ports"
import { normalizeWAN, savedWAN, validateWAN } from "@/lib/wan-config"
import { useSetInterfaceLabel } from "@/lib/queries/use-network"
import { useSaveSettings, useSettings } from "@/lib/queries/use-settings"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { PanelMode } from "@/lib/types/setup"
import type { UplinkHealth } from "@/lib/types/health"
import type { NetworkInterfaceView, WANConfig } from "@/lib/types/network"

interface Props {
    line: NetworkInterfaceView
    interfaces: NetworkInterfaceView[]
    health?: UplinkHealth
    mode: PanelMode
    /** Opens every job this port can have. */
    onOtherJob: () => void
    onClose: () => void
}

const clean = (errors: Record<string, string>) => Object.keys(errors).length === 0

/** Everything about one line. Easy shows less of it, and leaves the rest as it is. */
export function LineDialog({ line, interfaces, health, mode, onOtherJob, onClose }: Props) {
    const { t, i18n } = useTranslation("router")
    const full = mode === "advanced"
    const domestic = kindOf(line.slot) === "domestic"
    const settings = useSettings()
    const saveSettings = useSaveSettings()
    const setLabel = useSetInterfaceLabel()
    // Fixed on open: the network moves underneath while somebody types.
    const [saved] = useState(() => savedWAN(line, line.slot))
    const [draft, setDraft] = useState<WANConfig>(saved)
    const [name, setName] = useState(line.label)
    const [portId, setPortId] = useState(line.id)
    const [edited, setEdited] = useState<ChecksDraft | null>(null)
    const [errors, setErrors] = useState<Record<string, string>>({})
    const [wrongChecks, setWrongChecks] = useState<Record<string, string>>({})
    const [change, setChange] = useState<Change | null>(null)
    const [allChecks, setAllChecks] = useState(false)

    const storedChecks = useMemo(() => readChecks(line.slot, flattenSettings(settings.data)), [line.slot, settings.data])
    const checks = edited ?? storedChecks

    const ports = useMemo(
        () => [line, ...unusedPorts(interfaces).filter((p) => p.id !== line.id && isRadio(p) === isRadio(line))],
        [interfaces, line],
    )
    const free = ports.find((p) => p.id !== line.id)
    const port = ports.find((p) => p.id === portId) ?? line
    const called = name.trim() || line.if_name
    const address = groupAddresses(line.addrs).primary?.split("/")[0]
    const sim = isCellular(port)
    const siblings = linesOf(interfaces, kindOf(line.slot)).filter((l) => l.id !== line.id).map((l) => ({ slot: l.slot, label: portTitle(l) }))

    const patch = (next: Partial<WANConfig>) => {
        setDraft((d) => ({ ...d, ...next }))
        setErrors({})
    }

    const save = async () => {
        const wrong = validateWAN(draft)
        const wrongToo = edited ? checkErrors(edited, (key) => t(key)) : {}
        setErrors(wrong)
        setWrongChecks(wrongToo)
        if (!clean(wrong) || !clean(wrongToo)) return
        const moves = port.id !== line.id
        const wan = normalizeWAN(draft)
        const network = moves || JSON.stringify(wan) !== JSON.stringify(normalizeWAN(saved))
        const values = edited ? checksToSave(line.slot, storedChecks, edited) : {}
        const renamed = name.trim() !== line.label && !moves
        try {
            if (renamed) await setLabel.mutateAsync({ key: line.key, label: name.trim() })
            if (Object.keys(values).length > 0) await saveSettings.mutateAsync(values)
        } catch (error) {
            toast.error(t("line.failed"), { description: error instanceof Error ? error.message : undefined })
            return
        }
        if (renamed || Object.keys(values).length > 0) {
            setEdited(null)
            toast.success(t("line.saved", { name: called }))
        }
        if (network) setChange(lineChange(line, port, wan, called))
        else onClose()
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className={cn("overflow-y-auto", full && !change ? "max-w-[672px]" : "max-w-[480px]")}>
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void save() }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t("lines.changeName", { name: portTitle(line) })}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t(domestic ? "line.forDomestic" : "line.forForeign")}</DialogDescription>
                        </DialogHeader>

                        <div className={cn("grid gap-5", full && "md:grid-cols-2")}>
                            <div>
                                <Field label={t("line.name")}>
                                    {(c) => <Input {...c} className="h-11" maxLength={63} placeholder={line.if_name} value={name} onChange={(e) => setName(e.target.value)} />}
                                </Field>
                                {full && <TextAction className="mt-2 text-text-secondary" onClick={onOtherJob}>{t("line.otherJob")}</TextAction>}
                            </div>
                            <Field label={t("line.port")} hint={free && port.id === line.id ? t("line.portFree", { port: free.if_name }) : undefined}>
                                {(c) => <PortSelect {...c} ports={ports} value={port.id} onChange={setPortId} />}
                            </Field>
                            {sim
                                ? <p className="text-sm text-text-secondary">{t("line.simHint")}</p>
                                : <AddressFields config={draft} onChange={patch} errors={errors} withOutside={full} hint={address && saved.method === "dhcp4" ? t("line.autoHint", { name: called, address }) : t("line.autoHintNew")} />}
                            {full && !sim && (
                                <div className="space-y-5">
                                    <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-3">
                                        <Field label={t("line.mtu")} hint={t("line.mtuHint")} error={errors.mtu}>
                                            {(c) => <Input {...c} dir="ltr" inputMode="numeric" className="h-11 font-mono" placeholder="1500" value={draft.mtu ? String(draft.mtu) : ""} onChange={(e) => patch({ mtu: Number(e.target.value.replace(/\D/g, "")) })} />}
                                        </Field>
                                        {!isRadio(port) && (
                                            <Field label={t("line.mac")} hint={t("line.macHint")} error={errors.mac}>
                                                {(c) => <Input {...c} dir="ltr" autoComplete="off" className="h-11 font-mono" placeholder={port.perm_mac} value={draft.mac ?? ""} onChange={(e) => patch({ mac: e.target.value })} />}
                                            </Field>
                                        )}
                                    </div>
                                    {domestic
                                        ? <NameServers config={draft} onChange={patch} errors={errors} dir={i18n.dir()} />
                                        : <p className="text-sm text-text-secondary">{t("line.dnsVpn")}</p>}
                                </div>
                            )}
                        </div>

                        {full && <LineChecks name={called} draft={checks} onChange={(next) => { setEdited(next); setWrongChecks({}) }} errors={wrongChecks} answers={health?.targets ?? []} onMore={() => setAllChecks(true)} />}

                        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            <Button type="button" variant="ghost" className="-ms-3 me-auto text-destructive-text hover:text-destructive-text" onClick={() => setChange(removeLine(line))}>{t("line.remove")}</Button>
                            <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                            <Button type="submit" loading={setLabel.isPending || saveSettings.isPending}>{t("line.save")}</Button>
                        </div>
                    </form>
                )}
                {allChecks && <ConnectionChecksDialog open onOpenChange={setAllChecks} slot={line.slot} lineLabel={portTitle(line)} siblings={siblings} />}
            </DialogContent>
        </Dialog>
    )
}

function NameServers({ config, onChange, errors, dir }: { config: WANConfig; onChange: (patch: Partial<WANConfig>) => void; errors: Record<string, string>; dir: "ltr" | "rtl" }) {
    const { t } = useTranslation("router")
    const own = config.dns_mode === "custom"
    const set = (at: number, value: string) => {
        const servers = [config.dns_servers[0] ?? "", config.dns_servers[1] ?? ""]
        servers[at] = value
        onChange({ dns_servers: servers })
    }
    return (
        <div className="grid grid-cols-1 gap-3">
            <Field label={t("line.dns")} hint={t(own ? "line.dnsOwnHint" : "line.dnsHint")}>
                {(c) => (
                    <Select dir={dir} value={own ? "custom" : "default"} onValueChange={(v) => onChange({ dns_mode: v as "default" | "custom" })}>
                        <SelectTrigger className="h-11! w-full" {...c}><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="default">{t("line.dnsDefault")}</SelectItem>
                            <SelectItem value="custom">{t("line.dnsCustom")}</SelectItem>
                        </SelectContent>
                    </Select>
                )}
            </Field>
            <Reveal open={own} className="grid grid-cols-2 gap-3">
                {[0, 1].map((n) => (
                    <Field key={n} label={t(n === 0 ? "line.dns1" : "line.dns2")} error={errors[`dns${n + 1}`]}>
                        {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className="h-11 font-mono" value={config.dns_servers[n] ?? ""} onChange={(e) => set(n, e.target.value)} />}
                    </Field>
                ))}
            </Reveal>
        </div>
    )
}
