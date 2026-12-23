import { useEffect, useRef, useState } from "react"
import { Navigate, useNavigate, useSearchParams } from "react-router"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { PageSpinner } from "@/components/ui/page-spinner"
import { panelSays } from "@/lib/panel-says"
import { useApplyServer, useServerRun, useSetWizard, useSetup } from "@/lib/queries"
import { queryKeys } from "@/lib/queries/keys"
import { toast } from "@/lib/toast"
import type { ServerRun } from "@/lib/types/setup"
import { useFinish } from "../finish"
import { AddressStep } from "./address-step"
import { toRequest, useAnswers } from "./answers"
import { ApplyStep } from "./apply-step"
import { Frame, TITLE_ID } from "./frame"
import { PersonStep } from "./person-step"
import { PhoneSteps } from "./phone-steps"
import { ReviewStep } from "./review-step"
import type { Apply, StepProps } from "./step-props"
import { isFormStep, stepFor, type Step } from "./steps"

/** How far along each screen is. Those in between are a way round, not a step. */
const PLACE: Record<Step, number> = { address: 0, domain: 0.5, person: 1, review: 2, apply: 3, scan: 4, "no-connection": 4.5, connected: 5 }

function barAt(step: Step, run: ServerRun | undefined): number | null {
    switch (step) {
        case "address":
        case "domain":
            return 0
        case "person":
            return 1
        case "review":
            return 2
        case "apply":
            // A failed one is back at the review.
            return run?.phase === "applying" ? 3 : 2
        default:
            return null
    }
}

/** Sets up a VPN server: an address, a first person, and their phone on it. */
export default function ServerSetup() {
    const { t } = useTranslation("setupServer")
    const navigate = useNavigate()
    const qc = useQueryClient()
    const [params] = useSearchParams()
    const asked = params.get("step")
    const { data: view } = useSetup()
    const { answers, update, clear } = useAnswers()
    const [starting, setStarting] = useState(false)
    const runQuery = useServerRun({ poll: asked === "apply" && !starting })
    const run = runQuery.data
    const { mutateAsync: applyServer, error: refused, submittedAt: refusedAt } = useApplyServer()
    const { mutate: setWizard } = useSetWizard()
    const skipping = useSetWizard()

    const step = stepFor(asked, view, run, answers)
    const phase = run?.phase
    const screen = step === "apply" ? `apply ${phase}` : step

    const celebrate = useFinish(step === "connected")

    // Where to go on after a reload, on any device. A finished setup stays finished.
    const report = step === "domain" ? "address" : step
    const wizard = view?.wizard
    const known = view?.step
    useEffect(() => {
        if (runQuery.isPending || !wizard || wizard === "done" || !isFormStep(report)) return
        if (wizard === "in_progress" && known === report) return
        setWizard({ wizard: "in_progress", step: report })
        // Once per step: a refused report isn't worth a second try.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [report, runQuery.isPending])

    // Every new screen starts at its title, but not the first one after a page load.
    const last = useRef<string | null>(null)
    useEffect(() => {
        if (runQuery.isPending) return
        if (last.current && last.current !== screen) {
            document.getElementById(TITLE_ID)?.focus({ preventScroll: true })
            window.scrollTo({ top: 0 })
        }
        last.current = screen
    }, [screen, runQuery.isPending])

    // The server marks the setup done by itself; the dashboard must know before anyone goes there.
    useEffect(() => {
        if (phase === "done") void qc.invalidateQueries({ queryKey: queryKeys.setupView() })
    }, [phase, qc])

    // Said once, for the setup this browser followed.
    const followed = useRef(false)
    useEffect(() => {
        if (phase === "applying") followed.current = true
        if (!followed.current) return
        if (phase === "done") toast.success(t("apply.done"))
        if (phase === "failed") toast.error(t("failed.toast"))
        if (phase === "done" || phase === "failed") followed.current = false
    }, [phase, t])

    const go: StepProps["go"] = (next, { replace = false, change } = {}) =>
        void navigate({ pathname: "/setup", search: `?step=${next}` }, { replace, state: change ? { change } : null })

    const leave = (to: string) => {
        clear()
        navigate(to)
    }

    // Two quick presses must not make two people.
    const busy = useRef(false)
    const start: Apply["start"] = async ({ port, runPort, runOpens }) => {
        if (busy.current) return
        busy.current = true
        setStarting(true)
        const before = run?.id
        let begun: ServerRun | undefined
        try {
            const request = toRequest(answers)
            begun = await applyServer({ ...request, connection: { ...request.connection, port } })
        } catch (error) {
            // It may have started although the answer got lost, or from another browser.
            const { data } = await runQuery.refetch()
            if (data?.id && (data.phase === "applying" || data.id !== before)) begun = data
            else toast.error(t("review.applyFailed"), { description: error instanceof Error ? panelSays(error.message) : undefined })
        }
        if (begun) {
            update({ run: begun.id, runPort, runOpens })
            go("apply")
        }
        busy.current = false
        setStarting(false)
    }

    const skip = () => {
        if (view?.wizard === "done") return leave("/dashboard")
        skipping.mutate({ wizard: "skipped" }, {
            onSuccess: () => {
                toast.success(t("skipped"), { description: t("skippedDetail") })
                leave("/dashboard")
            },
            onError: () => toast.error(t("skipFailed")),
        })
    }

    if (runQuery.isPending) return <PageSpinner />

    const props: StepProps = {
        step, view, answers, update, go, run, leave,
        lost: runQuery.isError,
        apply: { start: (ask) => void start(ask), busy: starting, refused, refusedAt },
    }

    return (
        <Frame
            current={barAt(step, run)}
            // A setup that fails stays on its page, with its rows.
            screen={step === "apply" && phase === "idle" ? "stopped" : step}
            at={PLACE[step]}
            celebrate={celebrate}
            leave={isFormStep(step) ? { label: t(view?.wizard === "done" ? "close" : "skip"), onClick: skip, busy: skipping.isPending } : undefined}
        >
            {step === asked ? null : <Navigate to={{ pathname: "/setup", search: `?step=${step}` }} replace />}
            {step === "address" || step === "domain" ? <AddressStep {...props} /> : null}
            {step === "person" ? <PersonStep {...props} /> : null}
            {step === "review" ? <ReviewStep {...props} /> : null}
            {step === "apply" ? <ApplyStep {...props} /> : null}
            {barAt(step, run) === null ? <PhoneSteps {...props} /> : null}
        </Frame>
    )
}
