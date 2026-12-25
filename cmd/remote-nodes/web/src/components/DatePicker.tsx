import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useLang } from '../i18n'
import { calendarFor, addDays, daysBetween, isDay, weekday, type Day } from '../lib/calendar'
import { endOfDay, today } from '../lib/subscriptions'
import { CalendarDays, ChevronLeft, ChevronRight } from './icons'
import { FIELD, cx } from './ui'

/**
 * A day, picked on the calendar of the page's language: the Persian one in Persian, with Saturday
 * first and Persian digits, and the Gregorian one in English. The value is always a Gregorian day
 * ("2026-12-15"), so the rest of the page doesn't care which calendar was on the screen.
 */
export function DatePicker({
  id,
  value,
  onChange,
  min,
  placeholder,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
}: {
  id?: string
  value: Day | ''
  onChange: (day: Day) => void
  /** the earliest day that can be picked */
  min?: Day
  /** what the field says while it is empty */
  placeholder: string
  'aria-describedby'?: string
  'aria-invalid'?: true
}) {
  const { fmt } = useLang()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const shown = value && isDay(value) ? endOfDay(value) : null

  return (
    <div className="flex flex-col">
      <button
        ref={trigger}
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        data-value={value}
        onClick={() => setOpen(!open)}
        className={cx(FIELD, 'flex h-11 items-center justify-between gap-2 px-3 text-start sm:h-9')}
      >
        <span className={cx('truncate', !shown && 'text-muted-foreground')}>{shown ? fmt.date(shown) : placeholder}</span>
        <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <CalendarPopover
          anchor={trigger}
          value={value}
          min={min}
          onPick={(day) => {
            onChange(day)
            setOpen(false)
            trigger.current?.focus()
          }}
          onClose={(back) => {
            setOpen(false)
            if (back) trigger.current?.focus()
          }}
        />
      )}
    </div>
  )
}

interface Place {
  top: number
  left: number
  width: number
}

/**
 * The calendar itself, floating over the page beside the field it opens from: under it, or over it
 * when there is no room below, and never past the window's edges. It is fixed to the window rather
 * than laid out in the dialog, so the dialog neither grows nor clips it; it stays in the dialog's
 * markup, so the dialog's focus trap and its clicks still count it as inside.
 *
 * It shades the run of days from today to the end: to the day set, or to the day the pointer or the
 * keyboard is on, before it is picked. Its foot says that day and how far off it is. It works from
 * the keyboard as a date grid should: arrows by day and week (mirrored right to left), Page Up and
 * Down by month, Shift with them by year, Home and End for the week's ends, Enter to pick, Tab
 * around its own buttons, Escape to close it without closing the dialog around it.
 */
