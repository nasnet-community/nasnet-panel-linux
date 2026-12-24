import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Plus, RefreshCw, TriangleAlert } from "lucide-react"
import { Loaded, Reveal, Rows, Swap } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useAskExposure } from "@/components/network/use-ask-exposure"
import { PortSocket, Wire, type WireState } from "@/components/network/wire"
import { Notes, ruleText } from "@/components/router/change-flow"
import { Field, Section, Segment, Status, TextAction, type Tone } from "@/components/router/parts"
import { intlLocale } from "@/i18n/format"
import { needsConfirm, verdictsFromError } from "@/lib/api/network"
import { linesOf, portTitle } from "@/lib/router-ports"
import { useDeletePortMapRule, usePortMapRules, usePortMapStatus, useProbePortMap, useSavePortMapRule } from "@/lib/queries/use-network"
import { useSaveSettings } from "@/lib/queries/use-settings"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { NetworkInterfaceView, PortMapRule, PortMapVerdict, PortMapWANView, Verdict } from "@/lib/types/network"

/** Where the way in stops: past the box in front, or at that box itself. */
const VERDICT: Record<PortMapVerdict, { tone: Tone; stops: "none" | "above" | "at" }> = {
    pending: { tone: "idle", stops: "none" },
    disabled: { tone: "idle", stops: "none" },
    public_direct: { tone: "ok", stops: "none" },
    ok: { tone: "ok", stops: "none" },
    partial: { tone: "warn", stops: "none" },
    nested_nat: { tone: "warn", stops: "above" },
    no_service: { tone: "warn", stops: "at" },
    denied: { tone: "warn", stops: "at" },
    error: { tone: "down", stops: "at" },
}

const ruleName = (r: { proto: string; port: number }) => `${r.proto.toUpperCase()} ${r.port}`

