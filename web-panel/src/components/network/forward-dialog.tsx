import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useAskExposure } from "@/components/network/use-ask-exposure"
import { Notes } from "@/components/router/change-flow"
import { Field, Segment } from "@/components/router/parts"
import { collidesLocally, needsConfirm, verdictsFromError } from "@/lib/api/network"
import { deviceName } from "@/lib/network-labels"
import { portTitle } from "@/lib/router-ports"
import { useDeletePortForward, useSavePortForward } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import { ipv4 } from "@/lib/wan-config"
import type { PanelMode } from "@/lib/types/setup"
import type { LANDevice, NetworkInterfaceView, PortForward, Verdict } from "@/lib/types/network"

interface Props {
    /** Null for a new one. */
    forward: PortForward | null
    all: PortForward[]
    devices: LANDevice[]
    lines: NetworkInterfaceView[]
    mode: PanelMode
    example: string
    onClose: () => void
}

const OTHER = "other"
const port = (text: string) => (/^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535 ? Number(text) : null)

export function ForwardDialog({ forward, all, devices, lines, mode, example, onClose }: Props) {
    const { t, i18n } = useTranslation("router")
    const full = mode === "advanced"
    const save = useSavePortForward()
    const remove = useDeletePortForward()
    const confirm = useConfirm()
    const ask = useAskExposure()
    const known = devices.filter((d) => d.ips.length > 0)
    const [to, setTo] = useState(forward?.to_addr ?? "")
    const [other, setOther] = useState(forward ? !known.some((d) => d.ips[0] === forward.to_addr) : known.length === 0)
    const [outside, setOutside] = useState(forward ? String(forward.dport) : "")
    const [inside, setInside] = useState(forward ? String(forward.to_port) : "")
    const [note, setNote] = useState(forward?.comment ?? "")
    const [proto, setProto] = useState<"tcp" | "udp">(forward?.proto ?? "tcp")
    const [line, setLine] = useState(forward?.uplink_key ?? "")
    const [errors, setErrors] = useState<Record<string, string>>({})
    const [verdicts, setVerdicts] = useState<Verdict[]>([])
    // its line may be gone by now, and it must not change by itself
    const lineGone = line !== "" && !lines.some((l) => l.key === line)

    const submit = async (confirmed = false) => {
        const dport = port(outside)
        const toPort = inside.trim() ? port(inside) : dport
        const wrong: Record<string, string> = {}
        if (ipv4(to.trim()) === null) wrong.to = t(other ? "forwards.badAddress" : "forwards.noDevice")
        if (dport === null) wrong.outside = t("forwards.badPort")
        if (inside.trim() && toPort === null) wrong.inside = t("forwards.badPort")
        setErrors(wrong)
        setVerdicts([])
        if (dport === null || toPort === null || Object.keys(wrong).length > 0) return
        const body = { id: forward?.id, uplink_key: line, proto, dport, to_addr: to.trim(), to_port: toPort, comment: note.trim(), enabled: forward?.enabled ?? true }
        if (body.enabled && collidesLocally(all, body)) return setVerdicts([{ rule: "V27", level: "reject", message: "" }])
        try {
            await save.mutateAsync({ ...body, confirmed })
            toast.success(t(forward ? "forwards.saved" : "forwards.added", { port: dport }))
            onClose()
        } catch (error) {
            const said = verdictsFromError(error)
            if (!confirmed && needsConfirm(error)) {
                if (await ask(said)) await submit(true)
                return
            }
            setVerdicts(said.length > 0 ? said : [{ rule: "", level: "reject", message: error instanceof Error ? error.message : t("line.failed") }])
        }
    }

    const del = async () => {
        if (!forward) return
        const sure = await confirm({
            title: t("forwards.removeTitle", { port: forward.dport }),
            description: t("forwards.removeWhat"),
            confirmLabel: t("forwards.remove"),
            variant: "destructive",
        })
        if (!sure) return
        try {
            await remove.mutateAsync(forward.id)
            toast.success(t("forwards.removed", { port: forward.dport }))
            onClose()
        } catch (error) {
            toast.error(t("line.failed"), { description: error instanceof Error ? error.message : undefined })
        }
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <DialogHeader className="border-0 pb-0 pe-8 text-start">
                        <DialogTitle className="leading-6">{forward ? t("forwards.changePort", { port: forward.dport }) : t("forwards.newTitle")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t("forwards.dialogLead")}</DialogDescription>
                    </DialogHeader>
                    <Field label={t("forwards.device")} error={other ? undefined : errors.to}>
                        {(c) => (
                            <Select dir={i18n.dir()} value={other ? OTHER : to} onValueChange={(v) => { setOther(v === OTHER); if (v !== OTHER) setTo(v) }}>
                                <SelectTrigger className="h-11! w-full" {...c}><SelectValue placeholder={t("forwards.choose")} /></SelectTrigger>
                                <SelectContent>
                                    {known.map((d) => (
                                        <SelectItem key={d.mac} value={d.ips[0]} className="max-md:min-h-11">
                                            <span className="flex items-baseline gap-2"><bdi>{deviceName(d).name}</bdi><span className="font-mono text-xs text-text-secondary" dir="ltr">{d.ips[0]}</span></span>
                                        </SelectItem>
                                    ))}
                                    <SelectItem value={OTHER} className="max-md:min-h-11">{t("forwards.other")}</SelectItem>
                                </SelectContent>
                            </Select>
                        )}
                    </Field>
                    <Reveal open={other}>
                        <Field label={t("forwards.address")} error={errors.to}>
                            {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className="h-11 font-mono" placeholder={example} value={to} onChange={(e) => setTo(e.target.value)} />}
                        </Field>
                    </Reveal>
                    <div className="grid grid-cols-2 items-start gap-3">
                        <Field label={t("forwards.outside")} hint={t("forwards.outsideHint")} error={errors.outside}>
                            {(c) => <Input {...c} dir="ltr" inputMode="numeric" autoComplete="off" className="h-11 font-mono" placeholder="8080" value={outside} onChange={(e) => setOutside(e.target.value.trim())} />}
                        </Field>
                        <Field label={t("forwards.inside")} hint={t("forwards.insideHint")} error={errors.inside}>
                            {(c) => <Input {...c} dir="ltr" inputMode="numeric" autoComplete="off" className="h-11 font-mono" placeholder={outside || "80"} value={inside} onChange={(e) => setInside(e.target.value.trim())} />}
                        </Field>
                    </div>
                    <Field label={t("forwards.note")}>
                        {(c) => <Input {...c} className="h-11" maxLength={120} placeholder={t("forwards.noteExample")} value={note} onChange={(e) => setNote(e.target.value)} />}
                    </Field>
                    {full && (
                        <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
                            <Field label={t("forwards.line")}>
                                {(c) => (
                                    <Select dir={i18n.dir()} value={line || "any"} onValueChange={(v) => setLine(v === "any" ? "" : v)}>
                                        <SelectTrigger className="h-11! w-full" {...c}><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="any">{t("forwards.everyLine")}</SelectItem>
                                            {lines.map((l) => <SelectItem key={l.key} value={l.key}><bdi>{portTitle(l)}</bdi></SelectItem>)}
                                            {lineGone && <SelectItem value={line}>{t("forwards.goneLine")}</SelectItem>}
                                        </SelectContent>
                                    </Select>
                                )}
                            </Field>
                            <div className="space-y-1.5">
                                <p className="text-sm font-semibold">{t("forwards.protocol")}</p>
                                <Segment size="lg" label={t("forwards.protocol")} value={proto} options={[{ value: "tcp", label: "TCP" }, { value: "udp", label: "UDP" }]} onChange={setProto} />
                            </div>
                        </div>
                    )}
                    <Reveal open={verdicts.length > 0}><Notes verdicts={verdicts} /></Reveal>
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                        {forward && <Button type="button" variant="ghost" className="-ms-3 me-auto text-destructive-text hover:text-destructive-text" loading={remove.isPending} onClick={() => void del()}>{t("forwards.remove")}</Button>}
                        <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                        <Button type="submit" loading={save.isPending}>{t(forward ? "line.save" : "forwards.add")}</Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
