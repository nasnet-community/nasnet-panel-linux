import type { ReactNode } from "react"
import { CircleAlert } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@nasnet-community/ui"

/** Red alert icon placed after a row's name; clicking it shows what's wrong. */
export function IssueIcon({ label, title, children }: { label: string; title: string; children: ReactNode }) {
    return (
        // Rows may open something on click; the icon only opens its popover.
        <span onClick={(e) => e.stopPropagation()} className="inline-flex shrink-0">
            <Popover>
                <PopoverTrigger asChild>
                    <button type="button" aria-label={label}
                        className="inline-flex size-5 items-center justify-center rounded-full text-destructive-text hover:bg-destructive/10 focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:outline-none">
                        <CircleAlert className="size-4" />
                    </button>
                </PopoverTrigger>
                <PopoverContent side="top" align="start" className="w-80 p-3 text-sm">
                    <p className="font-medium text-destructive-text">{title}</p>
                    <div className="mt-1.5 text-xs text-muted-foreground">{children}</div>
                </PopoverContent>
            </Popover>
        </span>
    )
}
