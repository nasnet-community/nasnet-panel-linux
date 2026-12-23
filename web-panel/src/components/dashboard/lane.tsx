import { X } from "lucide-react"
import { cn } from "@/lib/utils"
import type { Cut, LaneData, Stretch } from "./timeline"

const at = (n: number) => `${(n * 100).toFixed(2)}%`
const span = ([from, to]: Stretch) => ({ left: at(from), width: at(to - from) })

// Dots for what isn't known or hasn't been yet, dashes for a break.
const DOTS = "radial-gradient(circle, var(--border-strong) 1.25px, transparent 1.75px) 0 50% / 8px 3px repeat-x"
const DASHES = "repeating-linear-gradient(to right, var(--destructive) 0 5px, transparent 5px 10px)"

/** Where its words start: under the mark, and never past either end. */
function place(c: Cut): React.CSSProperties {
    const mark = c.open || c.to - c.from > 0.04 ? c.from : (c.from + c.to) / 2
    if (c.open) return { right: at(1 - c.to) }
    if (mark <= 0.4) return { left: `calc(${at(mark)} - 8px)` }
    if (mark >= 0.6) return { right: `calc(${at(1 - mark)} - 8px)` }
    return { left: at(mark), transform: `translateX(-${at(mark)})` }
}

/** When something worked and when it didn't, on the time scale of the chart above it. */
export function Lane({ data, label }: { data: LaneData; label: string }) {
    const both = data.labelled.length > 1
    return (
        <div dir="ltr" role="img" aria-label={`${label}: ${data.spoken}`} className="relative ms-10 h-[42px]">
            <span className="absolute inset-x-0 top-[10.5px] h-[3px]" style={{ background: DOTS }} />
            {data.runs.map((r) => (
                <span key={r[0]} data-run className="absolute top-[9.5px] h-[5px] bg-card" style={span(r)}>
                    <span className="absolute inset-x-0 top-px h-[3px] rounded-full bg-success" />
                </span>
            ))}
            {data.cuts.map((c) => (
                <span key={c.from} className="contents">
                    <span className="absolute top-[9.5px] h-[5px] bg-card" style={span([c.from, c.to])}>
                        {!c.planned && <span className="absolute inset-x-0 top-[1.25px] h-[2.5px] rounded-full" style={{ background: DASHES }} />}
                    </span>
                    <span
                        title={c.label}
                        style={{ left: at(c.open || c.to - c.from > 0.04 ? c.from : (c.from + c.to) / 2) }}
                        className={cn(
                            "absolute top-3 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-card ring-4 ring-card",
                            c.planned ? "size-2.5 border-2 border-text-tertiary" : "size-4 border-[1.5px] border-destructive text-destructive",
                        )}
                    >
                        {!c.planned && <X className="size-2.5" strokeWidth={3.5} aria-hidden />}
                    </span>
                </span>
            ))}
            {data.labelled.map((c) => (
                <span
                    key={c.from}
                    dir="auto"
                    style={place(c)}
                    className={cn("absolute top-6 text-xs whitespace-nowrap", c.planned ? "text-text-secondary" : "font-medium text-destructive-text")}
                >
                    {both || c.planned ? <><span className="max-md:hidden">{c.label}</span><span className="md:hidden">{c.short}</span></> : c.label}
                </span>
            ))}
            {data.say && <span dir="auto" className="absolute left-0 top-6 max-w-full truncate text-xs text-text-secondary">{data.say}</span>}
        </div>
    )
}
