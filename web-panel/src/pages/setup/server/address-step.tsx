import { useEffect, useEffectEvent, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button, useIsMobile } from "@nasnet-community/ui"
import type { ServerDrawingProps } from "@/components/machine"
import { Reveal } from "@/components/motion"
import type { DomainCheck } from "@/lib/types/setup"
import { isPublicIPv4 } from "./address"
import { AddressFields, DomainField } from "./address-fields"
import { DomainRecord } from "./domain-record"
import { Grow, Screen } from "./frame"
import type { StepProps } from "./step-props"
import { accepted, useAddress, type Address, type AddressDraft, type AddressError } from "./use-address"

const FIELD_OF: Record<AddressError, string> = {
    ipEmpty: "step-ip", ipWrong: "step-ip", domainEmpty: "step-domain", domainWrong: "step-domain",
}

export function AddressStep({ step, answers, update, go }: StepProps) {
    const { t } = useTranslation("setupServer")
    const address = useAddress(answers)
    const [error, setError] = useState<AddressError | null>(null)
    const [waiting, setWaiting] = useState(false)
    const drawing = useAddressDrawing()

    const change = (draft: Partial<AddressDraft>) => {
        setError(null)
        setWaiting(false)
        update({ ...draft, addressDone: false })
    }

    const next = () => {
        const outcome = address.outcome()
        if (outcome === "wait") {
            if (address.domain.state === "failed") address.domain.again()
            else setWaiting(true)
        } else if (outcome === "problem") {
            go("domain")
        } else if ("error" in outcome) {
            setError(outcome.error)
            document.getElementById(FIELD_OF[outcome.error])?.focus()
        } else {
            update(accepted(outcome.address))
            go("person")
        }
    }

    // Next was pressed before the check was through.
    const settled = address.outcome() !== "wait" || address.domain.state === "failed"
    const goOn = useEffectEvent(() => {
        setWaiting(false)
        if (address.domain.state !== "failed") next()
    })
    useEffect(() => {
        if (waiting && settled) goOn()
    }, [waiting, settled])

    if (step === "domain") return <DomainProblem address={address} change={change} go={go} />

    const domainHere = address.kind === "domain" && address.domain.state === "here"
    return (
        <Screen
            title={t("address.title")}
            lead={t("address.lead")}
            onSubmit={next}
            foot={<><Grow /><Button type="submit" loading={waiting}>{t("next")}</Button></>}
            drawing={drawing(domainHere ? address.domain.domain : "", address.known)}
        >
            <AddressFields id="step" address={address} error={error} onChange={change} onFix={() => go("domain")} />
        </Screen>
    )
}

function useAddressDrawing() {
    const { t } = useTranslation("setupServer")
    const phone = useIsMobile()
    return (domain: string, ip: string): ServerDrawingProps => {
        const online = isPublicIPv4(ip)
        return {
            name: domain || undefined,
            address: ip || undefined,
            internet: { state: online ? "live" : "plain" },
            people: phone ? undefined : [{ id: "first", name: t("address.nobody"), detail: t("address.nobodySub"), state: "idle" }],
            title: domain ? t("address.drawingDomain", { domain }) : t(online ? "address.drawing" : "address.drawingPlain"),
        }
    }
}

interface DomainProblemProps {
    address: Address
    change: (draft: Partial<AddressDraft>) => void
    go: StepProps["go"]
}

/** The domain leads elsewhere: the record to change, and a new check. */
function DomainProblem({ address, change, go }: DomainProblemProps) {
    const { t } = useTranslation("setupServer")
    const { domain, problem, known } = address
    const drawing = useProblemDrawing()
    // The last answer stays up while the next one is on its way.
    const [shown, setShown] = useState<DomainCheck | undefined>(problem ? domain.result : undefined)
    if (problem && domain.result && domain.result !== shown) setShown(domain.result)

    const fine = domain.state === "here" || address.unsure
    const leave = useEffectEvent(() => go("address", { replace: true }))
    useEffect(() => {
        if (fine) leave()
    }, [fine])

    const checking = domain.state === "typing" || domain.state === "checking"
    const kind = shown?.state === "not_found" ? "notFound" : shown?.state === "proxied" ? "proxied" : "elsewhere"
    const usable = isPublicIPv4(known)
    const back = () => {
        if (usable) change({ kind: "ip", ip: known })
        go("address", { replace: true })
    }

    return (
        <Screen
            title={shown ? t(`problem.${kind}`) : t("problem.checking")}
            lead={shown ? t(`problem.${kind}Lead`) : t("problem.checkingLead")}
            onSubmit={domain.again}
            foot={
                <>
                    <Button variant="outline" onClick={back}>{usable ? t("problem.useIp", { ip: known }) : t("problem.back")}</Button>
                    <Grow />
                    <Button type="submit" loading={checking} disabled={domain.state === "empty" || domain.state === "invalid"}>{t("problem.again")}</Button>
                </>
            }
            drawing={shown ? drawing(shown, known) : { address: known || undefined }}
        >
            <DomainField id="step-domain" address={address} missing onChange={(text) => change({ kind: "domain", domain: text })} />
            <p role="status" className="sr-only">{checking ? t("address.checking") : ""}</p>
            <Reveal open={!!shown}>{shown ? <DomainRecord check={shown} ip={known} /> : null}</Reveal>
        </Screen>
    )
}

function useProblemDrawing() {
    const { t } = useTranslation("setupServer")
    return (check: DomainCheck, ip: string): ServerDrawingProps => {
        const server: ServerDrawingProps = { address: ip || undefined, internet: { state: isPublicIPv4(ip) ? "live" : "plain" } }
        if (check.state === "not_found") return { ...server, title: t("problem.drawingNowhere", { domain: check.domain }) }
        return {
            ...server,
            domain: {
                name: check.domain,
                should: t("problem.should"),
                now: t("problem.leads"),
                other: { name: t(check.state === "proxied" ? "problem.proxy" : "problem.other"), address: check.addresses[0] ?? "" },
                people: { label: t("problem.people"), detail: t("problem.peopleSub") },
            },
            title: t("problem.drawing", { domain: check.domain }),
        }
    }
}
