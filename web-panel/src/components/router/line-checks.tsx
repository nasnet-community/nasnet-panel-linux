import { useTranslation } from "react-i18next"
import { Reveal } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { TextAction } from "@/components/router/parts"
import {
    readLimits, readScope, serializeTargets, slotLossKey, slotRttKey, slotTargetsKey, splitAddress, targetError, wholeNumber,
    type ProbeTarget,
} from "@/lib/router-checks"
import type { TargetStatus } from "@/lib/types/health"
import type { UplinkSlot } from "@/lib/types/network"

export interface ChecksDraft {
    targets: ProbeTarget[]
    loss: string
    rtt: string
}

export const readChecks = (slot: UplinkSlot, settings: Record<string, string>): ChecksDraft => {
    const valueOf = (key: string) => settings[key]
    return { targets: readScope(slot, valueOf).active, ...readLimits(slot, valueOf) }
}

/** Errors by field: a server's place in the list, "loss" or "rtt". */
export function checkErrors(draft: ChecksDraft, says: (key: string) => string): Record<string, string> {
    const errors: Record<string, string> = {}
    draft.targets.forEach((target, i) => {
        const { host, port } = splitAddress(target.address)
        const wrong = targetError(host, port)
        if (wrong) errors[i] = wrong
        else if (draft.targets.findIndex((x) => x.address === target.address) < i) errors[i] = says("checks.alreadyListed")
    })
    if (!wholeNumber(draft.loss, 1, 100)) errors.loss = says("line.lossError")
    if (!wholeNumber(draft.rtt, 1, 10_000)) errors.rtt = says("line.rttError")
    return errors
}

/** What has to be saved, which makes these the line's own checks. */
export function checksToSave(slot: UplinkSlot, before: ChecksDraft, now: ChecksDraft): Record<string, string> {
    const values: Record<string, string> = {}
    const targets = serializeTargets(now.targets)
    if (targets !== serializeTargets(before.targets)) values[slotTargetsKey(slot)] = targets
    if (now.loss !== before.loss) values[slotLossKey(slot)] = now.loss.trim()
    if (now.rtt !== before.rtt) values[slotRttKey(slot)] = now.rtt.trim()
    return values
}

interface Props {
    name: string
    draft: ChecksDraft
    onChange: (draft: ChecksDraft) => void
    errors: Record<string, string>
    /** The last answers, by address. */
    answers: TargetStatus[]
    onMore: () => void
}

/** What a line is tested against and when it counts as slow, inside its dialog. */
export function LineChecks({ name, draft, onChange, errors, answers, onMore }: Props) {
    const { t } = useTranslation("router")
    const setHost = (at: number, host: string) => onChange({
        ...draft,
        // a server somebody typed isn't the named one any more
        targets: draft.targets.map((x, i) => (i === at ? { address: `${host.trim()}:${splitAddress(x.address).port}`, proto: x.proto } : x)),
    })
    const limits = [
        { key: "loss", label: t("line.lossMore"), unit: "%" },
        { key: "rtt", label: t("line.rttMore"), unit: "ms" },
    ] as const
    return (
        <div className="grid gap-x-5 gap-y-5 border-t border-border-subtle pt-5 md:grid-cols-2">
            <div>
                <p className="text-sm font-semibold">{t("line.checks")}</p>
                <p className="text-sm text-text-secondary">{t("line.checksHint", { seconds: 5 })}</p>
                <ul className="mt-2.5 space-y-2">
                    {draft.targets.map((target, i) => {
                        const last = answers.find((a) => a.address === target.address)
                        return (
                            <li key={i}>
                                <div className="flex items-center gap-3">
                                    <Input
                                        dir="ltr"
                                        className="h-9 font-mono max-md:h-11"
                                        aria-label={t("line.checkN", { n: i + 1, name })}
                                        aria-invalid={errors[i] ? true : undefined}
                                        aria-describedby={errors[i] ? `check-${i}` : undefined}
                                        value={splitAddress(target.address).host}
                                        onChange={(e) => setHost(i, e.target.value)}
                                    />
                                    <span className="w-14 shrink-0 text-end text-sm text-text-secondary tabular-nums">{last && (last.ok ? t("lines.ms", { ms: Math.round(last.rtt_ms) }) : t("lines.noAnswer"))}</span>
                                </div>
                                <Reveal open={!!errors[i]}><p id={`check-${i}`} role="alert" className="pt-1 text-sm text-destructive-text">{errors[i]}</p></Reveal>
                            </li>
                        )
                    })}
                </ul>
                <TextAction className="mt-3" onClick={onMore}>{t("line.moreChecks")}</TextAction>
            </div>
            <div>
                <p className="text-sm font-semibold">{t("line.slowWhen")}</p>
                <p className="text-sm text-text-secondary">{t("line.slowHint")}</p>
                <div className="mt-2.5 space-y-2">
                    {limits.map(({ key, label, unit }) => (
                        <div key={key}>
                            <label className="flex items-center gap-2 text-sm">
                                <span className="min-w-0 flex-1">{label}</span>
                                <Input
                                    dir="ltr"
                                    inputMode="numeric"
                                    className="h-9 w-16 text-end tabular-nums max-md:h-11"
                                    aria-invalid={errors[key] ? true : undefined}
                                    value={draft[key]}
                                    onChange={(e) => onChange({ ...draft, [key]: e.target.value })}
                                />
                                <span className="w-6 text-text-secondary">{unit}</span>
                            </label>
                            <Reveal open={!!errors[key]}><p role="alert" className="pt-1 text-sm text-destructive-text">{errors[key]}</p></Reveal>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    )
}
