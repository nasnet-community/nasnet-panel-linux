import { useCallback, useEffect, useId, useState, type ReactNode } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Ban, Info, Loader2, TriangleAlert } from "lucide-react"
import { Drain } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
    Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import i18n from "@/i18n"
import { useFrame } from "@/components/router/frame-context"
import { rtl } from "@/lib/net-format"
import { panelSays } from "@/lib/panel-says"
import { useMode } from "@/lib/queries"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { CONFIRM_SECONDS, verdictSeverity } from "@/lib/api/network"
import type { Verdict } from "@/lib/types/network"
import { useArmedChange, type Change } from "./use-armed-change"

const WORD = "CONFIRM"

const LOOK = {
    reject: { icon: Ban, tone: "text-destructive-text" },
    confirm: { icon: TriangleAlert, tone: "text-warning-text" },
    warn: { icon: Info, tone: "text-text-secondary" },
}

/** What the router said, in our words where we have them. */
export function ruleText(v: Verdict): string {
    return rtl(i18n.t(`router:change.rule.${v.rule}_${v.level}`, { defaultValue: "" })) || panelSays(v.message)
}

export function Notes({ verdicts }: { verdicts: Verdict[] }) {
    const { t } = useTranslation("router")
    const sorted = [...verdicts].sort((a, b) => verdictSeverity(b.level) - verdictSeverity(a.level))
    return (
        <ul className="space-y-2">
            {sorted.map((v) => {
                const { icon: Icon, tone } = LOOK[v.level] ?? LOOK.warn
                return (
                    <li key={v.rule + v.message} role={v.level === "reject" ? "alert" : undefined} className="flex gap-2.5 text-sm">
                        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone)} />
                        <span><span className={cn("font-semibold", tone)}>{t(`change.level.${v.level}`)}</span> <bdi>{ruleText(v)}</bdi></span>
                    </li>
                )
            })}
        </ul>
    )
}

interface FlowProps {
    change: Change
    /** Back to the form with everything still filled in. Left out when there is none. */
    onBack?: () => void
    onClose: () => void
    /** What to choose before it starts. */
    children?: ReactNode
}

