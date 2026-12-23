import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import type { ServerDrawingProps } from "@/components/machine"
import { Reveal } from "@/components/motion"
import { panelSays } from "@/lib/panel-says"
import type { ServerRunError, ServerStep, ServerStepId } from "@/lib/types/setup"
import type { Answers } from "./answers"
import { Grow, Screen } from "./frame"
import { CodeGone } from "./code-gone"
import { CheckList, CheckRow, Small, TextButton, type CheckRowProps, type CheckState } from "./parts"
import type { StepProps } from "./step-props"

const SLOW_MS = 90_000

export function ApplyStep(props: StepProps) {
    const { run } = props
    // The run lives in the panel's memory, so a restart forgets it.
    if (run?.phase === "idle" && !props.apply.busy) {
        return props.view?.wizard === "done" ? <CodeGone leave={props.leave} /> : <Stopped {...props} />
    }
    return <Run {...props} />
}

const personName = (answers: Answers, fallback: string) => answers.name.trim() || fallback

function useRowText({ answers }: Pick<StepProps, "answers">) {
    const { t } = useTranslation("setupServer")
    const port = answers.runPort
    return (id: ServerStepId, done: boolean): { title: string; sub?: string } => {
        const ok = done ? "Ok" as const : "" as const
        switch (id) {
            case "keys":
                return { title: t(`apply.keys${ok}`) }
            case "person":
                return { title: t(`apply.person${ok}`, { name: personName(answers, t("myPhone")) }) }
            case "certificate":
                return { title: t(`apply.certificate${ok}`), sub: t("apply.certificateSub", { domain: answers.domain }) }
            case "port":
                if (!port) return { title: t(`apply.portAny${ok}`), sub: t("apply.portSub") }
                return answers.runOpens
                    ? { title: t(`apply.port${ok}`, { port }), sub: t("apply.portSub") }
                    : { title: t(`apply.portFree${ok}`, { port }) }
            case "start":
                return { title: t(`apply.start${ok}`), sub: port ? t("apply.startSub", { type: t(`type.${answers.type}`), port }) : undefined }
            default:
                return { title: t(`apply.answer${ok}`) }
        }
    }
}

