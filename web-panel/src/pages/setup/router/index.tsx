import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useNavigate, useSearchParams } from "react-router"
import { useQueryClient } from "@tanstack/react-query"
import { PageSpinner } from "@/components/ui/page-spinner"
import { useSecondsLeft } from "@/hooks/use-seconds-left"
import { ApiError } from "@/lib/api"
import { verdictsFromError } from "@/lib/api/network"
import { panelSays } from "@/lib/panel-says"
import { useApplySetup, useConfirmSetup, useCurrentSetup, useSetWizard, useSetup, useSetupPlan, useSetupRun } from "@/lib/queries"
import { queryKeys } from "@/lib/queries/keys"
import { useRadios } from "@/lib/queries/use-network"
import { notAllBack } from "@/lib/queries/use-setup"
import { toast } from "@/lib/toast"
import type { SetupRequest, SetupRun, SetupView } from "@/lib/types/setup"
import { generateUUID } from "@/lib/utils"
import { setupGotThrough, useFinish } from "../finish"
import type { AfterProps } from "./after-props"
import { NO_ANSWERS, fromRequest, onWay, originOf, readAnswers, storeAnswers, useAnswers, type Answers } from "./answers"
import { newName, newNickname } from "./rules"
import { ArrivalContext } from "./arrival"
import type { Handover } from "./handover"
import { FORM_STEPS, asStep, buildModel, stepFor, toRequest, type FormStep, type Step } from "./model"
import { Page } from "./shell"
import { useStanding } from "./standing"
import { StepApply } from "./step-apply"
import { StepBack } from "./step-back"
import { StepChoose } from "./step-choose"
import { StepDone } from "./step-done"
import { StepReconnect } from "./step-reconnect"
import { StepReview } from "./step-review"
import { StepVPNRun } from "./step-vpn-run"
import { StepVPNServer } from "./step-vpn-server"
import { StepWan } from "./step-wan"
import { StepWifi } from "./step-wifi"
import { UnreadPage } from "./unread"
import { WINDOW_SECONDS } from "./use-clock"
import { useDetection } from "./use-detection"
import { verdictText } from "./use-plan"
import { WizardContext, type Reading, type Wizard } from "./wizard-context"
import { useWords } from "./words"

const moving = (run: SetupRun | undefined) => run?.phase === "applying" || run?.phase === "waiting"
const undone = (run: SetupRun | undefined) => run?.phase === "rolled_back" || run?.phase === "failed"

/** Where every page stands on the way, so the next one comes from the right side. */
const PLACE = { choose: 0, wan: 1, wifi: 2, vpnServer: 2.5, review: 3, back: 3.5, apply: 4, reconnect: 5, done: 6 }

/** Seconds without an answer, then the address has changed for this page too. */
const LOST_AFTER = 8

function isHere(urls: string[]): boolean {
    return urls.some((url) => {
        try {
            return new URL(url).origin === window.location.origin
        } catch {
            return false
        }
    })
}

export default function RouterSetup() {
    const { data: view } = useSetup()
    const [params] = useSearchParams()
    // As it was when this page opened: applying makes a first setup look like a second one.
    const [again] = useState(() => !!view?.setup)
    const { data: known } = useSetupRun()
    // No answer doesn't mean that nothing is running, so it keeps asking.
    const run = useSetupRun({ poll: !known })
    const current = useCurrentSetup(again)
    const [open, setOpen] = useState(false)

    // Until it ends, the router's own settings say nothing about the answers.
    const midway = moving(run.data) || notAllBack(run.data)
    const read = !again || (current.isFetchedAfterMount && current.isSuccess)
    const ready = !!view && !!run.data && (read || midway)
    // Once it's open, a later question that fails must not take the page away.
    if (ready && !open) setOpen(true)
    if (!view) return <PageSpinner />
    if (!ready && !open) {
        if (!run.data) return run.errorUpdateCount > 0 ? <UnreadPage what="run" onRetry={() => void run.refetch()} /> : <PageSpinner />
        return current.isFetchedAfterMount ? <UnreadPage what="settings" busy={current.isFetching} onRetry={() => void current.refetch()} /> : <PageSpinner />
    }

    const first = (): Answers => {
        const kept = readAnswers()
        const now = again ? current.data : undefined
        // Notes from before somebody changed the settings would put the old ones back.
        if (kept && (midway || kept.from === originOf(now))) return kept
        // Another browser started it, or this one lost its notes.
        if (run.data?.request && (midway || (!again && undone(run.data)))) return { ...fromRequest(run.data.request, false), again, from: originOf(now) }
        return now ? fromRequest(now, true) : { ...NO_ANSWERS, again }
    }
    return <Flow view={view} first={() => wanted(named(first()), params.get("step"), params.get("way"))} />
}

