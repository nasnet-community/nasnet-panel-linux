import type { ReactNode } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Check, ChevronRight, type LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Fit, Swap } from "@/components/motion"
import { Skeleton } from "@/components/ui/skeleton"
import { toneText, type Tone } from "./tone"

const LINK = "relative tap inline-flex shrink-0 items-center rounded-sm text-sm font-medium underline decoration-border-strong underline-offset-4 hover:decoration-foreground disabled:opacity-60 max-md:-my-3 max-md:min-h-11"

export function TextLink({ to, children }: { to: string; children: ReactNode }) {
    return <Link to={to} className={LINK}>{children}</Link>
}

export function TextButton({ className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
    return <button type="button" className={cn(LINK, "cursor-pointer", className)} {...props} />
}

export const PAGE = "flex flex-col gap-6"
export const HERO_GAP = "gap-4 lg:gap-5"

/** Words on one side and the machine on the other. On phones the machine comes right under the title. */
export function Hero({ story, top, drawing, children }: { story?: string; top: ReactNode; drawing: ReactNode; children: ReactNode }) {
    return (
        <Fit as="section" on={story} className="grid content-start overflow-hidden rounded-xl border bg-card shadow-sm lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-3.5 px-4 py-5 md:px-6 lg:gap-5 lg:px-8 lg:pt-8 lg:pb-0">{top}</div>
            <div className="flex min-w-0 items-center justify-center border-t bg-surface-alt py-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-s lg:border-t-0 lg:px-4 lg:py-7">
                {drawing}
            </div>
            <div className={cn("flex min-w-0 flex-col border-t px-4 pt-1.5 pb-5 md:px-6 lg:border-t-0 lg:px-8 lg:pt-5 lg:pb-8", HERO_GAP)}>{children}</div>
        </Fit>
    )
}

/** The same parts at the same heights, so nothing moves when the answer is there. */
export function HeroSkeleton({ role }: { role: "router" | "server" }) {
    const { t } = useTranslation("dashboard")
    const router = role === "router"
    const rows = (n: number, height: string) => Array.from({ length: n }, (_, i) => <div key={i} className={cn("flex items-center", height)}><Skeleton className="h-8 w-full" /></div>)
    return (
        <div role="status">
            <span className="sr-only">{t("loading")}</span>
            <Hero
                top={<><div className="space-y-3 pt-1"><Skeleton className="h-7 w-60 max-w-full" /><Skeleton className="h-4 w-52" /></div>{!router && <Skeleton className="h-9 w-36 max-lg:h-11 max-lg:w-full" />}</>}
                drawing={<div className={router ? "h-[435px] md:h-[516px] lg:h-[526px]" : "h-[425px] md:h-[493px] lg:h-[429px]"} />}
            >
                {router && <div>{rows(2, "h-[69px]")}</div>}
                <div className={cn(router && "lg:mt-auto", "max-lg:pt-2.5")}><Skeleton className="mb-2 h-5 w-40" />{router ? rows(4, "h-[57px]") : rows(3, "h-[61px]")}</div>
            </Hero>
        </div>
    )
}

export function Lead({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <div>
            <h1 className="text-[26px] leading-[34px] font-semibold tracking-[-0.6px] text-balance rtl:tracking-normal">{title}</h1>
            {children && <p className="mt-1.5 text-base text-pretty text-text-secondary">{children}</p>}
        </div>
    )
}

export function Heading({ children, right }: { children: ReactNode; right?: ReactNode }) {
    return (
        <div className="mb-1 flex items-baseline justify-between gap-3">
            <h2 className="min-w-0 text-[15px] leading-6 font-semibold">{children}</h2>
            {right}
        </div>
    )
}

export function Card({ title, right, className, children }: { title: string; right?: ReactNode; className?: string; children: ReactNode }) {
    return (
        <section aria-label={title} className={cn("flex min-w-0 flex-col rounded-xl border bg-card px-4 pt-4 pb-3 shadow-sm md:px-6 md:pt-[18px] md:pb-3.5", className)}>
            <Heading right={right}>{title}</Heading>
            {children}
        </section>
    )
}

/** One part of the network, and a way to its page. */
export function PathRow({ title, sub, end, more, tone = "quiet", to }: {
    title: string
    sub: string
    end: string
    more?: string
    tone?: Tone
    to: string
}) {
    return (
        <li className="border-border-subtle not-first:border-t">
            <Link to={to} className="group -mx-2 grid grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-x-3 rounded-md px-2 py-3.5 hover:bg-surface-alt">
                <span className="min-w-0">
                    <b className="block text-base leading-5 font-semibold">{title}</b>
                    <span className="block text-sm text-text-secondary md:truncate" title={sub}>{sub}</span>
                </span>
                <span className={cn("text-end text-sm leading-[18px] tabular-nums", tone === "quiet" && "text-text-secondary")}>
                    {/* plain numbers change silently, a state gives way to the next one */}
                    <Swap on={tone === "quiet" ? "" : end}>
                        {tone === "quiet" ? end : <b className={cn("block font-semibold", toneText(tone))}>{end}</b>}
                        {more && <span className="block text-text-secondary">{more}</span>}
                    </Swap>
                </span>
                <ChevronRight className="rtl-flip size-4 text-muted-foreground" aria-hidden />
            </Link>
        </li>
    )
}

/** A small picture, a name with a word under it, and something at the end. */
export function IconRow({ icon: Icon, title, sub, end, roomy }: { icon: LucideIcon; title: string; sub: ReactNode; end: ReactNode; roomy?: boolean }) {
    return (
        <li className={cn("grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle not-first:border-t", roomy ? "py-2.5" : "py-[11px]")}>
            <span className="flex size-8 items-center justify-center rounded-md bg-surface-3 text-text-secondary"><Icon className="size-4" aria-hidden /></span>
            <span className="min-w-0">
                <b dir="auto" title={title} className={cn("block truncate rtl:text-right ltr:text-left", roomy ? "text-base leading-5 font-semibold" : "text-sm leading-[18px] font-medium")}>{title}</b>
                <span className={cn("block", roomy ? "text-sm text-text-secondary" : "text-xs text-muted-foreground")}>{sub}</span>
            </span>
            <span className="text-end text-sm text-text-secondary tabular-nums">{end}</span>
        </li>
    )
}

export function CheckRow({ done, title, sub, end }: { done: boolean; title: string; sub: ReactNode; end: string }) {
    return (
        <li className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 border-border-subtle py-3 not-first:border-t">
            <span className={cn("flex size-[22px] items-center justify-center self-start rounded-full", done ? "bg-success-soft text-success-text" : "bg-surface-3")}>
                {done && <Check className="size-3.5" strokeWidth={2.5} aria-hidden />}
            </span>
            <span className="min-w-0">
                <b className={cn("block text-base leading-5", done ? "font-medium" : "font-normal text-muted-foreground")}>{title}</b>
                <span className="block text-sm leading-[18px] text-text-secondary">{sub}</span>
            </span>
            <span className={cn("text-sm", done ? "font-semibold text-success-text" : "text-muted-foreground")}>{end}</span>
        </li>
    )
}

/** How much of something is used. It turns yellow and red where that is a problem. */
export function Bar({ pct, color, label }: { pct: number; color?: string; label?: string }) {
    const part = Math.min(100, Math.max(0, pct))
    const full = part >= 95 ? "var(--destructive)" : part >= 85 ? "var(--warning)" : "var(--text-secondary)"
    return (
        <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="block h-1.5 overflow-hidden rounded-full bg-surface-3">
            <span className="block h-full rounded-full" style={{ width: `${part}%`, background: color ?? full }} />
        </span>
    )
}

/** One part that couldn't be read, while the rest of the page stays. */
export function PartError({ children, query: { refetch, isFetching } }: { children: string; query: { refetch: () => unknown; isFetching: boolean } }) {
    const { t } = useTranslation("dashboard")
    return (
        <p role="status" className="flex flex-wrap items-baseline gap-x-3 text-sm text-text-secondary">
            {children}
            <TextButton onClick={() => void refetch()} disabled={isFetching}>{t("again")}</TextButton>
        </p>
    )
}

/** Stands in for a list with a line between its rows. */
export function RowsSkeleton({ rows, className }: { rows: number; className: string }) {
    return Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cn("flex items-center border-border-subtle not-first:border-t", className)}><Skeleton className="h-4 w-full" /></div>
    ))
}

export const Mono = ({ children }: { children: ReactNode }) => <bdi dir="ltr" className="font-mono text-[12px]">{children}</bdi>