/** The same rows while it works and after it failed, so what happened stays in its place. */
function Run(props: StepProps) {
    const { answers, run, lost, apply } = props
    const { t } = useTranslation("setupServer")
    const rowText = useRowText({ answers })
    const failedDrawing = useFailedDrawing(answers)
    const change = useBackToAnswers(props)
    const failed = run?.phase === "failed"
    const [slow, setSlow] = useState(false)
    useEffect(() => {
        if (failed) return
        const id = setTimeout(() => setSlow(true), SLOW_MS)
        return () => clearTimeout(id)
    }, [failed])

    const own = !answers.name.trim()
    const name = personName(answers, t("myPhone"))
    const steps = run?.steps ?? []
    const working = steps.find((s) => s.state === "working")
    let lead = t(own ? "apply.leadOwn" : "apply.lead", { name })
    if (steps.some((s) => s.id === "certificate")) lead = t("apply.leadCertificate")

    const error = run?.error
    const port = answers.runPort
    const holder = error?.holder ?? ""
    // Only a port of the connection itself can be swapped for another one.
    const free = error?.free_port ?? 0
    const again = (withPort: number) => apply.start({ port: withPort, runPort: withPort, runOpens: answers.runOpens })

    const rowOf = (step: ServerStep): CheckRowProps => {
        if (failed) {
            const row = failedRow(step)
            let sub: string | undefined
            if (row.state === "bad" && error) sub = holder && port && free ? t("failed.portTaken", { port, holder }) : error.key ? t(`failed.${error.key}`, { ...error.params, defaultValue: panelSays(error.message) }) : panelSays(error.message)
            return { state: row.state, title: rowText(step.id, row.state === "undone").title, sub: sub && <span dir="auto">{sub}</span>, end: t(`failed.${row.word}`) }
        }
        const ok = step.state === "ok"
        const state: CheckState = ok ? "ok" : step.state === "working" ? "busy" : "todo"
        const { title, sub } = rowText(step.id, ok)
        return { state, title, sub: state === "todo" ? undefined : sub, say: ok ? t("apply.ok") : t(state === "busy" ? "apply.working" : "apply.waiting") }
    }

    return (
        <Screen
            title={t(failed ? "failed.title" : "apply.title")}
            lead={failed ? t("failed.lead") : lead}
            onSubmit={failed ? () => again(free || port) : undefined}
            foot={failed ? (
                <>
                    <Button variant="outline" onClick={change} disabled={apply.busy}>{t("failed.answers")}</Button>
                    <Grow />
                    <Button type="submit" loading={apply.busy}>{free ? t("failed.usePort", { port: free }) : t("failed.tryAgain")}</Button>
                </>
            ) : (
                <><Grow /><Button loading className="disabled:opacity-100">{t("apply.button")}</Button></>
            )}
            drawing={failed ? failedDrawing(error) : {
                busy: true,
                address: answers.kind === "domain" ? answers.domain : answers.ip,
                internet: { state: "live" },
                connections: [{ id: "new", name: t(`type.${answers.type}`) }],
                people: [{ id: "first", name, detail: t("person.notYet"), state: "checking" }],
                title: t("apply.drawing", { name }),
            }}
        >
            <div>
                <CheckList on={steps.map((s) => s.id).join()}>{steps.map((step) => <CheckRow key={step.id} {...rowOf(step)} />)}</CheckList>
                <p role="status" className="sr-only">{working && !failed ? rowText(working.id, false).title : ""}</p>
                <div role="status">
                    <Reveal open={!failed && (lost || slow)}><Small>{t(lost ? "lost" : "apply.slow")}</Small></Reveal>
                </div>
            </div>
            <Reveal open={failed && free > 0} className="flex flex-col gap-2">
                <Small>{holder ? t("failed.free", { free, holder }) : t("failed.freeOnly", { free })}</Small>
                {holder ? (
                    <Small>
                        {t("failed.stopped", { holder })}{" "}
                        <TextButton onClick={() => again(port)} disabled={apply.busy}>{t("failed.tryAgain")}</TextButton>
                    </Small>
                ) : null}
            </Reveal>
        </Screen>
    )
}

function useBackToAnswers({ update, go }: Pick<StepProps, "update" | "go">) {
    return () => {
        // Port 0, so the next check picks one that is free.
        update({ run: "", port: 0 })
        go("review")
    }
}

function failedRow({ state }: ServerStep): { state: CheckState; word: "undone" | "failed" | "notReached" } {
    if (state === "failed") return { state: "bad", word: "failed" }
    if (state === "next") return { state: "todo", word: "notReached" }
    return { state: "undone", word: "undone" }
}

function useFailedDrawing(answers: Answers) {
    const { t } = useTranslation("setupServer")
    const name = personName(answers, t("myPhone"))
    const port = answers.runPort
    return (error: ServerRunError | null | undefined): ServerDrawingProps => {
        const holder = error?.holder ?? ""
        const taken = !!holder && !!port && (error?.free_port ?? 0) > 0
        return {
            address: answers.kind === "domain" ? answers.domain : answers.ip,
            internet: { state: "live" },
            connections: [{ id: "new", name: t(`type.${answers.type}`) }],
            block: taken ? { kind: "taken", label: t("failed.portLabel", { port }), detail: t("failed.usedBy", { holder }) } : undefined,
            people: [{ id: "first", name, detail: t("person.notYet"), state: "idle" }],
            title: taken ? t("failed.drawingPort", { port, holder, name }) : t("failed.drawing", { name }),
        }
    }
}

function Stopped(props: StepProps) {
    const { answers, apply } = props
    const { t } = useTranslation("setupServer")
    const change = useBackToAnswers(props)
    const drawing = useFailedDrawing(answers)
    return (
        <Screen
            title={t("failed.stoppedTitle")}
            lead={t("failed.stoppedLead")}
            onSubmit={() => apply.start({ port: answers.port, runPort: answers.runPort, runOpens: answers.runOpens })}
            foot={
                <>
                    <Button variant="outline" onClick={change} disabled={apply.busy}>{t("failed.answers")}</Button>
                    <Grow />
                    <Button type="submit" loading={apply.busy}>{t("review.apply")}</Button>
                </>
            }
            drawing={drawing(null)}
        />
    )
}