/** Asks the box in front of this router to let traffic through to it. */
export function UpstreamMappingCard({ interfaces }: { interfaces: NetworkInterfaceView[] }) {
    const { t } = useTranslation("router")
    const status = usePortMapStatus()
    const rules = usePortMapRules()
    const save = useSavePortMapRule()
    const remove = useDeletePortMapRule()
    const probe = useProbePortMap()
    const settings = useSaveSettings()
    const confirm = useConfirm()
    const ask = useAskExposure()
    const [adding, setAdding] = useState(false)

    const lines = [...linesOf(interfaces, "domestic"), ...linesOf(interfaces, "foreign")].filter((l) => l.present)
    const enabled = status.data?.enabled ?? false
    const wans = status.data?.wans ?? []
    const list = rules.data ?? []
    const failed = (error: unknown) => toast.error(t("line.failed"), { description: error instanceof Error ? error.message : undefined })

    const turn = async (on: boolean) => {
        try {
            await settings.mutateAsync({ router_portmap_enabled: String(on) })
            void status.refetch()
            toast.success(t(on ? "portmap.isOn" : "portmap.isOff"))
        } catch (error) {
            failed(error)
        }
    }

    const askAgain = async () => {
        try {
            await probe.mutateAsync()
            toast.success(t("portmap.asking"))
        } catch (error) {
            failed(error)
        }
    }

    const turnRule = async (rule: PortMapRule, on: boolean, confirmed = false) => {
        try {
            await save.mutateAsync({ ...rule, enabled: on, confirmed })
            toast.success(t(on ? "portmap.ruleOn" : "portmap.ruleOff", { name: ruleName(rule) }))
        } catch (error) {
            const said = verdictsFromError(error)
            if (!confirmed && needsConfirm(error)) {
                if (await ask(said)) await turnRule(rule, on, true)
                return
            }
            toast.error(t("line.failed"), { description: said.map(ruleText).join(" ") || (error instanceof Error ? error.message : undefined) })
        }
    }

    const del = async (rule: PortMapRule) => {
        const sure = await confirm({
            title: t("portmap.removeTitle", { name: ruleName(rule) }),
            description: t("portmap.removeWhat"),
            confirmLabel: t("forwards.remove"),
            variant: "destructive",
        })
        if (!sure) return
        try {
            await remove.mutateAsync(rule.id)
            toast.success(t("portmap.removed", { name: ruleName(rule) }))
        } catch (error) {
            failed(error)
        }
    }

    if (status.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-40 w-full" />} />
    return (
        <Loaded ready><Section
            title={t("portmap.title")}
            lead={t("portmap.lead")}
            action={(
                <div className="flex items-center gap-3">
                    {enabled && <Button size="sm" variant="outline" className="max-md:h-11" loading={probe.isPending} onClick={() => void askAgain()}><RefreshCw aria-hidden />{t("portmap.askAgain")}</Button>}
                    <Switch checked={enabled} aria-label={t("portmap.title")} disabled={settings.isPending} onCheckedChange={(on) => void turn(on)} />
                </div>
            )}
        >
            {status.isError && (
                <Alert variant="warning" className="my-2">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>{t("portmap.readError")} {status.error?.message}</AlertDescription>
                </Alert>
            )}
            <Swap as="div" fit on={enabled}>
            {!enabled && <p className="border-t border-border-subtle pt-4 text-sm text-text-secondary">{t("portmap.off")}</p>}
            {enabled && (
                <>
                    {wans.length === 0
                        ? <p className="border-t border-border-subtle py-4 text-sm text-text-secondary">{t("portmap.noLines")}</p>
                        : <ul className="divide-y divide-border-subtle border-y border-border-subtle">{wans.map((wan) => <LineBlock key={wan.key} wan={wan} />)}</ul>}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0">
                            <h3 className="text-sm font-semibold">{t("portmap.extra")}</h3>
                            <p className="text-sm text-text-secondary">{t("portmap.extraHint")}</p>
                        </div>
                        <Button size="sm" variant="outline" className="max-md:h-11" onClick={() => setAdding(true)}><Plus aria-hidden />{t("portmap.addPort")}</Button>
                    </div>
                    {list.length > 0 && (
                        <Rows on={list.map((r) => r.id).join()} className="mt-2 divide-y divide-border-subtle border-t border-border-subtle">
                            {list.map((r) => {
                                const line = lines.find((l) => l.key === r.uplink_key)
                                const where = r.uplink_key === "" ? t("forwards.everyLine") : line ? portTitle(line) : t("forwards.goneLine")
                                return (
                                    <li key={r.id} className="flex min-h-14 items-center gap-4 py-2 text-sm">
                                        <div className="min-w-0 flex-1">
                                            <p className="font-medium"><bdi>{ruleName(r)}</bdi>{r.external_hint > 0 && t("portmap.asPort", { port: r.external_hint })}</p>
                                            <p className="truncate text-text-secondary"><bdi>{[r.comment, where].filter(Boolean).join(t("lines.comma"))}</bdi></p>
                                        </div>
                                        <TextAction aria-label={t("portmap.removeName", { name: ruleName(r) })} onClick={() => void del(r)}>{t("forwards.remove")}</TextAction>
                                        <Switch checked={r.enabled} aria-label={ruleName(r)} disabled={save.isPending} onCheckedChange={(on) => void turnRule(r, on)} />
                                    </li>
                                )
                            })}
                        </Rows>
                    )}
                </>
            )}
            </Swap>
            {adding && <AddPortDialog lines={lines} onClose={() => setAdding(false)} />}
        </Section></Loaded>
    )
}

function AddPortDialog({ lines, onClose }: { lines: NetworkInterfaceView[]; onClose: () => void }) {
    const { t, i18n } = useTranslation("router")
    const save = useSavePortMapRule()
    const ask = useAskExposure()
    const [proto, setProto] = useState<"tcp" | "udp">("tcp")
    const [port, setPort] = useState("")
    const [outside, setOutside] = useState("")
    const [line, setLine] = useState("")
    const [note, setNote] = useState("")
    const [tried, setTried] = useState(false)
    const [verdicts, setVerdicts] = useState<Verdict[]>([])
    const isPort = (text: string) => Number.isInteger(Number(text)) && Number(text) >= 1 && Number(text) <= 65535
    const badPort = !isPort(port)
    const badOutside = outside !== "" && !isPort(outside)

    const submit = async (confirmed = false) => {
        setTried(true)
        setVerdicts([])
        if (badPort || badOutside) return
        try {
            await save.mutateAsync({ uplink_key: line, proto, port: Number(port), external_hint: Number(outside) || 0, comment: note.trim(), enabled: true, confirmed })
            toast.success(t("portmap.ruleAdded", { name: ruleName({ proto, port: Number(port) }) }))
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

    const digits = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => set(e.target.value.replace(/\D/g, ""))
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <DialogHeader className="border-0 pb-0 pe-8 text-start">
                        <DialogTitle className="leading-6">{t("portmap.addPort")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t("portmap.addLead")}</DialogDescription>
                    </DialogHeader>
                    <div className="grid grid-cols-2 items-start gap-3">
                        <Field label={t("portmap.here")} error={tried && badPort ? t("forwards.badPort") : undefined}>
                            {(c) => <Input {...c} dir="ltr" inputMode="numeric" autoComplete="off" className="h-11 font-mono" value={port} onChange={digits(setPort)} />}
                        </Field>
                        <Field label={t("portmap.outside")} hint={t("forwards.insideHint")} error={tried && badOutside ? t("forwards.badPort") : undefined}>
                            {(c) => <Input {...c} dir="ltr" inputMode="numeric" autoComplete="off" className="h-11 font-mono" placeholder={port} value={outside} onChange={digits(setOutside)} />}
                        </Field>
                    </div>
                    <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
                        <Field label={t("forwards.line")}>
                            {(c) => (
                                <Select dir={i18n.dir()} value={line || "any"} onValueChange={(v) => setLine(v === "any" ? "" : v)}>
                                    <SelectTrigger className="h-11! w-full" {...c}><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="any">{t("forwards.everyLine")}</SelectItem>
                                        {lines.map((l) => <SelectItem key={l.key} value={l.key}><bdi>{portTitle(l)}</bdi></SelectItem>)}
                                    </SelectContent>
                                </Select>
                            )}
                        </Field>
                        <div className="space-y-1.5">
                            <p className="text-sm font-semibold">{t("forwards.protocol")}</p>
                            <Segment size="lg" label={t("forwards.protocol")} value={proto} options={[{ value: "tcp", label: "TCP" }, { value: "udp", label: "UDP" }]} onChange={setProto} />
                        </div>
                    </div>
                    <Field label={t("forwards.note")}>
                        {(c) => <Input {...c} className="h-11" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />}
                    </Field>
                    <Reveal open={verdicts.length > 0}><Notes verdicts={verdicts} /></Reveal>
                    <div className="flex justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                        <Button type="button" variant="outline" onClick={onClose}>{t("change.cancel")}</Button>
                        <Button type="submit" loading={save.isPending}>{t("portmap.addPort")}</Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}

/** Whether the internet gets through to this router over a line. */
export function Reachable({ wan }: { wan: PortMapWANView }) {
    const { t } = useTranslation("router")
    const { tone } = VERDICT[wan.verdict] ?? VERDICT.error
    const says = wan.error && tone === "down" ? wan.error : t(`portmap.says.${wan.verdict}`, { defaultValue: "" })
    return (
        <Status tone={wan.suspended ? "idle" : tone} word={t(wan.suspended ? "portmap.lineDown" : `portmap.is.${wan.verdict}`)}>
            {!wan.suspended && says && <bdi>{says}</bdi>}
        </Status>
    )
}

/** One line: how far the way in goes, then the ports that use it. */
function LineBlock({ wan }: { wan: PortMapWANView }) {
    const { t } = useTranslation("router")
    const { stops } = VERDICT[wan.verdict] ?? VERDICT.error
    const speaks = [wan.probe.pmp && "NAT-PMP", wan.probe.pcp && "PCP", wan.probe.upnp && "UPnP"].filter(Boolean).join(t("lines.comma"))
    return (
        <li className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <p className="flex items-baseline gap-2 font-medium"><bdi>{wan.label || wan.if_name}</bdi>{wan.label && <span className="font-mono text-xs text-text-secondary" dir="ltr">{wan.if_name}</span>}</p>
                {speaks && <p className="text-xs text-text-secondary">{t("portmap.speaks", { protocols: speaks })}</p>}
            </div>
            <Reachable wan={wan} />
            <WayIn wan={wan} stops={stops} />
            {!!wan.unmapped_ranges?.length && (
                <p className="text-text-secondary">
                    <Trans t={t} i18nKey="portmap.ranges" values={{ ranges: wan.unmapped_ranges.join(", ") }} components={{ code: <span className="font-mono text-xs" dir="ltr" /> }} />
                </p>
            )}
            {(wan.failures?.length > 0 || wan.leases.length > 0) && (
                <ul className="space-y-1.5">
                    {wan.failures?.map((f) => (
                        <li key={`f${f.proto}${f.internal_port}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <PortSocket>{f.proto}/{f.internal_port}</PortSocket>
                            <span className="font-medium text-warning-text">{t("portmap.notOpen")}</span>
                            <span className="text-text-secondary"><bdi>{f.source}: {f.error}</bdi></span>
                        </li>
                    ))}
                    {wan.leases.map((l) => (
                        <li key={`l${l.proto}${l.internal_port}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <PortSocket>{l.proto}/{l.internal_port}</PortSocket>
                            <span className="text-text-secondary">{t("portmap.openAt")}</span>
                            <span className="font-mono text-xs" dir="ltr">{l.external_ip}:{l.external_port}</span>
                            <span className="ms-auto text-xs text-text-secondary">{t("portmap.renews", { by: l.source, time: new Date(l.renews_at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) })}</span>
                            {l.warning && <span className="basis-full text-warning-text">{t("portmap.otherPort", { external: l.external_port, internal: l.internal_port })}</span>}
                            {l.unlisted && <span className="basis-full text-warning-text">{t("portmap.unlisted")}</span>}
                        </li>
                    ))}
                </ul>
            )}
        </li>
    )
}

/** From the internet to this router. Where it is cut is where to look. */
function WayIn({ wan, stops }: { wan: PortMapWANView; stops: "none" | "above" | "at" }) {
    const { t } = useTranslation("router")
    const direct = wan.verdict === "public_direct"
    const live = direct || wan.verdict === "ok"
    const part = (cut: boolean): WireState => (cut ? "cut" : live ? "live" : "off")
    return (
        <div className={cn("flex items-center gap-2.5 overflow-x-auto text-xs whitespace-nowrap text-text-secondary")}>
            <span>{t("portmap.internet")}</span>
            <Wire state={part(stops === "above")} className="min-w-8" />
            {!direct && (
                <>
                    {wan.external_ip || wan.gateway
                        ? <span className="font-mono text-foreground" dir="ltr">{wan.external_ip || wan.gateway}</span>
                        : <span className="text-foreground">{t("portmap.front")}</span>}
                    <Wire state={part(stops === "at")} className="min-w-8" />
                </>
            )}
            <span>{t("machine:thisRouter")}</span>
        </div>
    )
}
