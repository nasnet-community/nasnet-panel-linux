import { useId, useState, type FormEvent } from "react"
import { Button, Checkbox } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { Verdict } from "@/lib/types/network"
import type { Answers } from "./answers"
import { takenNets } from "./model"
import { joinNames } from "./names"
import { ErrorText, Mono } from "./parts"
import { PortStrip } from "./port-strip"
import { homeProblem, isHomeNet, leases, netOf, netText, overlap, readHome } from "./rules"
import { VerdictLines } from "./verdict-lines"
import { useWizard } from "./wizard-context"
import { online, useWords } from "./words"

/** Which ports the home gets, and the router's own address in it. */
export function HomeDialog({ busy, verdicts, error, onClose, onSave }: {
    busy: boolean; verdicts: Verdict[]; error?: string; onClose: () => void; onSave: (home: Answers["home"]) => void
}) {
    const { answers, model: m } = useWizard()
    const { t } = useWords()
    const id = useId()
    const [ports, setPorts] = useState(() => m.home.ports.map((p) => p.interface_id))
    const [address, setAddress] = useState(m.home.address)

    const lineOn = (portId: number) => m.lines.find((l) => l.portId === portId)
    const taken = takenNets(m.lines, answers)
    const home = readHome(address)
    const wrong = homeProblem(address)
    const net = home && !wrong ? netOf(home.address, home.bits) : null
    const clash = net ? taken.find((x) => overlap(x.net, net)) : undefined
    const range = home && !wrong ? leases(home) : null
    const problem = !address.trim() ? t("home.empty") : wrong ? t(`home.wrong.${wrong}`) : clash ? t("home.taken", { network: netText(clash.net), name: clash.name }) : ""

    const save = (e: FormEvent) => {
        e.preventDefault()
        if (problem || busy || !home) return
        const text = home.bits === 24 ? home.address : `${home.address}/${home.bits}`
        const same = text === m.home.address
        onSave({ ports, address: text, low: same ? answers.home.low : "", high: same ? answers.home.high : "" })
    }

    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-[560px] overflow-y-auto">
                <form onSubmit={save} noValidate className="flex flex-col gap-5">
                    <DialogHeader className="border-b-0 pe-8 pb-0 text-start">
                        <DialogTitle className="leading-6">{t("home.title")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t("home.text")}</DialogDescription>
                    </DialogHeader>
                    <div>
                        <PortStrip
                            label={t("home.ports")}
                            ports={m.ports.map((p) => {
                                const line = lineOn(p.interface_id)
                                const on = ports.includes(p.interface_id)
                                const box = `${id}-${p.interface_id}`
                                return {
                                    id: p.interface_id, works: line ? online(p) : false, plug: line ? "up" as const : p.cable ? "down" as const : undefined,
                                    words: line ? (
                                        <>
                                            <p className="text-muted-foreground"><Mono>{p.if_name}</Mono></p>
                                            <p className="truncate text-sm text-text-secondary"><bdi>{line.name}</bdi></p>
                                        </>
                                    ) : (
                                        <label htmlFor={box} className="block cursor-pointer max-md:min-h-11">
                                            <span className="flex items-center justify-center gap-2">
                                                <Checkbox
                                                    id={box} checked={on} aria-label={p.if_name} aria-describedby={`${box}-fact`}
                                                    onCheckedChange={(v) => setPorts((old) => (v === true ? [...old, p.interface_id] : old.filter((x) => x !== p.interface_id)))}
                                                />
                                                <Mono className="font-semibold">{p.if_name}</Mono>
                                            </span>
                                            <span id={`${box}-fact`} className="mt-0.5 block text-sm text-text-secondary">{p.you ? t("port.you") : p.cable ? t("port.cable") : t("port.emptyYet")}</span>
                                        </label>
                                    ),
                                }
                            })}
                        />
                        <VerdictLines verdicts={verdicts.filter((v) => v.field === "home.interface_ids")} />
                    </div>
                    <div>
                        <label htmlFor={`${id}-address`} className="mb-2 block text-sm font-medium">{t("home.address")}</label>
                        <Input
                            id={`${id}-address`} dir="ltr" inputMode="decimal" autoComplete="off" spellCheck={false} className="h-11 font-mono text-sm"
                            value={address} onChange={(e) => setAddress(e.target.value)} aria-invalid={!!problem || undefined} aria-describedby={`${id}-address-help`}
                        />
                        <div id={`${id}-address-help`} className="mt-2 text-sm text-text-secondary" aria-live="polite">
                            <Swap as="div" fit on={!!problem}>{problem ? <ErrorText>{problem}</ErrorText> : range && <p>{t("home.range", { low: range[0], high: range[1] })}</p>}</Swap>
                            {!clash && taken.filter((x) => isHomeNet(x.net)).map((x) => <p key={x.name}>{t("home.cantUse", { network: netText(x.net), name: x.name })}</p>)}
                            <Reveal open={ports.length === 0}><p>{t("home.noPorts")}</p></Reveal>
                            <VerdictLines verdicts={verdicts.filter((v) => v.field !== "home.interface_ids")} />
                            <Reveal open={!!error}><ErrorText>{error}</ErrorText></Reveal>
                        </div>
                    </div>
                    <p className="sr-only" role="status">{ports.length > 0 ? t("home.picked", { ports: joinNames(m.ports.filter((p) => ports.includes(p.interface_id)).map((p) => p.if_name)) }) : ""}</p>
                    <DialogFooter className="border-t border-border pt-4 max-sm:gap-2">
                        <Button variant="outline" className="max-md:h-11" onClick={onClose}>{t("cancel")}</Button>
                        <Button type="submit" className="max-md:h-11" disabled={!!problem} loading={busy}>{t("save")}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
