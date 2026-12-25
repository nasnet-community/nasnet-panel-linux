import { useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RotateCcw, Trash2, Undo2 } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { limit as sizeOfLimit, size } from "@/components/dashboard/format"
import { dayOf, dayText, daysBetween, extendDay, type Day } from "@/lib/calendar"
import { latin } from "@/lib/net-format"
import { cn } from "@/lib/utils"
import type { HomeVPNPerson } from "@/lib/types/home-vpn"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { BOX, BoxInput, Chip, Chips, DayField, Edited, FieldError, Meter, NoneButton, TermChips, Was } from "./limit-parts"
import { addGigabytes, draftOf, readDraft, readLimit, usedPercent, usedTone, type Draft } from "./limits"
import { stoppedWords } from "./story"
import { useChangePerson, useRemovePerson, useTurnPerson } from "./use-actions"

const GIGABYTES = [10, 20, 50, 100]
const LABEL = "flex items-center text-sm font-medium text-text-secondary md:w-[72px] md:shrink-0"
const ROW = "flex flex-col gap-1.5 md:flex-row md:items-center md:gap-2.5"
const UNDER = "md:ms-[82px]"
const USED = { ok: "text-foreground", warn: "text-warning-text", bad: "text-destructive-text" }

interface EditDialogProps {
    person: HomeVPNPerson
    /** They get switched on too, once nothing stops them. */
    turnOn?: boolean
    now: number
    onClose: () => void
}

