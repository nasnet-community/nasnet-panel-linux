import { cn } from "@nasnet-community/ui"

// The frame of the chosen one is always there, so it only has to appear.
const frame = cn(
    "before:absolute before:inset-0 before:-z-1 before:rounded-lg before:bg-surface-alt before:shadow-[inset_0_0_0_1.5px_var(--primary)]",
    "before:opacity-0 before:transition-opacity before:duration-(--dur-fast) before:ease-(--ease-out)",
)

/** For a row in a list with one answer. The row itself has to be positioned. */
export const chosenRow = (on: boolean) => cn("isolate", frame, on && "z-[1] before:opacity-100")

/** The mark in front of a choice. */
export function Dot({ on, className }: { on: boolean; className?: string }) {
    return (
        <span aria-hidden className={cn("relative mt-0.5 size-[18px] rounded-full border-[1.5px] border-border-strong bg-surface", className)}>
            <span className={cn("absolute -inset-[1.5px] rounded-full border-[5.5px] border-primary transition-[opacity,scale] duration-(--dur-fast) ease-(--ease-out) motion-reduce:transition-opacity", on ? "scale-100 opacity-100" : "scale-60 opacity-0")} />
        </span>
    )
}
