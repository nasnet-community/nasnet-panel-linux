import { Fragment, type ComponentProps, type ReactNode } from "react"
import { Check, CircleAlert, Clock, Copy, LoaderCircle, Undo, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button, Input } from "@nasnet-community/ui"
import { Reveal, Rows, Swap } from "@/components/motion"
import { cn } from "@/lib/utils"
import { Dot, chosenRow } from "../choice"
import { useCopy } from "./use-copy"

/** A quiet action inside a line of text. */
export function TextButton({ className, ...props }: ComponentProps<"button">) {
    return (
        <button
            type="button"
            className={cn(
                "relative tap cursor-pointer rounded-sm text-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 max-md:-my-3 max-md:py-3",
                className,
            )}
            {...props}
        />
    )
}

/** Addresses, ports and names keep their own direction inside Persian text. */
export function Mono({ children }: { children?: ReactNode }) {
    return <bdi dir="ltr" className="font-mono text-sm">{children}</bdi>
}

export function Small({ children }: { children: ReactNode }) {
    return <p className="text-sm text-pretty text-text-secondary">{children}</p>
}

// ── Choices ──────────────────────────────────────────────────────────────

export function Choices({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div role="radiogroup" aria-label={label} className="flex flex-col rounded-lg border border-border">
            {children}
        </div>
    )
}

interface ChoiceProps {
    name: string
    title: string
    sub: ReactNode
    tag?: string
    checked: boolean
    disabled?: boolean
    onPick: () => void
    /** Fields that belong to this choice, shown while it is picked. */
    children?: ReactNode
}

export function Choice({ name, title, sub, tag, checked, disabled, onPick, children }: ChoiceProps) {
    return (
        <div
            className={cn(
                "relative border-border bg-surface not-first:border-t first:rounded-t-lg last:rounded-b-lg has-[input:focus-visible]:z-2 has-[input[type=radio]:focus-visible]:ring-[3px] has-[input[type=radio]:focus-visible]:ring-ring/30",
                chosenRow(checked),
                disabled && "bg-surface-alt",
            )}
        >
            <label className={cn("grid grid-cols-[20px_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 p-4 text-start", !disabled && "cursor-pointer")}>
                <input type="radio" name={name} className="peer sr-only" checked={checked} disabled={disabled} onChange={onPick} />
                <Dot on={checked} className={disabled ? "border-dashed" : undefined} />
                <span className={cn("text-base font-semibold", disabled && "text-muted-foreground")}>{title}</span>
                <span className={cn("pt-px text-sm", checked ? "font-semibold" : "text-muted-foreground")}>{tag}</span>
                <span className="col-span-2 col-start-2 text-sm text-pretty text-text-secondary">{sub}</span>
            </label>
            <Reveal open={checked && !!children} className="-mt-0.5 ps-12 pe-4 pb-4">{children}</Reveal>
        </div>
    )
}

// ── Fields ───────────────────────────────────────────────────────────────

interface TextFieldProps extends Omit<ComponentProps<typeof Input>, "id"> {
    id: string
    label: string
    help?: ReactNode
    error?: ReactNode
    unit?: string
    mono?: boolean
}

export function TextField({ id, label, help, error, unit, mono, className, ...props }: TextFieldProps) {
    return (
        <div className="flex flex-col">
            <label htmlFor={id} className="mb-1.5 text-sm font-medium">{label}</label>
            <div className="flex items-center gap-2">
                <Input
                    id={id}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
                    className={cn("h-11 bg-surface", mono && "font-mono", className)}
                    dir={mono ? "ltr" : undefined}
                    {...props}
                />
                {unit ? <span className="shrink-0 text-sm text-text-secondary">{unit}</span> : null}
            </div>
            <Swap as="div" fit on={typeof error === "string" ? error : error ? "error" : help ? "help" : ""}>
            {error ? (
                <p id={`${id}-error`} role="alert" className="mt-1.5 flex gap-1.5 text-sm leading-[1.125rem] text-destructive-text">
                    <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    <span>{error}</span>
                </p>
            ) : help ? (
                <p id={`${id}-help`} className="mt-1.5 text-sm leading-[1.125rem] text-muted-foreground">{help}</p>
            ) : null}
            </Swap>
        </div>
    )
}

// ── Check rows ───────────────────────────────────────────────────────────

export type CheckState = "ok" | "busy" | "todo" | "bad" | "warn" | "undone"

const MARKS: Record<CheckState, { icon?: ReactNode; className: string }> = {
    ok: { icon: <Check className="size-3.5" strokeWidth={2.5} />, className: "bg-success-soft text-success-text" },
    busy: { icon: <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />, className: "bg-accent text-muted-foreground" },
    todo: { className: "bg-accent text-muted-foreground" },
    bad: { icon: <X className="size-3.5" strokeWidth={2.5} />, className: "bg-destructive-soft text-destructive-text" },
    warn: { icon: <Clock className="size-[13px]" strokeWidth={2.5} />, className: "bg-warning-soft text-warning-text" },
    undone: { icon: <Undo className="size-3" />, className: "bg-accent text-muted-foreground" },
}

/** Rows with a key of their own. `on` names them where some come later. */
export function CheckList({ on = "", className, ...props }: ComponentProps<"ul"> & { on?: string }) {
    return <Rows on={on} className={cn("flex flex-col", className)} {...props} />
}

export interface CheckRowProps {
    state: CheckState
    title: string
    sub?: ReactNode
    end?: ReactNode
    /** The state in words, where nothing visible says it. */
    say?: string
}