export function CalendarPopover({
  anchor,
  value,
  saved = '',
  min,
  onPick,
  onClose,
}: {
  /** what it opens from; a click in it is not a click away */
  anchor: RefObject<HTMLElement>
  value: Day | ''
  /** the day as the hub has it, marked while another is set */
  saved?: Day | ''
  /** the earliest day that can be picked */
  min?: Day
  onPick: (day: Day) => void
  /** `back`: the focus goes back to the field (Escape); a click away leaves it where it went */
  onClose: (back: boolean) => void
}) {
  const { t, fmt, lang } = useLang()
  const cal = calendarFor(lang)
  const rtl = lang === 'fa'
  const now = today()
  const first = min && now < min ? min : now
  const set = value && isDay(value) ? value : null
  // the day the keyboard is on; the month shown is the one it falls in. A day set that has passed opens on today.
  const [focus, setFocus] = useState<Day>(() => (set && set >= first ? set : first))
  // moved with the keys: the run and the foot show the keyboard's day, as they show the pointer's
  const [keyed, setKeyed] = useState(false)
  // the focus follows the keyboard's day on opening and on each key; a click on a month's arrow keeps it there
  const follow = useRef(true)
  const [hover, setHover] = useState<Day | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLTableElement>(null)

  const reposition = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect()
    const el = box.current
    if (!a || !el) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const width = Math.min(vw - 16, vw < 640 ? 344 : 304)
    const height = el.offsetHeight
    const below = a.bottom + 6
    const above = a.top - 6 - height
    const up = below + height > vh - 8 && above >= 8
    const top = up ? above : Math.max(8, Math.min(below, vh - 8 - height))
    // lined up with the field's start edge: its left, or its right when the page runs right to left
    const left = Math.max(8, Math.min(rtl ? a.right - width : a.left, vw - 8 - width))
    setPlace((p) => (p && p.top === top && p.left === left && p.width === width ? p : { top, left, width }))
  }, [anchor, rtl])

  // after every render: a month of six weeks is taller than one of five
  useLayoutEffect(reposition)

  useEffect(() => {
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [reposition])

  // a click anywhere else closes it
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const at = e.target as Node
      if (!box.current?.contains(at) && !anchor.current?.contains(at)) onClose(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [anchor, onClose])

  // the keyboard's day takes the focus once the grid shows it where it belongs
  useEffect(() => {
    if (follow.current && place) grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus({ preventScroll: true })
  }, [focus, place])

  const blocked = (day: Day) => day < first
  const move = (day: Day) => {
    follow.current = true
    setFocus(day < first ? first : day)
    setHover(null)
    setKeyed(true)
  }
  const turn = (by: number) => {
    const day = cal.shiftMonth(focus, by)
    follow.current = false
    setFocus(day < first ? first : day)
    setKeyed(false)
  }
  const pick = (day: Day) => {
    if (!blocked(day)) onPick(day)
  }

  const onDayKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const ahead = rtl ? -1 : 1
    const weekStart = addDays(focus, -((weekday(focus) - cal.firstDay + 7) % 7))
    const go: Record<string, () => Day> = {
      ArrowRight: () => addDays(focus, ahead),
      ArrowLeft: () => addDays(focus, -ahead),
      ArrowDown: () => addDays(focus, 7),
      ArrowUp: () => addDays(focus, -7),
      Home: () => weekStart,
      End: () => addDays(weekStart, 6),
      PageDown: () => cal.shiftMonth(focus, e.shiftKey ? 12 : 1),
      PageUp: () => cal.shiftMonth(focus, e.shiftKey ? -12 : -1),
    }
    if (go[e.key]) {
      e.preventDefault()
      move(go[e.key]())
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      pick(focus)
    }
  }

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      // the calendar closes; the dialog it sits in stays
      e.preventDefault()
      e.stopPropagation()
      onClose(true)
    } else if (e.key === 'Tab' && box.current) {
      // round its own buttons: the dialog's trap would send the focus back to the dialog's first field
      const items = [...box.current.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"])')]
      const at = items.indexOf(document.activeElement as HTMLElement)
      e.preventDefault()
      e.stopPropagation()
      items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus()
    }
  }

  // the day the run goes to: the one pointed at or moved to, else the one set
  const target = hover ?? (keyed && focus !== set ? focus : null)
  const end = target ?? set
  const run = end && end >= now ? daysBetween(now, end) : -1
  const weeks = cal.grid(focus)
  const days = weeks.flat().filter((d): d is Day => d !== null)
  const [monthFirst, monthLast] = [days[0], days[days.length - 1]]
  const n = end ? daysBetween(now, end) : null
  const note =
    n === null ? t('date.pickLast')
    : n === 0 ? t('date.today')
    : n === 1 ? t('date.tomorrow')
    : n === -1 ? t('date.yesterday')
    : n < 0 ? t('date.daysAgo', { n: -n })
    : t('date.inDays', { n })
  const tone = n === null ? 'text-muted-foreground' : n < 0 ? 'text-destructive-text' : n <= 7 ? 'text-warning-text' : 'text-muted-foreground'
  const Prev = rtl ? ChevronRight : ChevronLeft
  const Next = rtl ? ChevronLeft : ChevronRight

  return (
    <div
      ref={box}
      role="dialog"
      data-calendar=""
      aria-label={t('date.choose')}
      onKeyDown={onKey}
      style={{ position: 'fixed', top: place?.top ?? 0, left: place?.left ?? 0, width: place?.width ?? 304, visibility: place ? undefined : 'hidden' }}
      className="z-50 flex flex-col gap-1 rounded-lg border border-border-strong bg-surface-alt px-2 pb-2.5 pt-2 text-foreground shadow-lg sm:px-3 sm:pb-3 sm:pt-2.5"
    >
      <div className="flex items-center justify-between gap-2 ps-1">
        <span aria-live="polite" className="text-sm font-semibold">
          {cal.title(focus)}
        </span>
        <div className="flex gap-0.5">
          <button
            type="button"
            aria-label={t('date.prev')}
            className={NAV}
            disabled={cal.monthStart(focus) <= first}
            onClick={() => turn(-1)}
          >
            <Prev className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={t('date.next')}
            className={NAV}
            onClick={() => turn(1)}
          >
            <Next className="h-4 w-4" />
          </button>
        </div>
      </div>
      <table ref={grid} role="grid" aria-label={cal.title(focus)} className="w-full table-fixed border-collapse" onMouseLeave={() => setHover(null)}>
        <thead>
          <tr>
            {cal.weekdays().map((d) => (
              <th key={d.long} scope="col" abbr={d.long} className="h-6 text-center text-[11px] font-medium text-muted-foreground">
                {d.short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, i) => (
            <tr key={i}>
              {week.map((day, j) => {
                if (day === null) return <td key={j} />
                const inRun = run >= 0 && day >= now && day <= end!
                const isSet = day === set
                const isTarget = day === target && !isSet
                const wasSaved = !!saved && day === saved && saved !== value
                return (
                  <td
                    key={day}
                    role="gridcell"
                    aria-selected={isSet}
                    className={cx(
                      'relative h-[46px] p-0 text-center sm:h-[38px]',
                      inRun && "before:absolute before:inset-y-1 before:content-['']",
                      inRun && (run <= 7 ? 'before:bg-warning-soft' : 'before:bg-neutral-soft'),
                      inRun && (day === now ? 'before:start-1/2' : 'before:start-0'),
                      inRun && (day === end ? 'before:end-1/2' : 'before:end-0'),
                      inRun && day !== now && (j === 0 || day === monthFirst) && 'before:rounded-s-[10px]',
                      inRun && day !== end && (j === 6 || day === monthLast) && 'before:rounded-e-[10px]',
                    )}
                  >
                    <button
                      type="button"
                      data-day={day}
                      tabIndex={day === focus ? 0 : -1}
                      aria-label={wasSaved ? t('date.saved', { day: cal.label(day) }) : cal.label(day)}
                      aria-disabled={blocked(day) || undefined}
                      aria-current={day === now ? 'date' : undefined}
                      onClick={() => pick(day)}
                      onKeyDown={onDayKey}
                      onMouseEnter={() => !blocked(day) && setHover(day)}
                      className={cx(
                        'tabular relative z-[1] inline-flex h-10 w-full max-w-11 items-center justify-center rounded-md border text-sm sm:h-[30px] sm:max-w-9 sm:text-sm',
                        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary',
                        isSet && blocked(day) ? 'border-destructive text-destructive-text'
                        : isSet ? 'border-primary bg-primary font-semibold text-primary-foreground'
                        : blocked(day) ? 'cursor-not-allowed border-transparent text-muted-foreground opacity-50'
                        : isTarget ? 'border-muted-foreground hover:bg-neutral-soft'
                        : wasSaved ? 'border-dashed border-muted-foreground hover:bg-neutral-soft'
                        : 'border-transparent hover:bg-neutral-soft',
                        // today: a dot under its number
                        day === now && "font-semibold after:absolute after:bottom-1 after:left-1/2 after:h-1 after:w-1 after:-translate-x-1/2 after:rounded-full after:bg-current after:content-['']",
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
      <div aria-live="polite" className="mt-1 flex items-baseline justify-between gap-3 border-t border-border px-1 pt-2 text-sm">
        <span className="tabular truncate font-semibold">{end ? fmt.date(endOfDay(end) ?? end) : ''}</span>
        <span className={cx('tabular shrink-0', tone)}>{note}</span>
      </div>
    </div>
  )
}

const NAV = cx(
  'inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground sm:h-8 sm:w-8',
  'hover:bg-neutral-soft hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',
  'disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent',
)
