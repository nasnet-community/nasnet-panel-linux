import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface TableColumn<T> {
    head: string
    cell: (row: T) => ReactNode
    end?: boolean
}

interface DataTableProps<T> {
    title: string
    hint?: ReactNode
    /** The first column is the row's name. */
    name: (row: T) => ReactNode
    columns: TableColumn<T>[]
    rows: T[]
    rowKey: (row: T) => string
    /** Tracks of the wide layout, the name included. */
    tracks: string
}

/** Rows as a table where there is room, and as a card each where there isn't. */
export function DataTable<T>({ title, hint, name, columns, rows, rowKey, tracks }: DataTableProps<T>) {
    const row = "grid gap-x-5 xl:grid-cols-(--tracks)"
    return (
        <div role="table" aria-label={title} style={{ "--tracks": tracks } as React.CSSProperties}>
            <div role="row" className={cn(row, "items-end pt-3.5 pb-2")}>
                {/* named, or a screen reader would read the hint out with every row */}
                <div role="columnheader" aria-label={title} className="min-w-0">
                    <h2 className="text-[15px] leading-6 font-semibold">{title}</h2>
                    {hint && <p className="truncate text-xs text-text-secondary">{hint}</p>}
                </div>
                {columns.map((c) => (
                    <div key={c.head} role="columnheader" className={cn("text-sm text-muted-foreground max-xl:sr-only", c.end && "text-end")}>{c.head}</div>
                ))}
            </div>
            {rows.map((r) => (
                <div key={rowKey(r)} role="row" className={cn(row, "grid-cols-2 items-center gap-y-3 border-t border-border-subtle py-3 sm:grid-cols-4")}>
                    <div role="cell" className="col-span-full min-w-0 xl:col-span-1">{name(r)}</div>
                    {columns.map((c) => (
                        <div key={c.head} role="cell" className={cn("min-w-0 self-start text-sm tabular-nums xl:self-center", c.end && "xl:text-end")}>
                            <span aria-hidden className="block text-xs text-muted-foreground xl:hidden">{c.head}</span>
                            {c.cell(r)}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    )
}

export function NameCell({ name, sub }: { name: string; sub?: ReactNode }) {
    return (
        <>
            <b className="block truncate text-base leading-5 font-semibold rtl:text-right ltr:text-left" title={name} dir="auto">{name}</b>
            {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
        </>
    )
}

export function TwoLines({ first, second }: { first: ReactNode; second: ReactNode }) {
    return <>{first}<span className="block text-xs text-muted-foreground">{second}</span></>
}
