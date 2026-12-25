import { useState, type ComponentProps, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { CalendarDays, CircleAlert, Infinity as NoEnd, Undo2 } from "lucide-react"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@nasnet-community/ui"
import { dayText, endOfDay, extendDay, type Day, type Term } from "@/lib/calendar"
import { ltr } from "@/lib/net-format"
import { cn } from "@/lib/utils"
import { DayCalendar } from "./day-calendar"
import type { Tone } from "./limits"

const BAR: Record<Tone, string> = { ok: "bg-success", warn: "bg-warning", bad: "bg-destructive" }

interface MeterProps {
    percent: number
    tone: Tone
    label: string
    /** What a reset that isn't saved yet takes away. */
    was?: number
    className?: string
}

export function Meter({ percent, tone, label, was, className }: MeterProps) {
    return (
        <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className={cn("relative h-1.5 overflow-hidden rounded-full bg-surface-3", className)}>
            {was !== undefined && (
                <span aria-hidden className="absolute inset-y-0 start-0 bg-[repeating-linear-gradient(135deg,var(--border-strong)_0_2px,transparent_2px_5px)]" style={{ width: `${was}%` }} />
            )}
            <span aria-hidden className={cn("absolute inset-y-0 start-0 rounded-full transition-[width] duration-(--dur-slow) motion-reduce:transition-none", BAR[tone])} style={{ width: `${percent}%` }} />
        </div>
    )
}

export const BOX = "flex h-11 min-w-0 items-center rounded-md border border-input bg-surface has-[input:focus-visible,button[data-day-button]:focus-visible]:border-ring has-[input:focus-visible,button[data-day-button]:focus-visible]:ring-[3px] has-[input:focus-visible,button[data-day-button]:focus-visible]:ring-ring/30 md:h-9"

/** The kit lays every field out from the left, which is right for addresses only. */
export const FROM_START = "rtl:text-right"

export function BoxInput({ className, ...props }: ComponentProps<"input">) {
    return <input className={cn(FROM_START, "h-full min-w-0 flex-1 rounded-md bg-transparent pl-3 pr-1 text-base outline-none placeholder:text-muted-foreground rtl:pl-1 rtl:pr-3 md:text-sm", className)} {...props} />
}

/** In a changed field: what it was, and the way back. */
export function Was({ value, onUndo }: { value: string; onUndo: () => void }) {
    const { t } = useTranslation("homeVpn")
    const label = t("edit.undo", { value })
    return (
        <>
            <span className="min-w-0 truncate ps-1 text-sm text-muted-foreground tabular-nums">{t("edit.was", { value })}</span>
            <button type="button" aria-label={label} title={label} onClick={onUndo} className="me-0.5 inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 md:size-7">
                <Undo2 aria-hidden className="size-3.5" />
            </button>
        </>
    )
}

/** Next to a label whose field was changed. */
export const Edited = ({ className }: { className?: string }) => <span aria-hidden className={cn("ms-1.5 inline-block size-1.5 shrink-0 rounded-full bg-info", className)} />

/** No limit, no end: pressed while the field holds nothing. */
export function NoneButton({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
    return (
        <button
            type="button"
            aria-pressed={on}
            aria-label={label}
            title={label}
            onClick={onClick}
            className={cn(
                "inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 md:size-9",
                on ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
        >
            <NoEnd aria-hidden className="size-[18px]" />
        </button>
    )
}

export function Chips({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
    return <div role="group" aria-label={label} className={cn("flex gap-2", className)}>{children}</div>
}

export function Chip({ className, ...props }: ComponentProps<"button">) {
    return (
        <button
            type="button"
            className={cn("inline-flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-full border border-border px-1.5 text-sm font-medium whitespace-nowrap text-text-secondary outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 md:min-h-8", className)}
            {...props}
        />
    )
}

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
    return (
        <p id={id} role="alert" className="flex gap-1.5 text-sm leading-[1.125rem] text-destructive-text">
            <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>{children}</span>
        </p>
    )
}

const TERMS: Term[] = [{ days: 7 }, { days: 30 }, { days: 90 }, { years: 1 }]

export function TermChips({ day, onPick, className }: { day: Day | ""; onPick: (day: Day) => void; className?: string }) {
    const { t } = useTranslation("homeVpn")
    return (
        <Chips label={t("day.extend")} className={className}>
            {TERMS.map((term) => {
                const to = extendDay(day, term)
                return (
                    <Chip key={term.days ?? "year"} title={t("day.to", { date: dayText(endOfDay(to)!) })} onClick={() => onPick(to)}>
                        {term.days ? t("day.plusDays", { count: term.days, n: ltr(`+${term.days}`) }) : t("day.plusYear", { n: ltr("+1") })}
                    </Chip>
                )
            })}
        </Chips>
    )
}

interface DayFieldProps {
    id: string
    label: string
    value: Day | ""
    saved?: Day | ""
    onChange: (day: Day | "") => void
    describedBy?: string
    bad?: boolean
    /** Shown instead of the calendar's icon. */
    end?: ReactNode
    className?: string
}

export function DayField({ id, label, value, saved, onChange, describedBy, bad, end, className }: DayFieldProps) {
    const { t } = useTranslation("homeVpn")
    const [open, setOpen] = useState(false)
    return (
        // Modal, so a click beside it closes the calendar and not the dialog with what was typed.
        <Popover modal open={open} onOpenChange={setOpen}>
            <PopoverAnchor asChild>
                <div className={cn(BOX, "flex-1", bad && "border-destructive", className)}>
                    <PopoverTrigger asChild>
                        <button
                            id={id}
                            type="button"
                            data-day-button
                            data-value={value}
                            aria-label={`${label}: ${value ? dayText(endOfDay(value)!) : t("limit.noEnd")}`}
                            aria-describedby={describedBy}
                            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-3 pe-2.5 text-start text-base tabular-nums outline-none hover:bg-accent md:text-sm"
                        >
                            <span className={cn("whitespace-nowrap", !value && "text-muted-foreground", bad && "text-destructive-text")}>{value ? dayText(endOfDay(value)!, "short") : t("limit.noEnd")}</span>
                            {!end && <CalendarDays aria-hidden className="ms-auto size-4 shrink-0 text-muted-foreground" />}
                        </button>
                    </PopoverTrigger>
                    {end}
                </div>
            </PopoverAnchor>
            <PopoverContent
                align="start"
                collisionPadding={8}
                aria-label={t("day.choose")}
                className="max-h-(--radix-popover-content-available-height) w-[min(calc(100vw-16px),344px)] overflow-y-auto p-2 md:w-[304px] md:p-3"
                // On the day, not on the first arrow. Any earlier, and the dialog around it takes the focus back.
                onOpenAutoFocus={(e) => {
                    e.preventDefault()
                    ;(e.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-day][tabindex='0']")?.focus({ preventScroll: true })
                }}
            >
                <DayCalendar value={value} saved={saved} onPick={(day) => { onChange(day); setOpen(false) }} />
            </PopoverContent>
        </Popover>
    )
}