/** From "is this right" to "keep it", inside a dialog. */
export function ChangeFlow({ change, onBack, onClose, children }: FlowProps) {
    const { t } = useTranslation("router")
    const id = useId()
    const { mode } = useMode()
    const { altOrigin, armed, hold } = useFrame()
    const [typed, setTyped] = useState("")
    const [undoing, setUndoing] = useState(false)
    const kept = useCallback(() => {
        toast.success(change.done)
        onClose()
    }, [change, onClose])
    const flow = useArmedChange(change, altOrigin, kept)
    const { step } = flow

    // the dialog has its own countdown, so the bar behind it would be a second one
    useEffect(() => (flow.active ? hold() : undefined), [flow.active, hold])

    const undo = async () => {
        setUndoing(true)
        const ok = await flow.undo()
        setUndoing(false)
        if (!ok) return
        toast.success(t("change.wentBack"))
        onClose()
    }

    const asking = step === "checking" || step === "review"
    // one change waits at a time
    const busy = asking && armed && !flow.active
    const title = asking ? change.title : t(`change.title.${step}`)
    const waits = step === "applying" || step === "waiting" || step === "keeping"
    return (
        <>
            <DialogHeader className="border-0 pb-0 pe-8 text-start">
                <DialogTitle className="leading-6">{title}</DialogTitle>
                <DialogDescription className="text-text-secondary" role={asking ? undefined : "status"}>
                    {asking ? change.what
                        : step === "failed" ? flow.message
                            : t(`change.${step}`)}
                </DialogDescription>
            </DialogHeader>

            {asking && (
                <div className="space-y-4">
                    {children}
                    {flow.message && (
                        <p role="alert" className="flex gap-2.5 text-sm text-destructive-text"><Ban aria-hidden className="mt-0.5 size-4 shrink-0" /><bdi>{flow.message}</bdi></p>
                    )}
                    {!!change.changes?.length && (
                        <dl className="divide-y divide-border-subtle border-y border-border-subtle text-sm">
                            {change.changes.map((c) => (
                                <div key={c.label} className="grid grid-cols-[112px_minmax(0,1fr)] gap-3 py-2.5">
                                    <dt className="text-text-secondary">{c.label}</dt>
                                    <dd className="[overflow-wrap:anywhere]">
                                        <bdi className="block font-medium">{c.to}</bdi>
                                        <span className="block text-text-secondary"><Trans t={t} i18nKey="change.was" values={{ value: c.from }} components={{ v: <bdi /> }} /></span>
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    {flow.verdicts.length > 0 && <Notes verdicts={flow.verdicts} />}
                    {busy && <p role="status" className="flex gap-2.5 text-sm"><Info aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-text" />{t("change.wait")}</p>}
                    {!flow.refused && <p className="text-sm text-text-secondary">{t("change.undo", { count: CONFIRM_SECONDS })} {change.back}</p>}
                    {flow.asksTyped && !flow.refused && (
                        <div className="space-y-1.5">
                            <label htmlFor={id} className="text-sm font-medium">
                                <Trans t={t} i18nKey="change.type" values={{ word: WORD }} components={{ w: <span className="font-mono" dir="ltr" /> }} />
                            </label>
                            <Input id={id} dir="ltr" autoComplete="off" className="h-11 font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} />
                        </div>
                    )}
                    {mode === "advanced" && flow.ops.length > 0 && (
                        <details className="text-sm text-text-secondary">
                            <summary className="w-fit cursor-pointer rounded-sm">{t("change.steps", { count: flow.ops.length })}</summary>
                            <ol className="mt-2 list-decimal space-y-1 ps-5 font-mono text-xs" dir="ltr">
                                {flow.ops.map((op, i) => <li key={i} className="[overflow-wrap:anywhere]">{op}</li>)}
                            </ol>
                        </details>
                    )}
                </div>
            )}

            {waits && <Loader2 aria-hidden className="mx-auto my-4 size-7 animate-spin text-text-secondary motion-reduce:animate-none" />}

            {step === "pending" && (
                <div className="space-y-3">
                    <p className="text-2xl font-semibold tabular-nums" role="timer">{t("change.left", { count: flow.left })}</p>
                    <div className="h-1 overflow-hidden rounded-full bg-surface-3">
                        <Drain left={flow.left} total={CONFIRM_SECONDS} />
                    </div>
                    <p className="text-sm text-text-secondary">{change.back}</p>
                    {flow.said.length > 0 && <Notes verdicts={flow.said} />}
                    {flow.message && <p role="alert" className="text-sm text-destructive-text">{flow.message}</p>}
                </div>
            )}
            {(step === "pending" || step === "waiting") && change.newOrigin && (
                <p className="text-sm">
                    <a href={change.newOrigin + window.location.pathname} target="_blank" rel="noreferrer" className="relative tap inline-block font-medium underline underline-offset-4">{t("change.newAddress")}</a>{" "}
                    <span className="text-text-secondary">{t("change.newAddressHint")}</span>
                </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                {asking && (
                    <>
                        <Button variant="outline" onClick={onBack ?? onClose}>{onBack ? t("change.edit") : t("change.cancel")}</Button>
                        <Button
                            variant={change.removes ? "destructive" : "default"}
                            loading={step === "checking"}
                            disabled={step === "checking" || busy || flow.refused || (flow.asksTyped && typed !== WORD)}
                            onClick={() => void flow.start(flow.asksTyped)}
                        >
                            {change.go}
                        </Button>
                    </>
                )}
                {step === "pending" && (
                    <>
                        <Button variant="outline" loading={undoing} onClick={() => void undo()}>{t("change.undoNow")}</Button>
                        <Button disabled={undoing} onClick={() => void flow.keep()}>{t("change.keep")}</Button>
                    </>
                )}
                {(step === "waiting" || step === "back" || step === "failed") && (
                    <Button variant="outline" onClick={onClose}>{t("change.close")}</Button>
                )}
            </div>
        </>
    )
}

/** A change without a form in front of it, such as "Use for home". */
export function ChangeDialog({ change, onClose, children }: { change: Change | null; onClose: () => void; children?: ReactNode }) {
    return (
        <Dialog open={change !== null} onOpenChange={(open) => !open && onClose()}>
            {change && (
                <DialogContent className="max-w-[480px]">
                    <ChangeFlow change={change} onClose={onClose}>{children}</ChangeFlow>
                </DialogContent>
            )}
        </Dialog>
    )
}
