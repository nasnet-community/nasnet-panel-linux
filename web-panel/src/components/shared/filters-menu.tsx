import type { ReactNode } from "react"
import { ChevronDown, ListFilter } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger, ToggleGroup, ToggleGroupItem } from "@nasnet-community/ui"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** A "Filters" button that opens every filter of a page in one dropdown, with the
 *  number of filters in use on the button. */
export function FiltersMenu({ label, active, clearLabel, onClear, children, contentClassName }: {
    label: string
    /** How many filters are in use. */
    active: number
    clearLabel: string
    onClear: () => void
    children: ReactNode
    contentClassName?: string
}) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-2">
                    <ListFilter className="h-4 w-4" />
                    {label}
                    {active > 0 && <Badge variant="danger" className="h-5 min-w-5 justify-center border-transparent bg-destructive px-1.5 text-[11px] text-white">{active}</Badge>}
                    <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className={cn("w-auto min-w-72 max-w-[calc(100vw-2rem)] space-y-4 p-4", contentClassName)}>
                {children}
                {active > 0 && (
                    <div className="border-t pt-3">
                        <Button variant="outline" size="sm" className="border-destructive/40 text-destructive-text hover:border-destructive hover:bg-destructive-soft hover:text-destructive-text" onClick={onClear}>{clearLabel}</Button>
                    </div>
                )}
            </PopoverContent>
        </Popover>
    )
}

/** A labelled block inside the Filters dropdown. */
export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
            {children}
        </div>
    )
}

export interface FilterOption { value: string; label: ReactNode; n?: number }

/** One choice out of a row of options; clearing the choice falls back to `fallback`. */
export function FilterChoice({ label, value, onChange, options, fallback = "all" }: {
    label: string
    value: string
    onChange: (value: string) => void
    options: FilterOption[]
    fallback?: string
}) {
    return (
        <FilterGroup label={label}>
            <ToggleGroup type="single" size="sm" value={value} onValueChange={(v) => onChange(v || fallback)} aria-label={label} className="flex-wrap justify-start">
                {options.map((o) => <Option key={o.value} option={o} />)}
            </ToggleGroup>
        </FilterGroup>
    )
}

/** Any number of options; none picked means all. */
export function FilterMultiChoice({ label, value, onChange, options }: {
    label: string
    value: string[]
    onChange: (value: string[]) => void
    options: FilterOption[]
}) {
    return (
        <FilterGroup label={label}>
            <ToggleGroup type="multiple" size="sm" value={value} onValueChange={onChange} aria-label={label} className="flex-wrap justify-start">
                {options.map((o) => <Option key={o.value} option={o} />)}
            </ToggleGroup>
        </FilterGroup>
    )
}

function Option({ option }: { option: FilterOption }) {
    return (
        <ToggleGroupItem value={option.value} className="gap-1.5">
            {option.label}
            {option.n !== undefined && <span className="text-xs tabular-nums text-muted-foreground">{option.n}</span>}
        </ToggleGroupItem>
    )
}
