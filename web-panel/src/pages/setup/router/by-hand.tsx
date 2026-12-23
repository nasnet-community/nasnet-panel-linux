import { useId } from "react"
import { Reveal } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import type { Line } from "./model"
import { ErrorText, Mono } from "./parts"
import { byHandProblems, type ByHand, type ByHandField } from "./rules"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

const FIELDS: ByHandField[] = ["address", "mask", "gateway", "dns"]

/** What the line has now, as a start for typing. */
function startFrom(line: Line): ByHand {
    const address = line.port?.address ?? ""
    const gateway = line.port?.gateway ?? ""
    // 100.64.0.0 is one large network; anything else at home is a /24.
    const mask = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address) ? "255.192.0.0" : "255.255.255.0"
    return { address, mask, gateway, dns: line.id === "domestic" ? gateway : "" }
}

export function ByHandSwitch({ line }: { line: Line }) {
    const { answers, update } = useWizard()
    const { t } = useWords()
    const id = useId()
    const on = answers[line.id].byHand !== null
    return (
        <div className="flex flex-wrap items-center gap-2.5 max-md:min-h-11">
            <Switch
                id={id} checked={on} onCheckedChange={(next) => update((a) => ({ [line.id]: { ...a[line.id], byHand: next ? startFrom(line) : null } }))}
            />
            <label htmlFor={id} className="cursor-pointer text-sm">{t("byHand.switch")}</label>
            {!on && line.address && <Mono className="ms-auto text-muted-foreground">{line.address}</Mono>}
        </div>
    )
}

export function ByHandFields({ line }: { line: Line }) {
    const { answers, update } = useWizard()
    const { t } = useWords()
    const id = useId()
    const { byHand, saved } = answers[line.id]
    if (!byHand) return null
    const problems = byHandProblems(byHand, saved ?? undefined)
    // Names on Starlink are looked up through the VPN, so its own DNS server is never asked.
    const fields = FIELDS.filter((f) => f !== "dns" || line.id === "domestic")
    const wrong = fields.filter((f) => problems[f] && !problems[f]!.empty)
    return (
        <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-x-3 gap-y-3.5">
                {fields.map((f) => (
                    <div key={f}>
                        <label htmlFor={`${id}-${f}`} className="mb-2 block text-sm font-medium">{t(`byHand.${f}`)}</label>
                        <Input
                            id={`${id}-${f}`} dir="ltr" inputMode="decimal" autoComplete="off" spellCheck={false}
                            className="h-10 font-mono text-sm max-md:h-11" value={byHand[f]}
                            aria-invalid={wrong.includes(f) || undefined} aria-describedby={wrong.includes(f) ? `${id}-${f}-error` : undefined}
                            onChange={(e) => update((a) => ({ [line.id]: { ...a[line.id], byHand: { ...a[line.id].byHand!, [f]: e.target.value } } }))}
                        />
                    </div>
                ))}
            </div>
            <div aria-live="polite" className="contents">
            <Reveal open={wrong.length > 0} className="flex flex-col gap-1.5">
                {wrong.map((f) => {
                    const { startsWith, text } = problems[f]!
                    return (
                        <ErrorText key={f} id={`${id}-${f}-error`}>
                            {startsWith ? t("byHand.gatewayOutside", { address: byHand.address.trim(), start: startsWith }) : text}
                        </ErrorText>
                    )
                })}
            </Reveal>
            </div>
        </div>
    )
}
