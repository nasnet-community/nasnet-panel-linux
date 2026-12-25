import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { useTranslation } from "react-i18next"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { addDays, calendar, dayOf, dayText, daysBetween, endOfDay, weekday, type Day } from "@/lib/calendar"
import { cn } from "@/lib/utils"

interface DayCalendarProps {
    value: Day | ""
    /** The day that is saved, marked while another one is set. */
    saved?: Day | ""
    onPick: (day: Day) => void
}

/** Shades the days from today to the last one, and says how far off that is. */
export function DayCalendar({ value, saved = "", onPick }: DayCalendarProps) {
    const { t, i18n } = useTranslation("homeVpn")
    const cal = calendar()
    const rtl = i18n.dir() === "rtl"
    const [today] = useState(() => dayOf(Date.now()))
    const [focus, setFocus] = useState<Day>(value > today ? value : today)
    const [pointed, setPointed] = useState<Day | null>(null)
    const follow = useRef(false) // the keys take the focus along, a click on a month's arrow keeps it there
    const grid = useRef<HTMLTableElement>(null)

    useEffect(() => {
        if (follow.current) grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus()
    }, [focus])

    const move = (day: Day) => {
        const to = day < today ? today : day
        follow.current = true
        setFocus(to)
        setPointed(to)
    }
    const turn = (by: number) => {
        const day = cal.shiftMonth(focus, by)
        const to = day < today ? today : day
        // Back at this month the arrow goes dead under the focus.
        follow.current = by < 0 && cal.monthStart(to) <= today
        setFocus(to)
        setPointed(null)
    }
    const onKey = (e: KeyboardEvent) => {
        const ahead = rtl ? -1 : 1
        const start = addDays(focus, -((weekday(focus) - cal.firstDay + 7) % 7))
        const to = {
            ArrowRight: () => addDays(focus, ahead),
            ArrowLeft: () => addDays(focus, -ahead),
            ArrowDown: () => addDays(focus, 7),
            ArrowUp: () => addDays(focus, -7),
            Home: () => start,
            End: () => addDays(start, 6),
            PageDown: () => cal.shiftMonth(focus, e.shiftKey ? 12 : 1),
            PageUp: () => cal.shiftMonth(focus, e.shiftKey ? -12 : -1),
        }[e.key]
        if (!to) return
        e.preventDefault()
        move(to())
    }

    const end = pointed ?? value
    const left = end ? daysBetween(today, end) : -1
    const near = left <= 7
    const weeks = cal.grid(focus)
    const days = weeks.flat().filter((d) => d !== null)
    const [Prev, Next] = rtl ? [ChevronRight, ChevronLeft] : [ChevronLeft, ChevronRight]
    const note = !end ? t("day.pick") : left === 0 ? t("day.today") : left > 0 ? t("day.in", { count: left }) : t("day.ago", { count: -left })

    return (
        <div>
            <div className="flex items-center justify-between gap-2 ps-1">
                <span aria-live="polite" className="text-base font-semibold">{cal.title(focus)}</span>
                <div className="flex gap-0.5">
                    <Button variant="ghost" size="icon" className="size-11 md:size-8" aria-label={t("day.prev")} disabled={cal.monthStart(focus) <= today} onClick={() => turn(-1)}><Prev aria-hidden /></Button>
                    <Button variant="ghost" size="icon" className="size-11 md:size-8" aria-label={t("day.next")} onClick={() => turn(1)}><Next aria-hidden /></Button>
                </div>
            </div>
            <table ref={grid} role="grid" aria-label={cal.title(focus)} className="mt-1 w-full table-fixed border-collapse" onMouseLeave={() => setPointed(null)}>
                <thead>
                    <tr>{cal.weekdays().map((d) => <th key={d.long} scope="col" abbr={d.long} className="h-6 text-center text-xs font-medium text-muted-foreground">{d.short}</th>)}</tr>
                </thead>
                <tbody>
                    {weeks.map((week, i) => (
                        <tr key={i}>
                            {week.map((day, j) => {
                                if (!day) return <td key={j} />
                                const past = day < today
                                const set = day === value
                                const old = day === saved && saved !== value
                                const inRun = left >= 0 && !past && day <= end
                                return (
                                    <td
                                        key={day}
                                        role="gridcell"
                                        aria-selected={set}
                                        className={cn(
                                            "relative h-[46px] p-0 text-center md:h-[38px]",
                                            inRun && "before:absolute before:inset-y-1 before:content-['']",
                                            inRun && (near ? "before:bg-warning-soft" : "before:bg-accent"),
                                            inRun && (day === today ? "before:start-1/2" : "before:start-0"),
                                            inRun && (day === end ? "before:end-1/2" : "before:end-0"),
                                            inRun && day !== today && (j === 0 || day === days[0]) && "before:rounded-s-lg",
                                            inRun && day !== end && (j === 6 || day === days.at(-1)) && "before:rounded-e-lg",
                                        )}
                                    >
                                        <button
                                            type="button"
                                            data-day={day}
                                            tabIndex={day === focus ? 0 : -1}
                                            aria-label={old ? t("day.saved", { day: cal.label(day) }) : cal.label(day)}
                                            aria-disabled={past || undefined}
                                            aria-current={day === today ? "date" : undefined}
                                            onClick={() => { if (!past) onPick(day) }}
                                            onKeyDown={onKey}
                                            onMouseEnter={() => { if (!past) setPointed(day) }}
                                            className={cn(
                                                "relative z-1 inline-flex h-10 w-full max-w-11 items-center justify-center rounded-md border border-transparent text-sm tabular-nums outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 md:h-[30px] md:max-w-9",
                                                set ? past ? "border-destructive text-destructive-text" : "bg-primary font-semibold text-primary-foreground"
                                                    : past ? "cursor-not-allowed text-muted-foreground opacity-50"
                                                        : "hover:bg-accent",
                                                !set && day === pointed && "border-border-strong",
                                                old && "border-dashed border-border-strong",
                                                day === today && "font-semibold after:absolute after:bottom-1 after:left-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full after:bg-current after:content-['']",
                                            )}
                                        >
                                            {cal.dayNumber(day)}
                                        </button>
                                    </td>
                                )
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
            <p aria-live="polite" className="mt-1 flex items-baseline justify-between gap-3 border-t border-border px-1 pt-2 text-sm tabular-nums">
                <span className="truncate font-semibold">{end ? dayText(endOfDay(end)!) : null}</span>
                <span className={cn("shrink-0", !end || !near ? "text-text-secondary" : left < 0 ? "text-destructive-text" : "text-warning-text")}>{note}</span>
            </p>
        </div>
    )
}
