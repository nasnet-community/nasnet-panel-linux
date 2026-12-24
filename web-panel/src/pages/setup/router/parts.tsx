import { useId, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Check as CheckIcon, CircleAlert, Copy, TriangleAlert, X } from "lucide-react"
import { Spinner, cn } from "@nasnet-community/ui"
import { Swap, useMoment } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { toast } from "@/lib/toast"
import { copyToClipboard } from "@/lib/utils"
import { Dot, chosenRow } from "../choice"
import { listFormat, type Joining } from "./names"
import { textLink } from "./text-link"

/** Ports, addresses and passwords: left to right in every language. */
export function Mono({ children, className }: { children?: ReactNode; className?: string }) {
    return <span dir="ltr" className={cn("inline-block font-mono text-sm", className)}>{children}</span>
}

export function PortNames({ names, kind = "and" }: { names: string[]; kind?: Joining }) {
    // Subscribes to the language, so the word in between follows it.
    useTranslation("setupRouter")
    return (
        <>
            {listFormat(kind).formatToParts(names).map((part, i) => (part.type === "element" ? <Mono key={i}>{part.value}</Mono> : part.value))}
        </>
    )
}

export function TextButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
    return <button type="button" className={cn(textLink, className)} {...props} />
}

/** A quiet remark with an icon in front. */
export function Note({ icon: Icon, children, className }: { icon: typeof CheckIcon; children: ReactNode; className?: string }) {
    return (
        <div className={cn("grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 text-sm text-pretty text-text-secondary", className)}>
            <Icon className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
            <div>{children}</div>
        </div>
    )
}

export function ErrorText({ id, children, className }: { id?: string; children: ReactNode; className?: string }) {
    return (
        <span id={id} className={cn("flex gap-1.5 text-sm leading-[1.125rem] text-destructive-text", className)}>
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{children}</span>
        </span>
    )
}

// ── Choices ──────────────────────────────────────────────────────────────

export const choiceRow = "relative isolate grid w-full cursor-pointer grid-cols-[20px_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 bg-surface p-4 text-start outline-none not-first:border-t not-first:border-border"

export interface Choice<T extends string> {
    value: T
    title: string
    text: ReactNode
    /** Shown in the same frame, under the words. */
    more?: ReactNode
}

/** One list with one answer, not a grid of cards. */
export function Choices<T extends string>({ label, options, value, onChange }: {
    label: string; options: Choice<T>[]; value: T | null; onChange: (value: T) => void
}) {
    const id = useId()
    return (
        <div role="radiogroup" aria-label={label} className="flex flex-col overflow-hidden rounded-lg border border-border">
            {options.map((o) => (
                <div key={o.value} className={cn("relative border-border bg-surface not-first:border-t", chosenRow(value === o.value))}>
                    <label className={cn(choiceRow, "bg-transparent has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40 has-[:focus-visible]:ring-inset")}>
                        <input
                            type="radio" name={id} className="peer sr-only" checked={value === o.value}
                            aria-labelledby={`${id}-${o.value}`} aria-describedby={`${id}-${o.value}-text`}
                            onChange={() => onChange(o.value)}
                        />
                        <Dot on={value === o.value} />
                        <span id={`${id}-${o.value}`} className="col-span-2 font-semibold">{o.title}</span>
                        <span id={`${id}-${o.value}-text`} className="col-span-2 col-start-2 text-sm text-pretty text-text-secondary">{o.text}</span>
                    </label>
                    {o.more}
                </div>
            ))}
        </div>
    )
}

