import { useEffect, useRef, useState } from "react"
import type { TFunction } from "i18next"
import { useDomainCheck, useServerAddress } from "@/lib/queries"
import type { DomainCheck, ServerSetupAddress } from "@/lib/types/setup"
import { cleanDomain, isIPv4, isPublicIPv4, looksLikeDomain } from "./address"
import type { Answers } from "./answers"

export type AddressDraft = Pick<Answers, "kind" | "ip" | "domain">

const PAUSE_MS = 600

export type DomainState = "empty" | "typing" | "checking" | "failed" | DomainCheck["state"]

/** Checks where a domain leads, once the typing pauses. */
export function useDomain(text: string, enabled: boolean) {
    const domain = cleanDomain(text)
    const { mutate, data, variables, isError } = useDomainCheck()
    // A domain that was there already needs no pause.
    const first = useRef(domain)
    const [settled, setSettled] = useState("")

    useEffect(() => {
        if (!enabled || !domain) return
        const id = setTimeout(() => {
            setSettled(domain)
            if (looksLikeDomain(domain)) mutate(domain)
        }, domain === first.current ? 0 : PAUSE_MS)
        return () => clearTimeout(id)
    }, [domain, enabled, mutate])

    const answered = variables === domain
    let state: DomainState = "checking"
    if (!domain) state = "empty"
    else if (settled !== domain) state = "typing"
    else if (!looksLikeDomain(domain)) state = "invalid"
    else if (answered && isError) state = "failed"
    else if (answered && data) state = data.state
    return { domain, state, result: answered ? data : undefined, again: () => mutate(domain) }
}

export type AddressError = "ipEmpty" | "ipWrong" | "domainEmpty" | "domainWrong"
type Outcome = { address: ServerSetupAddress } | { error: AddressError } | "wait" | "problem"

/** The address step's facts: what was found, what was typed, and whether it will do. */
export function useAddress(draft: AddressDraft) {
    const found = useServerAddress()
    const saved = found.data?.saved ?? ""
    const kind = draft.kind ?? (found.data?.saved_kind === "domain" ? "domain" : "ip")
    const text = draft.domain || (draft.kind === null && found.data?.saved_kind === "domain" ? saved : "")
    const domain = useDomain(text, kind === "domain")

    const known = found.data?.ip || (found.data?.saved_kind === "ip" ? saved : "")
    const typed = draft.ip.trim()
    const typing = !found.isPending && (!isPublicIPv4(known) || (!!typed && typed !== known))
    const ip = typing ? typed : known
    // Without knowing its own address the server can't tell where a domain should lead.
    const unsure = !isPublicIPv4(known) && (domain.state === "elsewhere" || domain.state === "proxied")
    const problem = !unsure && ["elsewhere", "not_found", "proxied"].includes(domain.state)

    const outcome = (): Outcome => {
        if (kind === "ip") {
            if (found.isPending) return "wait"
            if (!ip) return { error: "ipEmpty" }
            return isIPv4(ip) ? { address: { kind, value: ip } } : { error: "ipWrong" }
        }
        if (domain.state === "empty") return { error: "domainEmpty" }
        if (domain.state === "invalid") return { error: "domainWrong" }
        if (domain.state === "typing" || domain.state === "checking" || domain.state === "failed") return "wait"
        return problem ? "problem" : { address: { kind, value: domain.domain } }
    }

    return { found, kind, text, domain, known, ip, typing, unsure, problem, outcome }
}

export type Address = ReturnType<typeof useAddress>

/** Why a domain won't do. */
export function problemText({ domain }: Address, t: TFunction<"setupServer">): string {
    if (domain.state === "not_found") return t("address.notFound")
    if (domain.state === "proxied") return t("address.proxied")
    return t("address.elsewhere", { address: domain.result?.addresses.join(", ") })
}

/** What an accepted address changes in the answers. */
export function accepted({ kind, value }: ServerSetupAddress): Partial<Answers> {
    return { kind, addressDone: true, ...(kind === "ip" ? { ip: value } : { domain: value }) }
}
