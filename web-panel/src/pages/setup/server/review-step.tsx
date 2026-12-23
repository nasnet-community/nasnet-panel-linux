import { useEffect, useMemo, useState } from "react"
import { useLocation } from "react-router"
import { useTranslation } from "react-i18next"
import { Alert, Button, Skeleton } from "@nasnet-community/ui"
import { CircleAlert } from "lucide-react"
import { Late, Reveal, Swap } from "@/components/motion"
import { intlLocale, isFarsi } from "@/i18n/format"
import { verdictsFromError } from "@/lib/api/network"
import { rtl } from "@/lib/net-format"
import { commandIn, panelSays } from "@/lib/panel-says"
import { useServerPlan } from "@/lib/queries"
import type { Verdict } from "@/lib/types/network"
import type { ServerPlan } from "@/lib/types/setup"
import { AddressDialog } from "./address-dialog"
import { toRequest } from "./answers"
import { ConnectionDialog } from "./connection-dialog"
import { Grow, Screen } from "./frame"
import { PersonDialog } from "./limits"
import { useLimitsText } from "./limits-text"
import { Command, Fact, Facts, Mono, TextButton, type FactProps } from "./parts"
import type { ChangeWhat, StepProps } from "./step-props"
import { accepted } from "./use-address"

const PARTS: ChangeWhat[] = ["address", "person", "connection"]

/** The server writes in English, so Persian says the same by the rule's name. */
function useVerdictText() {
    const { t } = useTranslation("setupServer")
    return (v: Verdict) => (isFarsi() || byHand(v) ? rtl(t(`verdict.${v.rule}`, { defaultValue: "" })) || panelSays(v.message) : v.message)
}

/** The command stands on its own below the text, so it can be copied. */
const byHand = (v: Verdict) => (v.rule === "firewall_unreadable" ? commandIn(v.message) : undefined)