/** Two or three words next to each other, one of them chosen. */
export function Segments<T extends string>({ label, options, value, onChange, className }: {
    label: string; options: { value: T; label: string }[]; value: T; onChange: (value: T) => void; className?: string
}) {
    const id = useId()
    return (
        <div role="radiogroup" aria-label={label} className={cn("flex overflow-hidden rounded-md border border-border has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/30", className)}>
            {options.map((o) => (
                <label
                    key={o.value}
                    className={cn(
                        "flex cursor-pointer items-center px-3 py-1.5 text-sm not-first:border-s not-first:border-border max-md:h-[42px]",
                        value === o.value ? "bg-surface-3 font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    <input type="radio" name={id} className="sr-only" checked={value === o.value} onChange={() => onChange(o.value)} />
                    {o.label}
                </label>
            ))}
        </div>
    )
}

// ── Rows with a mark ─────────────────────────────────────────────────────

export type CheckState = "ok" | "busy" | "todo" | "warn" | "bad"

const MARKS: Record<CheckState, string> = {
    ok: "bg-success-soft text-success-text",
    busy: "bg-surface-3 text-muted-foreground",
    todo: "bg-surface-3 text-muted-foreground",
    warn: "bg-warning-soft text-warning-text",
    bad: "bg-destructive-soft text-destructive-text",
}

/** What a row says gives way to the next in its place. Words that change while the state stays do so silently, such as a time. */
export function CheckRow({ state, title, text, end, ends }: {
    state: CheckState; title: ReactNode; text?: ReactNode; end?: ReactNode
    /** Every word `end` can become, so the row keeps its columns. */
    ends?: string[]
}) {
    return (
        <li data-state={state} className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle py-3 not-first:border-t">
            <span aria-hidden className={cn("flex size-[22px] items-center justify-center self-start rounded-full transition-colors duration-(--dur-base)", MARKS[state])}>
                <Swap on={state} drawn={state === "ok"}>
                    {state === "ok" && <CheckIcon className="size-3.5" strokeWidth={2.5} />}
                    {state === "busy" && <Spinner size="sm" className="size-3.5" />}
                    {state === "warn" && <TriangleAlert className="size-3.5" />}
                    {state === "bad" && <X className="size-3.5" strokeWidth={2.5} />}
                </Swap>
            </span>
            <div className="min-w-0">
                <span className={cn("block leading-5", state === "todo" ? "text-muted-foreground" : "font-medium")}>{title}</span>
                <Swap as="div" fit on={state} className="text-sm leading-[1.125rem] text-text-secondary">{text}</Swap>
            </div>
            {end && <Swap on={state} room={ends} className={cn("justify-items-end text-sm text-muted-foreground tabular-nums", state === "bad" && "text-destructive-text")}>{end}</Swap>}
        </li>
    )
}

// ── Facts with a Change link ─────────────────────────────────────────────

export function Fact({ label, tag, children, action, narrow }: { label: string; tag?: ReactNode; children: ReactNode; action?: ReactNode; narrow?: boolean }) {
    return (
        <div
            className={cn(
                "grid items-start gap-x-3 border-border-subtle not-first:border-t",
                narrow ? "grid-cols-[108px_minmax(0,1fr)] py-[11px]" : "grid-cols-[104px_minmax(0,1fr)_auto] py-3.5 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-0.5",
            )}
        >
            <dt className={cn("text-sm text-muted-foreground", !narrow && "max-md:col-span-2")}>{label}{tag}</dt>
            <dd className={cn("min-w-0", narrow ? "text-sm" : "leading-5 font-medium")}>{children}</dd>
            {action && <dd className="max-md:-mt-3">{action}</dd>}
        </div>
    )
}

export function Small({ children, className }: { children: ReactNode; className?: string }) {
    return <span className={cn("mt-0.5 block text-sm font-normal text-text-secondary", className)}>{children}</span>
}

// ── Fields ───────────────────────────────────────────────────────────────

/** A large field with a button inside it. */
export function FieldWithButton({ button, className, ref, ...props }: ComponentProps<"input"> & { button: ReactNode }) {
    return (
        <div className="relative" dir="ltr">
            <Input
                ref={ref} className={cn("h-11 pe-11 font-mono text-sm", className)} spellCheck={false}
                autoCapitalize="none" autoCorrect="off" {...props}
            />
            {button}
        </div>
    )
}

export function InsideButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button" aria-label={label} title={label} onClick={onClick}
            className="absolute end-1 top-1/2 flex size-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 max-md:end-0 max-md:size-11 [&_svg]:size-4"
        >
            {children}
        </button>
    )
}

/** Something to take along: an address or a password. */
export function CopyField({ label, value, copyLabel, help }: { label: string; value: string; copyLabel: string; help?: string }) {
    const { t } = useTranslation("setupRouter")
    const id = useId()
    const [copied, showCopied] = useMoment()
    const copy = async () => {
        if (await copyToClipboard(value)) {
            showCopied()
            toast.success(t("copy.done"))
        } else toast.error(t("copy.failed"))
    }
    return (
        <div>
            <label htmlFor={id} className="mb-2 block text-sm font-medium">{label}</label>
            <FieldWithButton
                id={id} readOnly value={value} className="bg-surface-alt" onFocus={(e) => e.currentTarget.select()}
                aria-describedby={help ? `${id}-help` : undefined}
                button={<InsideButton label={copyLabel} onClick={() => void copy()}><Swap on={copied} drawn={copied}>{copied ? <CheckIcon /> : <Copy />}</Swap></InsideButton>}
            />
            {help && <p id={`${id}-help`} className="mt-1.5 text-sm leading-[1.125rem] text-text-secondary">{help}</p>}
        </div>
    )
}
