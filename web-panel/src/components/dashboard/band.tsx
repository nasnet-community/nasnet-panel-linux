import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { Skeleton } from "@/components/ui/skeleton"
import { Lane } from "./lane"
import type { LaneData } from "./timeline"

// Words on the left, and everything on the time scale on the right.
const COLS = "grid gap-x-8 md:grid-cols-[232px_minmax(0,1fr)]"

export interface BandRow {
    id: string
    name: string
    sub?: string
    end: ReactNode
    color?: string
    lane?: LaneData
}

interface BandProps {
    title: string
    total: string
    detail?: string
    chart: ReactNode
    rows: BandRow[]
    children?: ReactNode
}

/** A total with its columns, then a row for each part: its share, and when it worked. */
export function Band({ title, total, detail, chart, rows, children }: BandProps) {
    return (
        <section aria-label={title} className="rounded-xl border bg-card px-4 pt-4 pb-2 shadow-sm md:px-6 md:pt-5 md:pb-2.5">
            <div className={cn(COLS, "gap-y-4")}>
                <div>
                    <h2 className="text-[15px] leading-6 font-semibold">{title}</h2>
                    <p className="mt-1 text-[28px] leading-9 font-semibold tracking-[-0.5px] md:mt-3 rtl:tracking-normal">{total}</p>
                    {detail && <p className="mt-0.5 text-sm text-pretty text-text-secondary">{detail}</p>}
                </div>
                {chart}
            </div>
            {rows.length > 0 && (
                <ul className="mt-3 md:mt-3.5">
                    {rows.map((r) => (
                        <li key={r.id} className={cn(COLS, "items-center gap-y-2 border-t border-border-subtle pt-3 pb-2 md:pt-2.5 md:pb-1")}>
                            <div className={cn("grid items-center gap-x-2.5 self-start", r.color ? "grid-cols-[10px_minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,1fr)_auto]")}>
                                {r.color && <i className="size-2.5 rounded-[3px]" style={{ background: r.color }} />}
                                <b className="truncate text-sm font-semibold rtl:text-right ltr:text-left" title={r.name} dir="auto">{r.name}</b>
                                <span className="text-sm font-medium tabular-nums">{r.end}</span>
                                {r.sub && <span className={cn("text-xs text-text-secondary", r.color ? "col-span-2 col-start-2" : "col-span-2")}>{r.sub}</span>}
                            </div>
                            {r.lane ? <Lane data={r.lane} label={r.name} /> : <div className="max-md:hidden md:h-[42px]" />}
                        </li>
                    ))}
                </ul>
            )}
            {children}
        </section>
    )
}

export function BandSkeleton({ rows }: { rows: number }) {
    return (
        <div className="rounded-xl border bg-card px-4 pt-4 pb-2 shadow-sm md:px-6 md:pt-5 md:pb-2.5">
            <div className={cn(COLS, "gap-y-4")}>
                <div className="space-y-3">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-8 w-36" />
                    <Skeleton className="h-4 w-44" />
                </div>
                <Skeleton className="h-[150px] md:h-[176px]" />
            </div>
            <div className="mt-3 md:mt-3.5">
                {Array.from({ length: rows }, (_, i) => (
                    <div key={i} className="h-[107px] border-t border-border-subtle pt-3 md:h-[57px]"><Skeleton className="h-4 w-40" /></div>
                ))}
            </div>
        </div>
    )
}