/** What a row says gives way to the next in its place. */
export function CheckRow({ state, title, sub, end, say }: CheckRowProps) {
    const mark = MARKS[state]
    const quiet = state === "todo" || state === "undone"
    return (
        <li data-state={state} className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle py-3 not-first:border-t">
            <span aria-hidden className={cn("flex size-[22px] items-center justify-center self-start rounded-full transition-colors duration-(--dur-base)", mark.className)}>
                <Swap on={state} drawn={state === "ok"}>{mark.icon}</Swap>
            </span>
            <Swap as="div" fit on={state} className="self-start py-px">
                <span className={cn("block text-base leading-5", quiet ? "text-muted-foreground" : "font-medium")}>
                    {title}
                    {say ? <span className="sr-only">: {say}</span> : null}
                </span>
                {sub ? <span className="block text-sm leading-[1.125rem] text-pretty text-text-secondary">{sub}</span> : null}
            </Swap>
            <Swap on={`${state} ${!!end}`} className={cn("justify-items-end text-sm text-muted-foreground tabular-nums", state === "bad" && "font-semibold text-destructive-text")}>{end}</Swap>
        </li>
    )
}

// ── Facts ────────────────────────────────────────────────────────────────

export interface FactProps {
    label: string
    value: ReactNode
    detail?: ReactNode
    /** What is wrong with it, next to the thing itself. */
    problem?: { text: string; level: "reject" | "warn" }
    onChange?: () => void
    disabled?: boolean
}

export function Facts({ children, className }: { children: ReactNode; className?: string }) {
    return <dl className={cn("flex flex-col", className)}>{children}</dl>
}

export function Fact({ label, value, detail, problem, onChange, disabled }: FactProps) {
    const { t } = useTranslation("setupServer")
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 border-border-subtle py-3.5 not-first:border-t md:grid-cols-[132px_minmax(0,1fr)_auto]">
            <dt className="text-sm text-muted-foreground max-md:col-span-2">{label}</dt>
            <dd className="min-w-0 text-base leading-5 font-medium [overflow-wrap:anywhere]">
                {value}
                {detail ? <Swap as="div" on={typeof detail === "string" ? detail : ""} className="mt-0.5 text-sm font-normal text-text-secondary">{detail}</Swap> : null}
                <Reveal open={!!problem} className={cn("mt-1 flex gap-1.5 text-sm leading-[1.125rem] font-normal", problem?.level === "reject" ? "text-destructive-text" : "text-warning-text")}>
                    <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    <span dir="auto">{problem?.text}</span>
                </Reveal>
            </dd>
            {onChange ? (
                <dd><TextButton onClick={onChange} disabled={disabled} aria-label={t("changeWhat", { what: label })}>{t("change")}</TextButton></dd>
            ) : null}
        </div>
    )
}

// ── Values to type somewhere else ────────────────────────────────────────

// Stays in one piece. On a narrow phone the labels give way.
const IPV4 = /^[\d., ]+$/

export interface RecordRow {
    label: string
    value: string
    /** A word, not something to type. */
    plain?: boolean
    /** The one that matters. */
    main?: boolean
    wrong?: boolean
    copy?: boolean
}

export function RecordTable({ rows }: { rows: RecordRow[] }) {
    return (
        <dl className="@container grid grid-cols-[minmax(min-content,7.5rem)_minmax(auto,1fr)_auto] gap-x-3 overflow-hidden rounded-lg border border-border">
            {rows.map((row) => (
                <div
                    key={row.label}
                    className={cn(
                        "col-span-full grid min-h-11 grid-cols-subgrid items-center border-border-subtle py-1.5 ps-4 pe-2 text-sm not-first:border-t",
                        row.main && "bg-surface-alt font-semibold",
                    )}
                >
                    <dt className={cn(!row.main && "text-muted-foreground")}>{row.label}</dt>
                    <dd
                        className={cn(
                            !IPV4.test(row.value) && "min-w-16 [overflow-wrap:anywhere]",
                            !row.copy && "col-span-2", !row.plain && "font-mono", row.wrong && "text-destructive-text",
                        )}
                    >
                        <bdi dir={row.plain ? undefined : "ltr"}>{row.value}</bdi>
                    </dd>
                    {row.copy ? <dd><CopyValue value={row.value} /></dd> : null}
                </div>
            ))}
        </dl>
    )
}

export function CopyValue({ value }: { value: string }) {
    const { t } = useTranslation("setupServer")
    const [copied, copy] = useCopy()
    return (
        <Button variant="ghost" size="sm" className="max-md:h-11" aria-label={t("copyWhat", { what: value })} onClick={() => void copy(value)}>
            <CopyIcon copied={copied} /> <span className="@max-[300px]:hidden">{t("copy")}</span>
        </Button>
    )
}

/** Something to run on the server. It reads left to right in Persian too. */
export function Command({ children, className }: { children: string; className?: string }) {
    const { t } = useTranslation("setupServer")
    const [copied, copy] = useCopy()
    return (
        <div className={cn("flex items-center gap-2 rounded-md border border-border bg-surface py-1.5 ps-3 pe-1.5 text-foreground", className)}>
            <code dir="ltr" className="min-w-0 flex-1 text-start font-mono text-sm [overflow-wrap:anywhere]">
                {/* A line may end at a space, not inside "--reload". */}
                {children.split(" ").map((word, i) => <Fragment key={i}>{i ? " " : ""}<span className="inline-block max-w-full">{word}</span></Fragment>)}
            </code>
            <Button type="button" variant="ghost" size="sm" className="shrink-0 max-md:h-11" aria-label={t("copyCommand")} onClick={() => void copy(children)}>
                <CopyIcon copied={copied} /> {t("copy")}
            </Button>
        </div>
    )
}

/** For a button that copies: a check for a moment. */
export function CopyIcon({ copied }: { copied: boolean }) {
    return <Swap on={copied} drawn={copied}>{copied ? <Check /> : <Copy />}</Swap>
}