/** Name, limit and last day in one go. Nothing counts before Save, and a changed field says what it was. */
export function EditDialog({ person: p, turnOn = false, now, onClose }: EditDialogProps) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const start = draftOf(p)
    const [draft, setDraft] = useState<Draft>(start)
    const [tried, setTried] = useState(false)
    // They should be switched on, and what is typed doesn't let them in.
    const [stuck, setStuck] = useState(false)
    const [asking, setAsking] = useState(false)
    const last = useRef<{ gb: string; day: Day | "" }>({ gb: "", day: "" })
    const { busy, change } = useChangePerson(p)
    const { busy: removing, remove } = useRemovePerson(p)
    const { turn } = useTurnPerson(p)
    const set = (some: Partial<Draft>) => setDraft((d) => ({ ...d, ...some }))
    const { gb, day, reset } = draft
    const read = readDraft(p, draft, now, p.on || turnOn)
    const { limit, used } = read
    const percent = usedPercent(used, limit)
    const tone = limit ? usedTone(percent) : "ok"
    const name = draft.name.trim() || p.name
    const noName = tried && !draft.name.trim()

    // Asked in here: a second dialog on top would fight this one for the focus.
    if (asking) return (
        <ChangeDialog
            title={t("person.removeTitle", { name: p.name })}
            desc={t("person.removeSub")}
            save={t("person.remove", { name: p.name })}
            danger
            busy={removing}
            className="md:max-w-[520px]"
            onSave={() => { if (!removing) void remove().then((gone) => { if (gone) onClose() }) }}
            onClose={() => setAsking(false)}
        >
            {null}
        </ChangeDialog>
    )

    const save = async () => {
        if (busy) return
        setTried(true)
        if (!draft.name.trim() || read.badLimit || read.badDay) return
        if (turnOn && !read.lets && !read.nameChanged) return setStuck(true)
        const changes = {
            ...(read.nameChanged && { name }),
            ...(read.limitChanged && { limit_bytes: limit }),
            ...(read.dayChanged && (read.endsAt ? { ends_at: read.endsAt } : { no_end: true })),
            ...(reset && { reset_used: true }),
        }
        if (!Object.keys(changes).length) return onClose()
        const saved = await change(changes)
        if (!saved) return
        if (turnOn && !saved.on && !saved.stopped) turn(true)
        onClose()
    }
    const noLimit = () => {
        if (!gb.trim()) return set({ gb: last.current.gb || start.gb || "10" })
        last.current.gb = gb
        set({ gb: "" })
    }
    const noEnd = () => {
        if (!day) return set({ day: last.current.day > dayOf(now) ? last.current.day : extendDay("", { days: 30 }, now) })
        last.current.day = day
        set({ day: "" })
    }

    const oldLimit = p.limit_bytes ? sizeOfLimit(p.limit_bytes) : t("limit.none")
    const oldDay = p.ends_at ? dayText(p.ends_at, "short") : t("limit.noEnd")
    const left = read.endsAt ? daysBetween(dayOf(now), dayOf(read.endsAt)) : null
    const ends = left === null ? t("limit.noEnd") : read.ended ? t("limit.ended") : left <= 0 ? t("limit.endsToday") : t("limit.daysLeft", { count: left })
    const resetLabel = reset ? t("edit.undo", { value: size(p.used_bytes) }) : t("edit.reset")
    const works = <p className="text-sm text-success-text">{t("edit.works", { name })}</p>
    const warns = p.stopped === "limit" && read.full ? t("edit.stillFull") : read.stops ? t("edit.stops", { used: size(used) }) : ""

    return (
        <ChangeDialog
            title={t("edit.title", { name: p.name })}
            desc={p.shared ? t("edit.shared") : undefined}
            save={t("edit.save")}
            busy={busy}
            onSave={() => void save()}
            onClose={onClose}
            className="md:max-w-[520px]"
            extra={(
                <Button type="button" variant="ghost" className="text-destructive-text hover:text-destructive-text max-md:w-full sm:-ms-3" onClick={() => setAsking(true)}>
                    <Trash2 aria-hidden />{t("person.remove", { name: p.name })}
                </Button>
            )}
        >
            {p.stopped && (
                <p className="-mt-3 flex items-center gap-2 text-sm font-medium text-warning-text">
                    <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />{stoppedWords(p)}
                </p>
            )}
            <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-name`} className="flex items-center text-sm font-medium text-text-secondary">{t("people.name")}{read.nameChanged && <Edited />}</label>
                <div className={cn(BOX, noName && "border-destructive")}>
                    <BoxInput id={`${id}-name`} dir="auto" autoComplete="off" maxLength={64} value={draft.name} aria-invalid={noName || undefined} aria-describedby={noName ? `${id}-name-error` : undefined} onChange={(e) => set({ name: e.target.value })} />
                    {read.nameChanged && <Was value={p.name} onUndo={() => set({ name: p.name })} />}
                </div>
                {noName && <FieldError id={`${id}-name-error`}>{t("add.noName")}</FieldError>}
            </div>

            <section aria-labelledby={`${id}-traffic`} className="flex flex-col gap-2.5 border-t border-border pt-4">
                <div className="flex min-h-8 items-center justify-between gap-3">
                    <h3 id={`${id}-traffic`} className="text-base font-semibold">{t("edit.traffic")}</h3>
                    <Button type="button" variant="ghost" size="icon" className="-me-2 size-11 md:size-8" aria-label={resetLabel} title={resetLabel} disabled={!reset && !p.used_bytes} onClick={() => set({ reset: !reset })}>
                        {reset ? <Undo2 aria-hidden /> : <RotateCcw aria-hidden />}
                    </Button>
                </div>
                {limit > 0 && <Meter percent={percent} tone={tone} label={t("edit.traffic")} was={reset ? usedPercent(p.used_bytes, limit) : undefined} className="h-2" />}
                <p className="flex min-w-0 items-center gap-1.5 text-sm text-text-secondary tabular-nums">
                    {reset && <Edited className="ms-0" />}
                    <span className={cn("font-semibold", USED[tone])}>{limit ? t("edit.usedOf", { used: size(used), limit: sizeOfLimit(limit) }) : t("edit.used", { used: size(used) })}</span>
                    {reset && <span className="truncate text-muted-foreground">{t("edit.was", { value: size(p.used_bytes) })}</span>}
                </p>
                <div className={ROW}>
                    <label htmlFor={`${id}-limit`} className={LABEL}>{t("edit.limit")}{read.limitChanged && <Edited />}</label>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        <div className={cn(BOX, "flex-1", read.badLimit && "border-destructive")}>
                            <BoxInput id={`${id}-limit`} dir="ltr" inputMode="decimal" autoComplete="off" placeholder={t("limit.none")} value={gb} aria-invalid={read.badLimit || undefined} aria-describedby={`${id}-limit-says`} onChange={(e) => set({ gb: latin(e.target.value) })} />
                            <span className="shrink-0 ps-1 pe-2 text-sm text-text-secondary">GB</span>
                            {read.limitChanged && <Was value={oldLimit} onUndo={() => set({ gb: start.gb })} />}
                        </div>
                        <NoneButton on={!gb.trim()} label={t("limit.none")} onClick={noLimit} />
                    </div>
                </div>
                {gb.trim() && (
                    <Chips label={t("edit.addTo")} className={UNDER}>
                        {GIGABYTES.map((n) => {
                            const to = addGigabytes(gb, n, p.limit_bytes)
                            return <Chip key={n} title={t("edit.plusTo", { total: sizeOfLimit(readLimit(to) ?? 0) })} onClick={() => set({ gb: to })}><bdi dir="ltr">+{n} GB</bdi></Chip>
                        })}
                    </Chips>
                )}
                <div id={`${id}-limit-says`} className={cn(UNDER, "empty:hidden")}>
                    {read.badLimit ? <FieldError id={`${id}-limit-error`}>{t("limit.wrong")}</FieldError>
                        : stuck && read.full ? <FieldError id={`${id}-limit-error`}>{t("edit.stillFull")}</FieldError>
                        : p.stopped === "limit" && read.lets ? works
                            : warns ? <p className="text-sm text-warning-text">{warns}</p> : null}
                </div>
            </section>

            <section aria-labelledby={`${id}-end`} className="flex flex-col gap-2.5 border-t border-border pt-4">
                <div className="flex min-h-8 items-center justify-between gap-3">
                    <h3 id={`${id}-end`} className="text-base font-semibold">{t("limit.end")}</h3>
                    <span className={cn("text-base font-semibold tabular-nums", left === null ? "text-muted-foreground" : read.ended ? "text-destructive-text" : left <= 7 && "text-warning-text")}>{ends}</span>
                </div>
                <div className={ROW}>
                    <label htmlFor={`${id}-day`} className={LABEL}>{t("edit.endsOn")}{read.dayChanged && <Edited />}</label>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        <DayField
                            id={`${id}-day`}
                            label={t("edit.endsOn")}
                            value={day}
                            saved={start.day}
                            bad={read.badDay}
                            describedBy={`${id}-day-says`}
                            onChange={(to) => set({ day: to })}
                            end={read.dayChanged ? <><span className="flex-1" /><Was value={oldDay} onUndo={() => set({ day: start.day })} /></> : undefined}
                        />
                        <NoneButton on={!day} label={t("limit.noEnd")} onClick={noEnd} />
                    </div>
                </div>
                <TermChips day={day} onPick={(to) => set({ day: to })} className={UNDER} />
                <div id={`${id}-day-says`} className={cn(UNDER, "empty:hidden")}>
                    {read.badDay || (stuck && read.ended) ? <FieldError id={`${id}-day-error`}>{t("limit.passed")}</FieldError>
                        : p.stopped === "ended" && read.lets ? works : null}
                </div>
            </section>
        </ChangeDialog>
    )
}
