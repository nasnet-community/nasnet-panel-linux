import { useContext, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react"
import { useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { AppFooter, AppHeader, Button, cn } from "@nasnet-community/ui"
import logo from "@/assets/nasnet-logo.png"
import { LanguageMenu } from "@/components/layouts/language-menu"
import { Reveal, SameStep, Step } from "@/components/motion"
import { Around } from "@/components/motion/around"
import { glide } from "@/components/motion/motion"
import { usePageTitle } from "@/hooks/use-page-title"
import { settingsApi } from "@/lib/api/settings"
import { queryKeys } from "@/lib/queries/keys"
import type { SetupRun } from "@/lib/types/setup"
import { StepList } from "../step-list"
import type { Answers } from "./answers"
import { ArrivalContext } from "./arrival"
import { WizardDrawing } from "./drawing"
import type { Model } from "./model"
import { ShowContext, useShow, type Shown } from "./shown"
import type { Standing } from "./standing"
import { useT } from "./words"

interface PageProps {
    model: Model
    answers: Answers
    /** Of a second setup only. */
    standing?: Standing | null
    run?: SetupRun
    /** Which page is open, and how far along it is. */
    screen: string
    at: number
    /** The setup got through just now. */
    celebrate: boolean
    onSkip?: () => void
    skipping?: boolean
    skipLabel?: string
    children: ReactNode
}

/** Stays on the page from the first step to the last, and so does the drawing in it. */
export function Page({ model, answers, standing = null, run, screen, at, celebrate, onSkip, skipping, skipLabel, children }: PageProps) {
    const [shown, show] = useState<Shown | null>(null)
    const picture = useRef<HTMLDivElement>(null)
    const machine = () => {
        const el = picture.current?.firstElementChild
        return el instanceof HTMLElement ? glide(el) : undefined
    }
    const t = useT()
    const { t: tl } = useTranslation("layout")
    const navigate = useNavigate()
    const { data: status } = useQuery({
        queryKey: queryKeys.settingsStatus(),
        queryFn: () => settingsApi.getStatus(),
        staleTime: 5 * 60_000,
        retry: false,
    })
    const version = status?.hub?.version
    // The brand is a plain link; keep it inside the panel.
    const onHeaderClick = (e: MouseEvent<HTMLElement>) => {
        if (!(e.target as HTMLElement).closest("a") || e.metaKey || e.ctrlKey || e.shiftKey) return
        e.preventDefault()
        navigate("/dashboard")
    }
    return (
        <div className="flex min-h-dvh flex-col bg-background max-md:has-[[data-pinned]]:pb-[calc(6.5rem+env(safe-area-inset-bottom))]">
            <AppHeader
                logo={logo} title={tl("brand")} homeHref="/dashboard" onClick={onHeaderClick}
                actions={
                    <>
                        <LanguageMenu className="max-md:h-11" />
                        {onSkip && (
                            <Button variant="ghost" className="text-muted-foreground max-md:h-11" onClick={onSkip} loading={skipping}>
                                {skipLabel ?? t("skip")}
                            </Button>
                        )}
                    </>
                }
            />
            {children && (
                <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-8 pt-7 pb-10 max-md:gap-4 max-md:p-4">
                    <Reveal open={shown?.current !== undefined}>
                        {shown?.current !== undefined && (
                            <StepList
                                steps={model.steps.map((id) => ({ id, name: t(`steps.${id}`) }))} current={shown.current} label={t("steps.label")} done={t("steps.done")}
                                count={shown.current < model.steps.length ? t("steps.count", { n: shown.current + 1, total: model.steps.length }) : undefined}
                            />
                        )}
                    </Reveal>
                    <div className="grid min-h-[580px] overflow-clip rounded-xl border border-border bg-card shadow-sm max-md:min-h-0 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
                        <ShowContext.Provider value={show}><Step id={screen} at={at}>{children}</Step></ShowContext.Provider>
                        <Around on={shown?.stage} before={machine}>
                        <div
                            ref={picture} data-stage={shown?.stage}
                            className={cn(
                                "flex min-w-0 items-center justify-center border-border bg-surface-alt p-6 max-lg:order-first max-lg:border-b max-md:px-0 max-md:py-3 lg:border-s",
                                // The phone in this one stands on the edge of the card.
                                shown?.stage === "wifi" && "items-end pb-0 max-md:pb-0",
                            )}
                        >
                            {shown && <WizardDrawing {...shown} model={model} answers={answers} standing={standing} run={run} celebrate={celebrate} />}
                        </div>
                        </Around>
                    </div>
                </main>
            )}
            <AppFooter>
                <span>{tl("footer", { year: String(new Date().getFullYear()), brand: tl("brand") })}{version && <> <span dir="ltr">{version}</span></>}</span>
            </AppFooter>
        </div>
    )
}

export interface ScreenProps {
    /** Tells one screen from the next, for the focus and the page title. */
    id: string
    title: string
    lead?: ReactNode
    children: ReactNode
    back?: ReactNode
    next?: ReactNode
    /** Why Next can't be pressed. */
    why?: string
    /** What the drawing and the step list show meanwhile. */
    view: Shown
    onSubmit?: () => void
    /** Said to screen readers when it changes. */
    say?: string
}

export const WHY_ID = "setup-why"

/** The words and buttons of one step, next to the drawing. */
export function Screen({ id, title, lead, children, back, next, why, view, onSubmit, say }: ScreenProps) {
    const heading = useRef<HTMLHeadingElement>(null)
    const form = useRef<HTMLFormElement>(null)
    const arrived = useContext(ArrivalContext)
    usePageTitle(title)
    useShow(view)
    useEffect(() => {
        if (!arrived(id)) return
        heading.current?.focus({ preventScroll: true })
        window.scrollTo?.({ top: 0 })
    }, [id, arrived])

    const submit = (e: FormEvent) => {
        e.preventDefault()
        onSubmit?.()
    }
    return (
        <SameStep id={id} of={form}>
        <form ref={form} data-screen={id} onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-6 p-8 max-md:gap-5 max-md:px-4 max-md:py-5">
            <div>
                <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-[-0.3px] outline-none rtl:tracking-normal">{title}</h1>
                {lead && <p className="mt-1.5 text-pretty text-text-secondary">{lead}</p>}
            </div>
            {children}
            {(back || next) && (
                <div data-pinned className="mt-auto flex items-center gap-2 pt-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:flex-wrap max-md:border-t max-md:border-border max-md:bg-card max-md:px-4 max-md:pt-3 max-md:pb-[calc(12px+env(safe-area-inset-bottom))] max-md:[&>[data-slot=button]]:h-11 max-md:[&>[data-slot=button]]:flex-1">
                    {back}
                    <span id={WHY_ID} className={cn("flex-1 pe-1 text-end text-sm text-text-secondary max-md:order-first max-md:basis-full max-md:pe-0 max-md:text-start", !why && "max-md:hidden")}>{why}</span>
                    {next}
                </div>
            )}
            <p role="status" className="sr-only">{say}</p>
        </form>
        </SameStep>
    )
}
