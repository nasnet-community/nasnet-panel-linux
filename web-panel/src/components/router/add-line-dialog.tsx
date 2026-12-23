import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { AddressFields } from "@/components/router/address-fields"
import { ChangeFlow } from "@/components/router/change-flow"
import { addLine } from "@/components/router/line-changes"
import { Field, Segment } from "@/components/router/parts"
import { PortSelect } from "@/components/router/port-select"
import type { Change } from "@/components/router/use-armed-change"
import { freeSlot, isCellular, isRadio, linesOf, unusedPorts, type LineKind } from "@/lib/router-ports"
import { defaultWAN, normalizeWAN, validateWAN } from "@/lib/wan-config"
import type { PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView, WANConfig } from "@/lib/types/network"

interface Props {
    interfaces: NetworkInterfaceView[]
    mode: PanelMode
    onClose: () => void
}

/** A new internet line on a port nobody uses. */
export function AddLineDialog({ interfaces, mode, onClose }: Props) {
    const { t } = useTranslation("router")
    // Joining somebody's Wi-Fi is on the WIFI page in Advanced, so Easy doesn't start it.
    const ports = unusedPorts(interfaces).filter((p) => mode === "advanced" || !isRadio(p))
    const [kind, setKind] = useState<LineKind>(() => (linesOf(interfaces, "domestic").length === 0 || linesOf(interfaces, "foreign").length > 0 ? "domestic" : "foreign"))
    const [portId, setPortId] = useState<number | null>(() => (ports.find((p) => p.carrier) ?? ports[0])?.id ?? null)
    const [name, setName] = useState("")
    const [draft, setDraft] = useState<WANConfig>(() => defaultWAN("domestic"))
    const [errors, setErrors] = useState<Record<string, string>>({})
    const [change, setChange] = useState<Change | null>(null)

    const port = ports.find((p) => p.id === portId)
    const slot = freeSlot(interfaces, kind)

    const next = () => {
        if (!port || !slot) return
        const wan = normalizeWAN({ ...draft, dns_mode: defaultWAN(slot).dns_mode })
        const wrong = validateWAN(wan)
        setErrors(wrong)
        if (Object.keys(wrong).length > 0) return
        setChange(addLine(port, slot, wan, name.trim()))
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); next() }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t("lines.add")}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t(ports.length > 0 ? "addLine.lead" : "addLine.noPorts")}</DialogDescription>
                        </DialogHeader>
                        {ports.length > 0 && (
                            <>
                                <div className="space-y-1.5">
                                    <p className="text-sm font-semibold">{t("addLine.for")}</p>
                                    <Segment size="lg" label={t("addLine.for")} value={kind} onChange={setKind} options={[{ value: "domestic", label: t("order.domestic") }, { value: "foreign", label: t("addLine.forForeign") }]} />
                                    <p className="text-sm text-text-secondary">{slot ? t(kind === "domestic" ? "addLine.domesticHint" : "addLine.foreignHint") : t("addLine.full")}</p>
                                </div>
                                <Field label={t("line.port")}>
                                    {(c) => <PortSelect {...c} ports={ports} value={portId} onChange={setPortId} />}
                                </Field>
                                <Field label={t("line.name")}>
                                    {(c) => <Input {...c} className="h-11" maxLength={63} placeholder={t("addLine.nameHint")} value={name} onChange={(e) => setName(e.target.value)} />}
                                </Field>
                                <Reveal open={!!port && isRadio(port)}><p className="text-sm text-text-secondary">{t("addLine.wifiHint")}</p></Reveal>
                                <Reveal open={!!port && !isCellular(port) && !isRadio(port)}>
                                    <AddressFields config={draft} onChange={(p) => { setDraft((d) => ({ ...d, ...p })); setErrors({}) }} errors={errors} hint={t("line.autoHintNew")} withOutside={mode === "advanced"} />
                                </Reveal>
                            </>
                        )}
                        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            <Button type="button" variant="outline" onClick={onClose}>{t(ports.length > 0 ? "change.cancel" : "change.close")}</Button>
                            {ports.length > 0 && <Button type="submit" disabled={!port || !slot}>{t("addLine.next")}</Button>}
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}
