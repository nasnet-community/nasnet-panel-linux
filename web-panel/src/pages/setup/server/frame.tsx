import { createContext, use, useLayoutEffect, useState, type MouseEvent, type ReactNode, type SyntheticEvent } from "react"
import { useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { AppFooter, AppHeader, Button } from "@nasnet-community/ui"
import logo from "@/assets/nasnet-logo.png"
import { LanguageMenu } from "@/components/layouts/language-menu"
import { ServerDrawing, type ServerDrawingProps } from "@/components/machine"
import { Reveal, Step, Swap } from "@/components/motion"
import { settingsApi } from "@/lib/api/settings"
import { queryKeys } from "@/lib/queries/keys"
import { StepList } from "../step-list"

const STEP_NAMES = ["address", "person", "review"] as const

/** Focus goes here on every new screen. */
export const TITLE_ID = "setup-title"

interface FrameProps {
    /** 0 to 2, 3 while everything is being applied, null after that. */
    current: number | null
    leave?: { label: string; onClick: () => void; busy: boolean }
    /** Which screen is open, and how far along it is. */
    screen: string
    at: number
    /** The first person got in just now. */
    celebrate: boolean
    children: ReactNode
}

export function Frame({ current, leave, screen, at, celebrate, children }: FrameProps) {
    const { t } = useTranslation(["setupServer", "layout"])
    const navigate = useNavigate()
    const { data: status } = useQuery({
        queryKey: queryKeys.settingsStatus(),
        queryFn: () => settingsApi.getStatus(),
        staleTime: 60_000,
    })
    const version = status?.hub.version

    // AppHeader's brand is a plain link; keep it inside the SPA.
    const onHeaderClick = (e: MouseEvent<HTMLElement>) => {
        if (!(e.target as HTMLElement).closest("a") || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        navigate("/setup")
    }

    return (
        <div className="flex min-h-dvh flex-col bg-background">
            <AppHeader
                logo={logo}
                title={t("layout:brand")}
                homeHref="/setup"
                onClick={onHeaderClick}
                actions={
                    <>
                        <LanguageMenu className="max-md:h-11" />
                        {leave ? (
                            <Button variant="ghost" className="text-muted-foreground max-md:h-11" onClick={leave.onClick} loading={leave.busy}>
                                {leave.label}
                            </Button>
                        ) : null}
                    </>
                }
            />
            <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-4 p-4 md:gap-6 md:px-8 md:pt-7 md:pb-10">
                <Reveal open={current !== null}>
                    {current === null ? null : (
                        <StepList
                            steps={STEP_NAMES.map((id) => ({ id, name: t(`steps.${id}`) }))} current={current} label={t("steps.label")} done={t("apply.ok")}
                            count={t("steps.of", { n: Math.min(current + 1, STEP_NAMES.length), total: STEP_NAMES.length })}
                        />
                    )}
                </Reveal>
                <Card screen={screen} at={at} celebrate={celebrate}>{children}</Card>
            </main>
            <AppFooter>
                <span>{t("layout:footer", { year: new Date().getFullYear(), brand: t("layout:brand") })}{version ? <> <span dir="ltr">{version}</span></> : null}</span>
            </AppFooter>
        </div>
    )
}

const Draw = createContext<(drawing: ServerDrawingProps) => void>(() => {})

/** Words on one side, the server on the other. The drawing stays while the steps change beside it. */
function Card({ screen, at, celebrate, children }: Pick<FrameProps, "screen" | "at" | "celebrate" | "children">) {
    const [drawing, draw] = useState<ServerDrawingProps>({})
    return (
        <section aria-labelledby={TITLE_ID} className="grid overflow-hidden rounded-xl border border-border bg-card shadow-sm md:min-h-[560px] md:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
            <Draw value={draw}><Step id={screen} at={at}>{children}</Step></Draw>
            <div className="relative flex min-w-0 items-center justify-center border-border bg-surface-alt py-3 max-md:order-first max-md:border-b md:border-s md:p-6">
                <ServerDrawing {...drawing} celebrate={celebrate} />
            </div>
        </section>
    )
}

interface ScreenProps {
    title: string
    lead?: ReactNode
    /** What the server beside the words shows. */
    drawing: ServerDrawingProps
    foot: ReactNode
    onSubmit?: () => void
    children?: ReactNode
}

/** One screen of the wizard. */
export function Screen({ title, lead, drawing, foot, onSubmit, children }: ScreenProps) {
    const draw = use(Draw)
    useLayoutEffect(() => draw(drawing))

    const submit = (e: SyntheticEvent) => {
        e.preventDefault()
        onSubmit?.()
    }
    return (
        <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-5 px-4 py-5 md:gap-6 md:p-8">
            <Swap as="div" fit on={title}>
                <h1 id={TITLE_ID} tabIndex={-1} className="text-xl font-semibold tracking-[-0.3px] outline-none">{title}</h1>
                {lead ? <p className="mt-1.5 text-base text-pretty text-text-secondary">{lead}</p> : null}
            </Swap>
            {children}
            <div data-pinned className="mt-auto flex items-center gap-2 pt-2 max-md:flex-wrap max-md:[&_button]:h-11 max-md:[&>button]:flex-1 max-md:[&>button:only-of-type]:text-lg">{foot}</div>
        </form>
    )
}

/** Keeps the main button at the end of the row. */
export function Grow() {
    return <span className="flex-1 max-md:hidden" />
}