export function ReviewStep({ view, answers, update, go, apply }: StepProps) {
    const { t } = useTranslation("setupServer")
    const limitsText = useLimitsText()
    const verdictText = useVerdictText()
    const asked = (useLocation().state as { change?: ChangeWhat } | null)?.change
    const [change, setChange] = useState<ChangeWhat | null>(asked ?? null)
    const { mutate: check, data: plan, isError, isPending, error, submittedAt: checkedAt } = useServerPlan()
    const request = useMemo(() => toRequest(answers), [answers])
    useEffect(() => check(request), [check, request])

    // Whichever came last: something may have changed between the check and the apply.
    const refused = apply.refusedAt > checkedAt ? verdictsFromError(apply.refused) : []
    const verdicts = refused.length ? refused : plan?.verdicts ?? verdictsFromError(error)
    const rejected = verdicts.some((v) => v.level === "reject" && v.rule !== "port_taken")
    const problemOf = (part: ChangeWhat): FactProps["problem"] => {
        const own = verdicts.filter((v) => v.field?.startsWith(`${part}.`))
        const worst = own.find((v) => v.level === "reject") ?? own[0]
        return worst && { text: verdictText(worst), level: worst.level === "reject" ? "reject" : "warn" }
    }
    const others = verdicts.filter((v) => !PARTS.some((part) => v.field?.startsWith(`${part}.`)))

    const again = view?.wizard === "done"
    const name = answers.name.trim() || t("myPhone")
    const address = answers.kind === "domain" ? answers.domain : answers.ip
    const type = t(`type.${answers.type}`)
    const port = plan?.connection.port || answers.port
    const start = () => apply.start({ port, runPort: port, runOpens: plan?.firewall.tool !== "none" && !plan?.verdicts.some(byHand) })
    const close = () => setChange(null)

    let portText = t("review.portLater")
    if (port) portText = t(answers.port ? "review.port" : "review.portChosen", { port })
    else if (isPending) portText = t("review.portLooking")

    return (
        <Screen
            title={t("review.title")}
            lead={t(again ? "review.leadAgain" : "review.lead")}
            onSubmit={() => { if (!isPending && !rejected) start() }}
            foot={
                <>
                    <Button variant="outline" onClick={() => go("person")} disabled={apply.busy}>{t("back")}</Button>
                    <Grow />
                    <Button type="submit" loading={apply.busy || isPending} disabled={rejected}>{t("review.apply")}</Button>
                </>
            }
            drawing={{
                address: address,
                internet: { state: "live" },
                connections: [{ id: "new", name: type }],
                people: [{ id: "first", name, detail: t("person.notYet"), state: "idle" }],
                title: t("review.drawing", { name, type }),
            }}
        >
            <Reveal open={isError && !verdicts.length}>
                <Alert variant="warning" role="alert">
                    <CircleAlert />
                    <span>
                        <strong className="block">{t("review.failed")}</strong>
                        {t("review.failedSub")}{" "}
                        <TextButton onClick={() => check(request)}>{t("review.recheck")}</TextButton>
                    </span>
                </Alert>
            </Reveal>
            <Reveal open={others.length > 0} className="flex flex-col gap-5 md:gap-6">
                {others.map((v) => {
                    const command = byHand(v)
                    return (
                        <Alert key={v.rule} variant={v.level === "reject" ? "destructive" : "warning"} role="alert">
                            <CircleAlert />
                            <div className="min-w-0">
                                <span dir="auto">{verdictText(v)}</span>
                                {command ? <Command className="mt-2.5">{command}</Command> : null}
                            </div>
                        </Alert>
                    )
                })}
            </Reveal>
            <div aria-live="polite">
                <Facts className="-my-2">
                    <Fact
                        label={t("review.address")}
                        value={<Mono>{address}</Mono>}
                        detail={t(answers.kind === "domain" ? "review.ownDomain" : "review.ownAddress")}
                        problem={problemOf("address")}
                        onChange={() => setChange("address")}
                        disabled={apply.busy}
                    />
                    <Fact
                        label={t(again ? "review.personAgain" : "review.person")}
                        value={<bdi>{name}</bdi>}
                        detail={limitsText(answers.limitGb, answers.days)}
                        problem={problemOf("person")}
                        onChange={() => setChange("person")}
                        disabled={apply.busy}
                    />
                    <Fact
                        label={t("review.connection")}
                        value={type}
                        detail={portText}
                        problem={problemOf("connection")}
                        onChange={() => setChange("connection")}
                        disabled={apply.busy}
                    />
                    <DoneForYou plan={plan} waiting={isPending} />
                </Facts>
            </div>
            <Reveal open={rejected}><Button variant="outline" size="sm" className="max-md:h-11" onClick={() => check(request)}>{t("review.recheck")}</Button></Reveal>
            {change === "address" ? (
                <AddressDialog address={answers} onClose={close} onSave={(next) => { update(accepted(next)); close() }} />
            ) : null}
            {change === "person" ? (
                <PersonDialog
                    title={t(again ? "review.personAgain" : "review.person")}
                    person={answers}
                    onClose={close}
                    onSave={(next) => { update(next); close() }}
                />
            ) : null}
            {change === "connection" ? (
                <ConnectionDialog
                    current={answers.type}
                    port={port}
                    hasDomain={answers.kind === "domain"}
                    onClose={close}
                    onSave={(next) => {
                        if (next !== answers.type) update({ type: next, port: 0 })
                        close()
                    }}
                />
            ) : null}
        </Screen>
    )
}

function DoneForYou({ plan, waiting }: { plan: ServerPlan | undefined; waiting: boolean }) {
    const { t } = useTranslation("setupServer")
    if (!plan) {
        return waiting ? (
            <Fact label={t("review.done")} value={<Swap as="div" on=""><Late><Skeleton className="h-5 w-32" /></Late></Swap>} detail={t("review.looking")} />
        ) : (
            <Fact label={t("review.done")} value={<Swap as="div" on="keysFirewall">{t("review.keysFirewall")}</Swap>} />
        )
    }
    const ports = [...new Set(plan.firewall.opens.map((open) => open.split("/")[0]))]
    const firewall = ports.length > 0
    let what: "keys" | "keysFirewall" | "keysCertificate" | "keysBoth" = firewall ? "keysFirewall" : "keys"
    if (plan.certificate) what = firewall ? "keysBoth" : "keysCertificate"
    let detail: string | undefined
    if (ports.length > 1) detail = t("review.opensMany", { ports: new Intl.ListFormat(intlLocale()).format(ports) })
    else if (firewall) detail = t("review.opens", { port: ports[0] })
    else if (plan.firewall.tool === "none") detail = t("review.noFirewall")
    return <Fact label={t("review.done")} value={<Swap as="div" on={what}>{t(`review.${what}`)}</Swap>} detail={detail} />
}