/** Whoever opens the VPN server's page wants one, so its switch is on. The link may name the way too. */
function wanted(a: Answers, step: string | null, way: string | null): Answers {
    if (step !== "vpnServer") return a
    const on = { ...a.vpnServer, on: true }
    return { ...a, vpnServer: way === "vps" || way === "public_ip" ? onWay(on, way) : on }
}

/** The home Wi-Fi and the first person have a name from the start, so nobody has to think of one. */
function named(a: Answers): Answers {
    const { wifi, vpnServer: v } = a
    return {
        ...a,
        wifi: wifi.ssid ? wifi : { ...wifi, ssid: newName() },
        // A router that has a VPN server already doesn't get a made-up person unasked.
        vpnServer: v.saved || v.person ? v : { ...v, person: newNickname() },
    }
}

function Flow({ view, first }: { view: SetupView; first: () => Answers }) {
    const { t, names } = useWords()
    const qc = useQueryClient()
    const navigate = useNavigate()
    const [params, setParams] = useSearchParams()
    const asked = asStep(params.get("step"))
    const fromReview = params.get("from") === "review"
    const { answers, secrets, update, setSecret } = useAnswers(first)

    const applying = useApplySetup()
    const { data: run } = useSetupRun()
    const inRun = moving(run)
    const follow = inRun || applying.isPending || asked === "apply" || asked === "done"
    const runQuery = useSetupRun({ poll: follow })

    const formScreen = !inRun && asked !== "apply" && asked !== "done"
    const detection = useDetection(formScreen && asked === "wan")
    const radios = useRadios()
    const known = useMemo(
        () => ({ detect: detection.detect, settled: detection.settled, ports: detection.ports, radios: radios.data ?? [] }),
        [detection.detect, detection.settled, detection.ports, radios.data],
    )
    const model = useMemo(() => buildModel(answers, secrets, known, names), [answers, secrets, known, names])

    const { check } = detection
    const [searchFirst] = useState(!moving(run))
    useEffect(() => { if (searchFirst) check(false) }, [searchFirst, check])

    // ── Which page this is ───────────────────────────────────────────────

    const kept = run?.phase === "kept"
    const start = asStep(view.step) ?? "choose"
    const [resume] = useState<Step>(() => (notAllBack(run) || (undone(run) && !readAnswers() && view.wizard !== "done") ? "apply" : answers.again ? "choose" : start))
    const step = asked ?? resume
    const after = inRun ? "apply" : step === "done" || step === "apply" ? (kept ? "done" : undone(run) ? "back" : null) : null
    const formStep: FormStep = stepFor(step === "apply" || step === "done" ? "review" : step, answers, model)
    const wifi: Reading = {
        known: !!radios.data, failed: !radios.data && radios.errorUpdateCount > 0, busy: radios.isFetching, again: () => void radios.refetch(),
    }
    // The Wi-Fi card is only known once the list is there. Until then the asked page stays.
    const settled = (wifi.known || wifi.failed) && detection.ready

    const go = useCallback((to: Step, back?: boolean, replace?: boolean) => {
        setParams(back ? { step: to, from: "review" } : { step: to }, { replace })
    }, [setParams])

    const url = after === "done" ? "done" : after ? "apply" : settled ? formStep : step
    // It moves from the link to the answers: a reload keeps it, and doesn't undo what is picked next.
    const hasWay = params.has("way")
    useEffect(() => { if (hasWay) storeAnswers(answers) }, [hasWay, answers])
    // Not on every answer: one given while the address still changes would undo the step it led to.
    useEffect(() => { if (asked !== url || hasWay) go(url, false, true) }, [asked, url, hasWay, go])

    const { mutate: report } = useSetWizard()
    const reported = useRef("")
    const reporting = !after && settled && !answers.again && view.wizard !== "done" ? formStep : ""
    useEffect(() => {
        if (!reporting || reported.current === reporting) return
        reported.current = reporting
        // Skipped once stays skipped, or the dashboard would lead back here every time.
        report({ wizard: view.wizard === "skipped" ? "skipped" : "in_progress", step: reporting })
    }, [reporting, report, view.wizard])

    // ── Leaving ──────────────────────────────────────────────────────────

    const skip = useSetWizard()
    const leave = () => {
        if (answers.again) {
            storeAnswers(null)
            navigate("/dashboard")
            return
        }
        skip.mutate({ wizard: "skipped", step: formStep }, {
            onSuccess: () => {
                toast.info(t("skipped"))
                navigate("/dashboard")
            },
            onError: () => void toast.error(t("skipFailed")),
        })
    }

    // ── Applying ─────────────────────────────────────────────────────────

    const [refused, setRefused] = useState<{ answers: Answers; verdicts: Wizard["refused"] & object } | null>(null)
    const attempt = useRef("")
    const busy = useRef(false)
    const { mutateAsync: sendSetup, isPending: sending } = applying
    const apply = async (req: SetupRequest) => {
        if (busy.current) return
        busy.current = true
        setRefused(null)
        // The same number after a lost answer, so the router doesn't start twice.
        attempt.current ||= generateUUID()
        try {
            await sendSetup({ ...req, request_id: attempt.current })
            attempt.current = ""
            go("apply")
        } catch (e) {
            const answered = e instanceof ApiError && !!e.status
            if (answered) attempt.current = ""
            const verdicts = verdictsFromError(e)
            const now = await runQuery.refetch()
            if (moving(now.data)) {
                go("apply")
                return
            }
            const message = verdicts.length > 0 ? "" : answered && e instanceof Error ? panelSays(e.message) : t("review.noAnswer")
            setRefused({ answers, verdicts: { verdicts, message } })
            toast.error(t("review.notApplied"), { description: message || verdicts.map(verdictText).join(" ") })
            // Only the review has the box to tick.
            if (asked !== "review" && verdicts.some((v) => v.level === "confirm")) go("review")
        } finally {
            busy.current = false
        }
    }

    // The token comes with the first answer and may be gone from later ones.
    const [handover, setHandover] = useState<Handover>({ urls: [], token: "" })
    if (run && moving(run)) {
        const next = { urls: run.panel_urls.length > 0 ? run.panel_urls : handover.urls, token: run.confirm_token || handover.token }
        if (next.token !== handover.token || next.urls.join() !== handover.urls.join()) setHandover(next)
    }

    const silent = follow && (runQuery.isError || runQuery.fetchStatus === "paused")
    const waiting = run?.phase === "waiting"
    const answeredAt = runQuery.dataUpdatedAt
    const patience = useSecondsLeft(silent ? { seconds: LOST_AFTER, answeredAt } : {})
    // Gone before it said how long: the whole window, counted from its last answer.
    const left = useSecondsLeft(
        waiting ? { seconds: run.seconds_left, deadlineUnix: run.deadline_unix, answeredAt, window: WINDOW_SECONDS }
            : inRun ? { seconds: WINDOW_SECONDS, answeredAt } : {},
    )
    const reconnect = inRun && !!run?.address_changes && !isHere(run.panel_urls) && (waiting || patience === 0)

    // Reaching the router again is the proof it waits for.
    const { mutate: keep, isPending: keeping, isSuccess: keptOnce, variables: keptPlan } = useConfirmSetup()
    const reached = waiting && !silent && !reconnect
    const planId = run?.plan_id ?? 0
    useEffect(() => {
        if (reached && !keeping && !(keptOnce && keptPlan === planId)) keep(planId)
    }, [reached, keeping, keptOnce, keptPlan, planId, keep, answeredAt])

    const wasKept = useRef(kept)
    useEffect(() => {
        if (kept && !wasKept.current) {
            setupGotThrough()
            storeAnswers(null)
            void qc.invalidateQueries({ queryKey: queryKeys.setupView() })
        }
        wasKept.current = kept
    }, [kept, qc])
    const celebrate = useFinish(after === "done")

    // ── Pages ────────────────────────────────────────────────────────────

    const lastScreen = useRef("")
    const arrived = useCallback((screen: string) => {
        const before = lastScreen.current
        lastScreen.current = screen
        return before !== "" && before !== screen
    }, [])
    const { mutateAsync: plan } = useSetupPlan()
    const request = useCallback<Wizard["request"]>((change = {}, secret = {}, confirmed = false) => {
        const a = { ...answers, ...change }
        const s = { ...secrets, ...secret }
        return toRequest(a, s, buildModel(a, s, known, names), "", confirmed)
    }, [answers, secrets, known, names])

    const standing = useStanding({ answers, secrets, model, known, names, undone: after === "back", quiet: after === "apply" || after === "done" })

    // Until the Wi-Fi card is known its page counts as there, or it would be passed over.
    const steps = FORM_STEPS.filter((s) => model.steps.includes(s) || (s === "wifi" && !wifi.known && !wifi.failed))
    const order = steps.indexOf(formStep)
    const wizard: Wizard = {
        answers, secrets, update, setSecret, model, detection, standing, reading: { ports: detection.reading, wifi }, request, plan,
        go,
        next: () => go(fromReview ? "review" : steps[order + 1] ?? "review"),
        back: () => go(fromReview ? "review" : steps[order - 1] ?? "choose"),
        apply: (req) => void apply(req), applying: sending,
        refused: refused?.answers === answers ? refused.verdicts : null,
        leave, leaving: skip.isPending,
    }

    // Turning it off is held and started too, but nobody connects after that. Without a home line the request leaves it out.
    const hasVPNServer = !!run?.request?.vpn_server?.on && (run.vpn_server?.state === "held" || run.vpn_server?.state === "started")
    const screen = after === "apply" && reconnect ? "reconnect" : after ?? formStep
    let body: ReactNode = null
    if (after && run) {
        const props: AfterProps = { run, model, answers, secrets, handover, lost: silent, applying: sending, apply: (req) => void apply(req) }
        const missing = !wifi.known || !detection.reading.known || !!model.wifiProblem || model.vpnMissing || !!model.vpnServer?.problem || model.lines.some((l) => l.problem)
        const why = refused ? refused.verdicts.message || refused.verdicts.verdicts.map(verdictText).join(" ") : ""
        if (after === "apply") body = reconnect ? <StepReconnect {...props} left={left ?? WINDOW_SECONDS} /> : <StepApply {...props} />
        else if (after === "done") body = hasVPNServer ? <StepVPNRun {...props} /> : <StepDone {...props} />
        else body = (
            <StepBack
                {...props} refused={why} onChange={() => go("review")} onLater={leave} leaving={skip.isPending}
                onRetry={() => (missing ? go("review") : void apply(request()))}
            />
        )
    } else if (settled || formStep === "choose" || step === formStep) {
        body = formStep === "choose" ? <StepChoose /> : formStep === "wan" ? <StepWan /> : formStep === "wifi" ? <StepWifi /> : formStep === "vpnServer" ? <StepVPNServer /> : <StepReview />
    }

    return (
        <ArrivalContext.Provider value={arrived}>
            <WizardContext.Provider value={wizard}>
                <Page
                    model={model} answers={answers} standing={standing} run={after ? run : undefined} screen={screen} at={PLACE[screen]} celebrate={celebrate}
                    onSkip={after ? undefined : leave} skipping={skip.isPending} skipLabel={answers.again ? t("close") : undefined}
                >
                    {body}
                </Page>
            </WizardContext.Provider>
        </ArrivalContext.Provider>
    )
}
