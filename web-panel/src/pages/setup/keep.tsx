import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { CircleAlert, CircleCheck, Clock, House } from "lucide-react"
import { AppFooter, AppHeader, Button, Spinner } from "@nasnet-community/ui"
import logo from "@/assets/nasnet-logo.png"
import { LanguageMenu } from "@/components/layouts/language-menu"
import { Reveal, Swap } from "@/components/motion"
import { usePageTitle } from "@/hooks/use-page-title"
import { ApiError } from "@/lib/api"
import { useConfirmSetupByToken } from "@/lib/queries"
import { useAuthStore } from "@/store/auth-store"
import { setupGotThrough } from "./finish"

type Outcome = "working" | "applying" | "outside" | "kept" | "late" | "wrong" | "none" | "failed"

const DONE = "/setup?step=done"
const TRY_EVERY = { applying: 2000, outside: 2000, failed: 5000 }

/** The home network drops out for a moment while the setup is applied. */
const DROPS_FOR = 20_000

const ICONS = { kept: CircleCheck, outside: House, late: Clock, wrong: CircleAlert, none: CircleAlert, failed: CircleAlert }

function outcomeOf(e: unknown): Outcome {
    const status = e instanceof ApiError ? e.status : 0
    // The panel's login closes from outside with this setup, so only home can keep it.
    if (status === 409 && (e as ApiError).message.includes("from the home network")) return "outside"
    return status === 409 ? "applying" : status === 410 ? "late" : status === 403 || status === 400 ? "wrong" : "failed"
}

/** The new address after a setup. Opening it proves the router can be reached there. */
export default function SetupKeep() {
    const { t } = useTranslation("setupRouter")
    const { t: tl } = useTranslation("layout")
    const signedIn = useAuthStore((s) => s.isAuthenticated)
    const [token] = useState(() => window.location.hash.slice(1))
    const [outcome, setOutcome] = useState<Outcome>(token ? "working" : "none")
    const { mutateAsync: confirm } = useConfirmSetupByToken()
    const heading = useRef<HTMLHeadingElement>(null)
    const asking = useRef<Promise<Outcome> | null>(null)
    const appliedAt = useRef(-Infinity)
    usePageTitle(t("keep.pageTitle"))

    // Off the address bar before anyone can copy, bookmark or share it.
    useLayoutEffect(() => {
        if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
    }, [])

    // One question at a time, however often it's asked.
    const ask = useCallback(() => {
        asking.current ??= confirm(token)
            .then((): Outcome => "kept", (e: unknown) => {
                const now = performance.now()
                const next = outcomeOf(e)
                if (next === "applying") appliedAt.current = now
                return next === "failed" && now - appliedAt.current < DROPS_FOR ? "applying" : next
            })
            .finally(() => { asking.current = null })
        return asking.current
    }, [confirm, token])

    useEffect(() => {
        if (outcome === "kept") setupGotThrough()
        if (outcome === "working") void ask().then(setOutcome)
        if (outcome !== "failed" && outcome !== "applying" && outcome !== "outside") return
        // Three minutes go by fast, so it asks again without a click.
        const timer = setInterval(() => void ask().then(setOutcome), TRY_EVERY[outcome])
        return () => clearInterval(timer)
    }, [outcome, ask])

    const busy = outcome === "working" || outcome === "applying"
    useEffect(() => { if (!busy) heading.current?.focus({ preventScroll: true }) }, [busy, outcome])

    const Icon = outcome === "working" || outcome === "applying" ? null : ICONS[outcome]
    const tone = outcome === "kept" ? "bg-success-soft text-success-text" : outcome === "late" || outcome === "outside" ? "bg-warning-soft text-warning-text" : "bg-destructive-soft text-destructive-text"
    const title = outcome === "working" ? t("keep.working") : t(`keep.${outcome}`)
    const onward = outcome === "kept" ? t("keep.see") : t("keep.panel")
    return (
        <div className="flex min-h-dvh flex-col bg-background">
            <AppHeader logo={logo} title={tl("brand")} actions={<LanguageMenu className="max-md:h-11" />} />
            <main className="flex flex-1 items-center justify-center p-4">
                <div className="flex w-full max-w-[432px] flex-col gap-6 rounded-xl border border-border bg-card p-8 shadow-sm max-md:px-4 max-md:py-6">
                    <div aria-live="polite" className="flex flex-col gap-4">
                        <span aria-hidden className={`flex size-10 items-center justify-center rounded-full transition-colors duration-(--dur-base) ${Icon ? tone : "bg-surface-3 text-muted-foreground"}`}>
                            <Swap on={busy ? "" : outcome} drawn={outcome === "kept"}>{Icon ? <Icon className="size-5" /> : <Spinner size="sm" />}</Swap>
                        </span>
                        <Swap as="div" fit on={outcome}>
                            <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-[-0.3px] outline-none rtl:tracking-normal">{title}</h1>
                            <p className="mt-1.5 text-pretty text-text-secondary">{t(`keep.${outcome}Text`)}</p>
                        </Swap>
                    </div>
                    <Reveal open={outcome === "failed"} className="grid"><Button className="max-md:h-11" onClick={() => void ask().then(setOutcome)}>{t("tryAgain")}</Button></Reveal>
                    <Reveal open={outcome === "kept" || outcome === "late" || outcome === "wrong" || outcome === "none"} className="grid">
                        <Button asChild className="max-md:h-11" variant={outcome === "kept" || outcome === "late" ? "default" : "outline"}>
                            {signedIn ? <Link to={DONE}>{onward}</Link> : <Link to={`/login?callbackUrl=${encodeURIComponent(DONE)}`}>{t("keep.login")}</Link>}
                        </Button>
                    </Reveal>
                </div>
            </main>
            <AppFooter><span dir="ltr">{tl("footer", { year: String(new Date().getFullYear()), brand: tl("brand") })}</span></AppFooter>
        </div>
    )
}
