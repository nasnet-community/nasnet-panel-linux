import { useId, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { LucideIcon } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@nasnet-community/ui"
import { Swap } from "@/components/motion"
import { RttSparkline } from "@/components/router/rtt-sparkline"
import { cn } from "@/lib/utils"
import type { HealthSample } from "@/lib/types/health"

interface SectionProps {
    title: string
    /** One quiet line next to the title. */
    note?: ReactNode
    action?: ReactNode
    lead?: ReactNode
    children: ReactNode
    id?: string
    className?: string
}

/** A card with a title, the way every block on these pages looks. */
export function Section({ title, note, action, lead, children, id, className }: SectionProps) {
    const heading = useId()
    return (
        <section id={id} aria-labelledby={heading} className={cn("scroll-mt-6 rounded-xl border border-border bg-surface shadow-sm", className)}>
            <div className="flex min-h-[50px] flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 pt-3 md:px-6">
                <h2 id={heading} className="text-[15px] font-semibold leading-6">{title}</h2>
                {note && <p className="text-sm text-text-secondary">{note}</p>}
                {action}
            </div>
            {lead && <p className="px-4 text-sm text-text-secondary md:px-6">{lead}</p>}
            <div className="px-4 pt-2 pb-4 md:px-6 md:pb-5">{children}</div>
        </section>
    )
}

/** An underlined word that does something, for quiet actions in a row. */
export function TextAction({ className, ...props }: React.ComponentProps<"button">) {
    return <button type="button" className={cn(TEXT_ACTION, className)} {...props} />
}

export const TEXT_ACTION =
    "relative tap shrink-0 rounded-sm text-sm font-medium underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 max-md:inline-flex max-md:min-h-11 max-md:items-center"

export interface Option<T extends string> {
    value: T
    label: string
    icon?: LucideIcon
}

interface SegmentProps<T extends string> {
    label: string
    value: T
    options: Option<T>[]
    onChange: (value: T) => void
    disabled?: boolean
    /** lg sits in a form next to 44px fields. */
    size?: "md" | "lg"
    className?: string
}

/** A few choices side by side, one of them chosen. */
export function Segment<T extends string>({ label, value, options, onChange, disabled, size = "md", className }: SegmentProps<T>) {
    const { i18n } = useTranslation()
    return (
        <ToggleGroup
            dir={i18n.dir()}
            type="single"
            value={value}
            // Pressing the chosen one again gives "", which would leave none.
            onValueChange={(next) => { if (next && next !== value) onChange(next as T) }}
            disabled={disabled}
            aria-label={label}
            className={cn("grid grid-flow-col gap-0 rounded-md border border-border bg-transparent p-[3px]", size === "lg" ? "w-full auto-cols-fr" : "w-fit max-md:w-full", className)}
        >
            {options.map((o) => (
                <ToggleGroupItem
                    key={o.value}
                    value={o.value}
                    className={cn(
                        "min-w-0 rounded-[6px] px-2.5 text-sm font-medium whitespace-nowrap text-text-secondary data-[state=on]:bg-accent data-[state=on]:font-semibold data-[state=on]:text-foreground data-[state=on]:shadow-none max-md:h-11",
                        size === "lg" ? "h-9" : "h-[26px]",
                    )}
                >
                    {o.icon && <o.icon aria-hidden />}{o.label}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    )
}

interface FieldProps {
    label: string
    /** Gets the id and the aria links for the control. */
    children: (control: { id: string; "aria-invalid"?: true; "aria-describedby"?: string }) => ReactNode
    hint?: ReactNode
    error?: string
    /** A quiet action next to the label. */
    action?: ReactNode
    className?: string
}

export function Field({ label, children, hint, error, action, className }: FieldProps) {
    const id = useId()
    const says = error || hint ? `${id}-says` : undefined
    return (
        <div className={cn("min-w-0", className)}>
            <div className="mb-1.5 flex items-center justify-between gap-3">
                <label htmlFor={id} className="text-sm font-semibold">{label}</label>
                {action}
            </div>
            {children({ id, "aria-invalid": error ? true : undefined, "aria-describedby": says })}
            <Swap as="div" fit on={error || (typeof hint === "string" ? hint : !!hint)}>
                {error
                    ? <p id={says} role="alert" className="mt-1.5 text-sm text-destructive-text">{error}</p>
                    : hint && <p id={says} className="mt-1.5 text-sm text-text-secondary">{hint}</p>}
            </Swap>
        </div>
    )
}

export type Tone = "ok" | "warn" | "down" | "idle"

const DOT: Record<Tone, string> = { ok: "bg-success", warn: "bg-warning", down: "bg-destructive", idle: "bg-muted-foreground/60" }
export const TONE_TEXT: Record<Tone, string> = {
    ok: "text-success-text", warn: "text-warning-text", down: "text-destructive-text", idle: "text-text-secondary",
}

/** A coloured word with a dot, and what it means after it. */
export function Status({ tone, word, children, className }: { tone: Tone; word: string; children?: ReactNode; className?: string }) {
    return (
        <Swap as="div" fit on={tone + word} className={cn("text-sm text-text-secondary", className)}>
            <p className="flex items-baseline gap-2">
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[tone])} />
                <span className="min-w-0"><span className={cn("font-semibold", TONE_TEXT[tone])}>{word}{children && "."}</span>{children && <> {children}</>}</span>
            </p>
        </Swap>
    )
}

// one lost answer in a while is normal
const SOME_LOSS = 2

interface LatencyProps {
    name: string
    ms: number | null
    loss: number
    history?: HealthSample[]
    low?: number | null
    high?: number | null
}

/** The answer time now, how it went in the last 15 minutes, and what got lost. */
export function Latency({ name, ms, loss, history, low, high }: LatencyProps) {
    const { t } = useTranslation("router")
    return (
        <div className="grid grid-cols-[62px_minmax(0,106px)_84px] items-center gap-x-2.5">
            <div>
                <p className={cn("font-semibold leading-5 tabular-nums", ms === null ? "text-xs" : "text-[15px]")}><bdi dir={ms === null ? undefined : "ltr"}>{ms === null ? t("lines.noAnswer") : t("lines.ms", { ms: Math.round(ms) })}</bdi></p>
                <p className={cn("text-xs text-text-secondary tabular-nums", loss > SOME_LOSS && "font-medium text-warning-text")}>{t("lines.loss", { pct: Math.round(loss * 10) / 10 })}</p>
            </div>
            <RttSparkline history={history} label={t("lines.trend", { name })} className="w-full" />
            {low != null && high != null && <p className="col-start-3 text-xs whitespace-nowrap text-text-secondary tabular-nums">{t("lines.range", { low: Math.round(low), high: Math.round(high) })}</p>}
        </div>
    )
}
