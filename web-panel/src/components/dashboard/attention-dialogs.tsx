import { useId, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { queryKeys, useAddData, useAuditLogs, useExtendSubscription, useSubscription } from "@/lib/queries"
import { deriveSubscription } from "@/lib/subscription-derived"
import type { PersonAttention } from "@/lib/types/setup"
import { cn } from "@/lib/utils"
import { day, limit, ltr, size } from "./format"
import { useNow } from "./use-clock"

const DAY = 86_400_000
const GB = 1024 ** 3
const CHOICES = { renew: [30, 60, 90], addData: [10, 25, 50, 100] }
const MOST = { renew: 3650, addData: 100_000 }

interface AttentionDialogProps {
    kind: "renew" | "addData"
    person: PersonAttention
    open: boolean
    onOpenChange: (open: boolean) => void
}

/** Renew or add data, with what this person got last time filled in. */
export function AttentionDialog({ kind, person, open, onOpenChange }: AttentionDialogProps) {
    const { t } = useTranslation("dashboard")
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t(`dialog.${kind}.title`, { name: person.name })}</DialogTitle>
                    <DialogDescription>{t(`dialog.${kind}.lead`)}</DialogDescription>
                </DialogHeader>
                {open && <Loader kind={kind} person={person} onDone={() => onOpenChange(false)} />}
            </DialogContent>
        </Dialog>
    )
}

/** "30 days" and "+5 GB" are how the log keeps them. */
function lastAmount(text: string | undefined): number | undefined {
    const n = Number(text?.match(/\d+(\.\d+)?/)?.[0])
    return n > 0 ? n : undefined
}

function Loader({ kind, person, onDone }: { kind: "renew" | "addData"; person: PersonAttention; onDone: () => void }) {
    const { data: sub, isPending } = useSubscription(person.subscription_id)
    const log = useAuditLogs({ action: kind === "renew" ? "subscription.extend" : "subscription.add_data", entity_type: "subscription", entity_id: person.subscription_id, limit: 1 })
    if (isPending || log.isPending) return <div role="status" className="space-y-4"><Skeleton className="h-9" /><Skeleton className="h-10" /><Skeleton className="h-14" /></div>

    const d = deriveSubscription(sub)
    const last = lastAmount(log.data?.data?.[0]?.new_values)
    const now = {
        end: d?.effectiveEndDate ?? person.ends_at ?? undefined,
        limit: d?.effectiveDataLimit || person.limit_bytes || 0,
        used: sub?.data_used ?? (person.limit_bytes ?? 0) - (person.left_bytes ?? 0),
    }
    // Without a last time: as long, or as much, as the plan they started with.
    const plan = kind === "renew"
        ? Math.round((Date.parse(now.end ?? "") - Date.parse(sub?.start_date ?? "")) / DAY)
        : Math.round(now.limit / GB)
    const sane = plan > 0 && plan <= (kind === "renew" ? 366 : 1000) ? plan : CHOICES[kind][0]
    return <AmountForm kind={kind} id={person.subscription_id} start={last ?? sane} now={now} onDone={onDone} />
}

interface AmountFormProps {
    kind: "renew" | "addData"
    id: number
    start: number
    now: { end?: string; limit: number; used: number }
    onDone: () => void
}

function AmountForm({ kind, id, start, now, onDone }: AmountFormProps) {
    const { t } = useTranslation("dashboard")
    const today = useNow(60_000)
    const field = useId()
    const qc = useQueryClient()
    const extend = useExtendSubscription()
    const add = useAddData()
    const [value, setValue] = useState(String(start))
    const n = Number(value)
    const whole = kind === "renew"
    const valid = value.trim() !== "" && Number.isFinite(n) && n > 0 && n <= MOST[kind] && (!whole || Number.isInteger(n))
    const choices = [...new Set([...CHOICES[kind], start])].sort((a, b) => a - b)
    const pending = extend.isPending || add.isPending

    // The panel counts from the old end, also when that is long ago.
    const newEnd = kind === "renew" && now.end && valid ? Date.parse(now.end) + n * DAY : undefined
    const tooShort = newEnd !== undefined && newEnd < today
    const needed = now.end ? Math.ceil((today - Date.parse(now.end)) / DAY) : 0
    const newLimit = now.limit + (valid ? n * GB : 0)

    const send = () => {
        const done = { onSuccess: () => { void qc.invalidateQueries({ queryKey: queryKeys.serverOverview() }); onDone() } }
        if (kind === "renew") extend.mutate({ id, days: n }, done)
        else add.mutate({ id, amountGb: n }, done)
    }
    return (
        <form
            className="space-y-5"
            onSubmit={(e) => { e.preventDefault(); if (valid && !tooShort && !pending) send() }}
        >
            <div className="space-y-2">
                <Label htmlFor={field}>{t(`dialog.${kind}.label`)}</Label>
                <div role="group" aria-label={t(`dialog.${kind}.label`)} className="flex flex-wrap gap-2">
                    {choices.map((c) => (
                        <Button key={c} type="button" variant="outline" aria-pressed={n === c} onClick={() => setValue(String(c))} className={cn("min-w-16 max-sm:h-11", n === c && "border-primary ring-1 ring-primary")}>
                            {t(`dialog.${kind}.amount`, { count: c, n: String(c), size: ltr(`${c} GB`) })}
                        </Button>
                    ))}
                </div>
                <div className="relative">
                    <Input id={field} type="number" inputMode={whole ? "numeric" : "decimal"} min={whole ? 1 : 0.1} step={whole ? 1 : "any"} value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid || tooShort} className="pe-14" />
                    <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{t(`dialog.${kind}.unit`)}</span>
                </div>
                {tooShort && <p role="alert" className="text-sm text-destructive-text">{t("dialog.renew.tooShort", { count: needed, n: String(needed) })}</p>}
            </div>
            {(kind === "renew" ? !!now.end : now.limit > 0) && (
                <dl className="grid gap-x-4 gap-y-2.5 rounded-lg sm:grid-cols-2 bg-surface-alt px-4 py-3 text-sm">
                    <div>
                        <dt className="text-xs text-muted-foreground">{t("dialog.now")}</dt>
                        <dd>{kind === "renew" ? t(Date.parse(now.end!) < today ? "dialog.renew.ended" : "dialog.renew.ends", { day: day(now.end!) }) : t("dialog.addData.left", { left: size(Math.max(0, now.limit - now.used)), limit: limit(now.limit) })}</dd>
                    </div>
                    <div>
                        <dt className="text-xs text-muted-foreground">{t("dialog.after")}</dt>
                        <dd className="font-semibold">
                            {!valid || tooShort ? t("none") : kind === "renew" ? t("dialog.renew.ends", { day: day(newEnd!) }) : t("dialog.addData.left", { left: size(Math.max(0, newLimit - now.used)), limit: limit(newLimit) })}
                        </dd>
                    </div>
                </dl>
            )}
            <DialogFooter className="max-sm:gap-2">
                <Button type="button" variant="outline" className="max-sm:h-11" onClick={onDone}>{t("dialog.cancel")}</Button>
                <Button type="submit" className="max-sm:h-11" disabled={!valid || tooShort || pending}>
                    {valid ? t(`dialog.${kind}.submit`, { count: n, n: String(n), size: ltr(`${n} GB`) }) : t(`attention.${kind}`)}
                </Button>
            </DialogFooter>
        </form>
    )
}
