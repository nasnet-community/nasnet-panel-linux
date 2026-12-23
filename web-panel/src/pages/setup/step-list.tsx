import { Check } from "lucide-react"
import { cn } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"

interface StepListProps {
    steps: { id: string; name: string }[]
    /** Index of the open step, one more than the last when all are behind. */
    current: number
    label: string
    done?: string
    /** "2 of 4", for phones. Without it they show no list. */
    count?: string
}

/** Where you are in the wizard. A finished step gets its check, and the way to the next one fills. */
export function StepList({ steps, current, label, done, count }: StepListProps) {
    const look = (i: number) => (i < current ? "done" : i === current ? "on" : "todo")
    const at = Math.min(current, steps.length - 1)
    return (
        <nav aria-label={label}>
            <ol className="mx-auto grid w-full max-w-[980px] auto-cols-fr grid-flow-col max-md:hidden">
                {steps.map(({ id, name }, i) => (
                    <li key={id} data-state={look(i)} aria-current={i === current ? "step" : undefined} className="relative flex flex-col items-center gap-2 text-center">
                        {i < steps.length - 1 && (
                            <span aria-hidden className="absolute start-[calc(50%+26px)] -end-[calc(50%-26px)] top-[17px] h-0.5 overflow-hidden rounded-full bg-border">
                                <span className={cn("block h-full origin-left bg-success transition-transform duration-(--dur-slow) ease-(--ease-in-out) motion-reduce:transition-none rtl:origin-right", look(i) === "done" ? "transform-[scaleX(1)]" : "transform-[scaleX(0)]")} />
                            </span>
                        )}
                        <span
                            className={cn(
                                "flex size-9 items-center justify-center rounded-full border font-semibold transition-colors duration-(--dur-base)",
                                look(i) === "todo" && "border-border-strong bg-surface text-muted-foreground",
                                look(i) === "on" && "border-primary bg-primary text-primary-foreground",
                                look(i) === "done" && "border-success-hover bg-success-hover text-white dark:border-[#16a34a] dark:bg-[#16a34a]",
                            )}
                        >
                            <Swap on={look(i) === "done"} drawn={look(i) === "done"} className="place-items-center">
                                {look(i) === "done" ? <Check className="size-4" strokeWidth={2.5} aria-hidden={!done} aria-label={done} /> : i + 1}
                            </Swap>
                        </span>
                        <span className={cn("text-sm", look(i) === "on" ? "font-semibold" : "font-medium text-text-secondary")}>{name}</span>
                    </li>
                ))}
            </ol>
            <Reveal open={count !== undefined} className="flex items-center gap-2.5 text-sm font-semibold md:hidden">
                <ol aria-hidden className="flex max-w-40 flex-1 gap-1">
                    {steps.map(({ id }, i) => (
                        <li key={id} className={cn("h-1 flex-1 rounded-full transition-colors duration-(--dur-slow)", look(i) === "done" ? "bg-success" : look(i) === "on" ? "bg-primary" : "bg-border")} />
                    ))}
                </ol>
                <span>{steps[at].name}</span>
                <span className="ms-auto font-normal text-text-secondary">{count}</span>
            </Reveal>
        </nav>
    )
}
