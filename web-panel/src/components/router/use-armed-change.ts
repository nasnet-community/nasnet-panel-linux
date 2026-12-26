import { useCallback, useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { isMissing } from "@/components/dashboard/use-events-feed"
import { useSecondsLeft } from "@/hooks/use-seconds-left"
import { ApiError } from "@/lib/api"
import {
    CONFIRM_SECONDS, askEnding, confirmWithFallback, getNetworkState, rollbackNetworkApply, secondsToConfirm, verdictsFromError,
} from "@/lib/api/network"
import { panelSays } from "@/lib/panel-says"
import { queryKeys } from "@/lib/queries/keys"
import { toast } from "@/lib/toast"
import { generateUUID } from "@/lib/utils"
import type { NetworkApply, NetworkPlan, NetworkState, Verdict } from "@/lib/types/network"

export interface StepContext {
    /** The person typed CONFIRM. */
    confirmed: boolean
    /** Marks a role change, so its outcome is found even when the answer got lost. */
    request_id: string
}

export interface Change {
    title: string
    /** What happens, in plain words. */
    what?: string
    /** What comes back when nobody keeps it. A full sentence. */
    back: string
    changes?: { label: string; from: string; to: string }[]
    /** The button that starts it. */
    go: string
    removes?: boolean
    /** What to know before it starts. Level "confirm" asks to type CONFIRM. */
    notes?: Verdict[]
    /** Dry run, for changes that have one. */
    check?: () => Promise<NetworkPlan>
    /** One after the other. All but the last are kept by themselves. Null means there was nothing to change. */
    steps: ((ctx: StepContext) => Promise<(NetworkApply & { verdicts?: Verdict[] }) | null>)[]
    /** The way to do it on a panel that doesn't know the first step yet. */
    older?: Change["steps"]
    /** Where the panel answers afterwards, when that moves. */
    newOrigin?: string
    /** Said when a later step fails and the first ones stay. */
    halfway?: string
    done: string
    /** Runs once it is kept. */
    after?: () => Promise<unknown> | void
}

export type ChangeStep = "checking" | "review" | "applying" | "pending" | "waiting" | "keeping" | "back" | "failed"

// The backend refuses this one until it is told to go on, so it is a question, not a no.
const ASKS = "V18"
const asAsked = (verdicts: Verdict[] | null | undefined): Verdict[] =>
    (verdicts ?? []).map((v) => (v.rule === ASKS ? { ...v, level: "confirm" } : v))

const ACTIVE: ChangeStep[] = ["applying", "pending", "waiting"]
const POLL_MS = 2000
// The old address is gone by then, and the time to keep it already runs.
const MOVED_MS = 3000

type Applied = Pick<NetworkApply, "plan_id" | "confirm_deadline_unix" | "confirm_seconds_left"> & { answeredAt: number }

/** Sends a change that can cut the browser off, and follows it until it is kept or back. */
export function useArmedChange(change: Change, altOrigin: string, onKept: () => void) {
    const { t } = useTranslation("router")
    const qc = useQueryClient()
    const [stage, setStep] = useState<ChangeStep>(change.check ? "checking" : "review")
    const [plan, setPlan] = useState<NetworkPlan>({ ops: [], verdicts: change.notes ?? [] })
    const [message, setMessage] = useState("")
    const [said, setSaid] = useState<Verdict[]>([])
    const [applied, setApplied] = useState<Applied | null>(null)
    const left = useSecondsLeft(stage === "pending" && applied
        ? { seconds: applied.confirm_seconds_left, deadlineUnix: applied.confirm_deadline_unix, answeredAt: applied.answeredAt, window: CONFIRM_SECONDS }
        : {})
    // out of time, so only the router knows how it ended
    const step: ChangeStep = stage === "pending" && left === 0 ? "waiting" : stage
    const alive = useRef(true)
    const requestID = useRef("")
    // the last change before this one: anything newer is ours
    const before = useRef<number | null>(null)
    const onLast = useRef(false)
    const settled = useRef(false)
    const moved = useRef<ReturnType<typeof setTimeout>>(undefined)

    const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: queryKeys.network }), [qc])

    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
            clearTimeout(moved.current)
        }
    }, [])

    const kept = useCallback(async () => {
        if (settled.current) return
        settled.current = true
        try {
            await change.after?.()
        } catch (error) {
            // the change itself is kept, so the dialog must still close
            toast.error(t("change.afterFailed"), { description: error instanceof Error ? panelSays(error.message) : undefined })
        }
        refresh()
        onKept()
    }, [change, onKept, refresh, t])

    useEffect(() => {
        if (!change.check) return
        let stale = false
        change.check().then(
            (found) => {
                if (stale) return
                setPlan({ ops: found.ops ?? [], verdicts: [...(change.notes ?? []), ...asAsked(found.verdicts)] })
                setStep("review")
            },
            (error: unknown) => {
                if (stale) return
                const verdicts = asAsked(verdictsFromError(error))
                setPlan({ ops: [], verdicts })
                if (verdicts.length === 0) setMessage(error instanceof Error ? panelSays(error.message) : t("change.noAnswer"))
                setStep("review")
            },
        )
        return () => { stale = true }
        // the change is fixed while its dialog is open
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const isOurs = useCallback((state: NetworkState) => {
        if (state.pending_request_id === requestID.current || state.last_apply_request_id === requestID.current) return true
        return before.current !== null && (state.last_apply_id ?? 0) > before.current && !state.last_apply_request_id
    }, [])

    // A lost answer or a countdown that ran out says nothing about the outcome. Only the router does.
    const active = ACTIVE.includes(step)
    useEffect(() => {
        if (!active) return
        let stopped = false
        let timer: ReturnType<typeof setTimeout>
        const look = async () => {
            try {
                const { data: state } = await getNetworkState()
                if (stopped || !state || !onLast.current || !isOurs(state)) return
                if (state.pending_plan_id) {
                    const { pending_plan_id: plan_id, confirm_deadline_unix, confirm_seconds_left } = state
                    setApplied({ plan_id, confirm_deadline_unix, confirm_seconds_left, answeredAt: Date.now() })
                    if (state.last_apply_phase === "applied") setStep("pending")
                } else if (state.last_apply_phase === "confirmed") {
                    void kept()
                } else if (state.last_apply_phase === "rolled_back") {
                    setStep("back")
                    refresh()
                } else if (state.last_apply_phase === "failed") {
                    setMessage(state.last_apply_error || t("change.failedText"))
                    setStep("failed")
                    refresh()
                }
            } catch {
                // Out of reach for a moment is what this waits for.
            } finally {
                if (!stopped) timer = setTimeout(look, POLL_MS)
            }
        }
        timer = setTimeout(look, POLL_MS)
        return () => {
            stopped = true
            clearTimeout(timer)
        }
    }, [active, isOurs, kept, refresh, t])

    async function start(confirmed: boolean, steps = change.steps): Promise<void> {
        setMessage("")
        setSaid([])
        setStep("applying")
        onLast.current = false
        before.current = await getNetworkState().then((r) => r.data?.last_apply_id ?? 0, () => null)
        for (const [i, run] of steps.entries()) {
            const last = i === steps.length - 1
            requestID.current = generateUUID()
            onLast.current = last
            if (last && change.newOrigin) moved.current = setTimeout(() => setStep((s) => (s === "applying" ? "waiting" : s)), MOVED_MS)
            try {
                const sent = await run({ confirmed, request_id: requestID.current }).finally(() => clearTimeout(moved.current))
                if (!sent) {
                    if (last && alive.current) await kept()
                    continue
                }
                if (sent.verdicts?.length) setSaid((v) => [...v, ...sent.verdicts!])
                if (last) {
                    if (!alive.current) return
                    setApplied({ ...sent, answeredAt: Date.now() })
                    setStep("pending")
                    refresh()
                } else {
                    const ending = await confirmWithFallback(sent.plan_id, secondsToConfirm(sent), change.newOrigin ?? altOrigin)
                    if (ending === "kept") before.current = sent.plan_id
                    else throw new Error(ending === "undone" ? t("change.wentBack") : t("change.noAnswer"))
                }
            } catch (error) {
                if (!alive.current) return
                if (i === 0 && change.older && steps !== change.older && isMissing(error)) return start(confirmed, change.older)
                const refused = error instanceof ApiError && !!error.status && error.status >= 400 && error.status < 500
                if (i > 0) {
                    setMessage([change.halfway, error instanceof Error ? panelSays(error.message) : ""].filter(Boolean).join(" "))
                    setStep("failed")
                    refresh()
                } else if (refused || !last) {
                    const verdicts = asAsked(verdictsFromError(error))
                    setPlan((p) => ({ ops: p.ops, verdicts: [...(change.notes ?? []), ...verdicts] }))
                    if (verdicts.length === 0) setMessage(error instanceof Error ? panelSays(error.message) : t("change.noAnswer"))
                    setStep("review")
                } else {
                    // it may well have gone through, so wait for the router to say
                    setStep("waiting")
                }
                return
            }
        }
    }

    async function keep() {
        if (!applied) return
        setMessage("")
        setStep("keeping")
        const ending = await confirmWithFallback(applied.plan_id, left ?? 0, change.newOrigin ?? altOrigin)
        if (ending === "kept") return kept()
        if (!alive.current) return
        setStep(ending === "undone" ? "back" : "waiting")
        if (ending === "undone") refresh()
    }

    async function undo(): Promise<boolean> {
        if (!applied) return false
        try {
            const res = await rollbackNetworkApply(applied.plan_id)
            if (!res.success) throw new Error(res.error)
            settled.current = true
            refresh()
            return true
        } catch (error) {
            // another tab may have been faster
            const ending = await askEnding(applied.plan_id)
            if (ending === "undone") {
                settled.current = true
                refresh()
                return true
            }
            if (ending === "kept") {
                toast.info(t("armed.alreadyKept"))
                await kept()
            } else if (alive.current) setMessage(error instanceof Error && error.message ? panelSays(error.message) : t("change.noAnswer"))
            return false
        }
    }

    const verdicts = plan.verdicts
    return {
        step, left: left ?? 0, message, verdicts, said, ops: plan.ops ?? [],
        refused: verdicts.some((v) => v.level === "reject"),
        asksTyped: verdicts.some((v) => v.level === "confirm"),
        active: active || step === "keeping",
        start, keep, undo,
    }
}
