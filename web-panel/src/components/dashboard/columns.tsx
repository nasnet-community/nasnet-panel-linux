import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { Around } from "@/components/motion/around"
import { play } from "@/components/motion/motion"
import { cn } from "@/lib/utils"

export interface Column {
    id: string
    /** What the column stands for, such as "20:00 to 21:00". */
    title: string
    /** One value per series, the lowest part first. */
    values: number[]
    /** In place of the colour of its series. */
    color?: string
}

export interface AxisMark {
    /** In columns from the start. */
    at: number
    label: string
    short?: string
    align?: "start" | "middle" | "end"
    /** Phones have room for other ones. */
    only?: "wide" | "phone"
}

interface ColumnsProps {
    /** The whole chart in one sentence. */
    label: string
    columns: Column[]
    series: { name: string; color: string }[]
    ticks: { value: number; label: string }[]
    axis: AxisMark[]
    format: (value: number) => string
    /** Written over the highest column. */
    peak?: (value: number) => string
    total?: string
    empty: string
    /** Its data has just come, so the columns grow from the ground once. */
    grow?: boolean
    className?: string
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const NEXT: Record<string, (i: number, last: number) => number> = {
    ArrowRight: (i, last) => Math.min(last, i + 1),
    ArrowLeft: (i) => Math.max(0, i - 1),
    Home: () => 0,
    End: (_, last) => last,
}

/** Stacked columns over time. Always left to right, like the clock on every chart here. */
export function Columns({ label, columns, series, ticks, axis, format, peak, total, empty, grow, className }: ColumnsProps) {
    const box = useRef<HTMLDivElement>(null)
    const [shown, setShown] = useState<number | null>(null)
    const totals = columns.map((c) => sum(c.values))
    const highest = Math.max(0, ...totals)
    const top = Math.max(highest, (ticks.at(-1)?.value ?? 0) * 1.02) || 1
    const best = highest > 0 ? totals.indexOf(highest) : -1
    // One stop for the Tab key, on the column looked at last.
    const [stop, setStop] = useState<number | null>(null)
    const tab = Math.min(stop ?? Math.max(0, best), columns.length - 1)

    useEffect(() => {
        if (shown === null) return
        const away = (e: globalThis.PointerEvent) => !box.current?.contains(e.target as Node) && setShown(null)
        document.addEventListener("pointerdown", away)
        return () => document.removeEventListener("pointerdown", away)
    }, [shown])

    const point = (e: PointerEvent<HTMLDivElement>) => {
        const r = e.currentTarget.getBoundingClientRect()
        if (r.width) setShown(Math.min(columns.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * columns.length))))
    }
    const press = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Escape") return setShown(null)
        const next = NEXT[e.key]?.(tab, columns.length - 1)
        if (next === undefined) return
        e.preventDefault()
        ;(e.currentTarget.querySelectorAll("button")[next] as HTMLElement | undefined)?.focus()
    }

    // New numbers: every column goes from its old height to the new one.
    const bars = () => box.current?.querySelectorAll<HTMLElement>("[data-bar]") ?? []
    const move = () => {
        const old = new Map(Array.from(bars(), (b) => [b.dataset.bar, b.getBoundingClientRect().height]))
        return () => bars().forEach((b) => {
            const was = old.get(b.dataset.bar)
            const is = b.offsetHeight
            if (was && Math.abs(was - is) > 1) play(b, [{ transform: `scaleY(${was / is})` }, { transform: "none" }])
        })
    }

    const now = shown === null ? undefined : columns[shown]
    const middle = shown === null ? 0 : (shown + 0.5) / columns.length
    return (
        <Around on={totals.map((n) => n / top).join()} before={move}>
        <div ref={box} dir="ltr" role="group" aria-label={highest > 0 ? label : empty} className={cn("relative h-[150px] text-xs text-muted-foreground select-none md:h-[176px]", className)}>
            <div className="absolute start-10 end-0 top-[18px] bottom-6 border-b border-border-strong">
                {ticks.map((k) => (
                    <div key={k.value} className="absolute inset-x-0 border-t border-border-subtle" style={{ bottom: `${(k.value / top) * 100}%` }}>
                        <span className="absolute end-full me-2 -translate-y-1/2 whitespace-nowrap">{k.label}</span>
                    </div>
                ))}
                {highest === 0 && <p dir="auto" className="absolute inset-0 flex items-center justify-center text-sm">{empty}</p>}
                <div
                    className={cn("absolute inset-0 flex touch-pan-y", highest === 0 && "invisible")}
                    onPointerMove={point}
                    onPointerDown={point}
                    onPointerLeave={(e) => e.pointerType === "mouse" && setShown(null)}
                    onKeyDown={press}
                    onBlur={() => setShown(null)}
                >
                    {columns.map((c, i) => (
                        <button
                            key={c.id}
                            type="button"
                            tabIndex={i === tab ? 0 : -1}
                            aria-label={`${c.title}: ${[format(totals[i]), ...(series.length > 1 ? series.map((s, n) => `${s.name} ${format(c.values[n])}`) : [])].join(", ")}`}
                            onFocus={() => { setShown(i); setStop(i) }}
                            className={cn("relative flex min-w-0 flex-1 cursor-default items-end justify-center rounded-t-sm focus-visible:outline-2 focus-visible:outline-ring", i === shown && "bg-accent")}
                        >
                            {totals[i] > 0 && (
                                <span data-bar={c.id} className={cn("flex min-h-px w-[64%] max-w-[22px] origin-bottom flex-col-reverse gap-0.5 overflow-hidden rounded-t-[4px]", grow && "mo-grow")} style={{ height: `${(totals[i] / top) * 100}%` }}>
                                    {c.values.map((v, n) => v > 0 && (
                                        <span key={series[n].name} data-part className="min-h-px basis-0" style={{ flexGrow: v / totals[i], background: c.color ?? series[n].color }} />
                                    ))}
                                </span>
                            )}
                            {i === best && peak && shown === null && (
                                <span dir="auto" className="absolute font-semibold whitespace-nowrap text-foreground" style={{ bottom: `calc(${(totals[i] / top) * 100}% + 4px)` }}>{peak(totals[i])}</span>
                            )}
                        </button>
                    ))}
                </div>
                {now && highest > 0 && (
                    <div
                        dir="auto"
                        aria-hidden
                        className="pointer-events-none absolute z-20 rounded-md border border-border bg-popover px-3 py-2 whitespace-nowrap text-popover-foreground shadow-md"
                        style={{
                            left: `${middle * 100}%`, transform: `translateX(-${middle * 100}%)`,
                            bottom: `calc(${(totals[shown!] / top) * 100}% + 8px)`,
                        }}
                    >
                        <p className="text-muted-foreground">{now.title}</p>
                        {(series.length > 1 && total ? [{ name: total, color: "", value: totals[shown!] }] : []).concat(series.map((s, n) => ({ ...s, value: now.values[n] }))).map((r) => (
                            <p key={r.name} className="mt-1 flex items-center gap-2 text-sm">
                                {series.length > 1 && <span className="h-[3px] w-3 rounded-full" style={{ background: r.color || "transparent" }} />}
                                <b className="font-semibold tabular-nums">{format(r.value)}</b>
                                {series.length > 1 && <span className="text-text-secondary">{r.name}</span>}
                            </p>
                        ))}
                    </div>
                )}
            </div>
            {axis.map((m) => (
                <span
                    key={m.at}
                    dir="auto"
                    className={cn("absolute bottom-0 whitespace-nowrap", m.align === "middle" && "-translate-x-1/2", m.align === "end" && "-translate-x-full", m.only === "wide" && "max-md:hidden", m.only === "phone" && "md:hidden")}
                    style={{ left: `calc(2.5rem + (100% - 2.5rem) * ${m.at / columns.length})` }}
                >
                    {m.short ? <><span className="max-md:hidden">{m.label}</span><span className="md:hidden">{m.short}</span></> : m.label}
                </span>
            ))}
        </div>
        </Around>
    )
}
