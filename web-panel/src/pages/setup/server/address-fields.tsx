import { Trans, useTranslation } from "react-i18next"
import { Reveal, Swap } from "@/components/motion"
import { isPublicIPv4 } from "./address"
import { CheckList, CheckRow, Choice, Choices, Mono, TextButton, TextField } from "./parts"
import { problemText, type Address, type AddressDraft, type AddressError } from "./use-address"

interface AddressFieldsProps {
    /** Keeps ids apart when the dialog lies over the page. */
    id: string
    address: Address
    error: AddressError | null
    onChange: (change: Partial<AddressDraft>) => void
    /** Leads to what has to change at the domain. */
    onFix?: () => void
    /** A certificate is made with it. */
    certificate?: boolean
}

export function AddressFields({ id, address, error, onChange, onFix, certificate = true }: AddressFieldsProps) {
    const { t } = useTranslation("setupServer")
    const { found, kind, text, known, typing } = address
    const saved = found.data?.source === "setting" || (!found.data?.ip && !!known)

    let sub = <Trans t={t} i18nKey={saved ? "address.ipSaved" : "address.ipFound"} values={{ ip: known }} components={{ ip: <Mono /> }} />
    if (found.isPending) sub = <>{t("address.ipLooking")}</>
    else if (!known) sub = <>{t(found.isError ? "address.ipFailed" : "address.ipMissing")}</>
    else if (!isPublicIPv4(known)) sub = <Trans t={t} i18nKey="address.ipPrivate" values={{ ip: known }} components={{ ip: <Mono /> }} />

    const typed = address.ip
    const ipProblem = error === "ipEmpty" || error === "ipWrong" ? t(`address.${error}`) : undefined
    const closed = typing && typed !== "" && !ipProblem && isClosed(typed)

    return (
        <Choices label={t("address.group")}>
            <Choice name={`${id}-kind`} title={t("address.ip")} sub={<Swap fit on={`${found.isPending} ${!known}`}>{sub}</Swap>} checked={kind === "ip"} onPick={() => onChange({ kind: "ip" })}>
                {typing ? (
                    <>
                        <TextField
                            id={`${id}-ip`}
                            label={t("address.ipLabel")}
                            help={closed ? <span className="text-warning-text">{t("address.ipLocal")}</span> : t("address.ipHelp")}
                            error={ipProblem}
                            value={typed}
                            onChange={(e) => onChange({ kind: "ip", ip: e.target.value })}
                            mono
                            inputMode="decimal"
                            autoComplete="off"
                            spellCheck={false}
                        />
                        <Reveal open={found.isError} className="pt-2 max-md:pt-0">
                            <TextButton onClick={() => void found.refetch()} disabled={found.isFetching}>{t("tryAgain")}</TextButton>
                        </Reveal>
                    </>
                ) : null}
            </Choice>
            <Choice name={`${id}-kind`} title={t("address.domain")} sub={t("address.domainSub")} checked={kind === "domain"} onPick={() => onChange({ kind: "domain", domain: text })}>
                <DomainField id={`${id}-domain`} address={address} missing={error === "domainEmpty"} onChange={(domain) => onChange({ kind: "domain", domain })} />
                <DomainAnswer address={address} onFix={onFix} certificate={certificate} />
            </Choice>
        </Choices>
    )
}

const isClosed = (ip: string) => /^\d+(\.\d+){3}$/.test(ip) && !isPublicIPv4(ip)

interface DomainFieldProps {
    id: string
    address: Address
    missing?: boolean
    onChange: (domain: string) => void
}

export function DomainField({ id, address, missing, onChange }: DomainFieldProps) {
    const { t } = useTranslation("setupServer")
    const { state } = address.domain
    let error: string | undefined
    if (missing && state === "empty") error = t("address.domainEmpty")
    else if (state === "invalid") error = t("address.domainWrong")
    else if (state === "failed") error = t("address.checkFailed")
    else if (address.problem) error = problemText(address, t)
    return (
        <TextField
            id={id}
            label={t("address.domainLabel")}
            value={address.text}
            error={error}
            onChange={(e) => onChange(e.target.value)}
            mono
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
        />
    )
}

/** What the check said, under the field. */
export function DomainAnswer({ address, onFix, certificate }: Pick<AddressFieldsProps, "address" | "onFix" | "certificate">) {
    const { t } = useTranslation("setupServer")
    const { domain, unsure, problem } = address
    const busy = domain.state === "typing" || domain.state === "checking"
    const again = <TextButton onClick={domain.again}>{t("address.again")}</TextButton>
    const next = certificate ? <CheckRow key="certificate" state="todo" title={t("address.certificate")} sub={t("address.certificateSub")} /> : null
    return (
        <div aria-live="polite">
            <Reveal open={busy || unsure || domain.state === "here"} className="pt-2">
                <CheckList on={String(busy)}>
                    {busy ? <CheckRow state="busy" title={t("address.checking")} /> : unsure ? (
                        <CheckRow state="warn" title={t("address.unsure", { address: domain.result?.addresses.join(", ") })} sub={t("address.unsureSub")} end={again} />
                    ) : (
                        <CheckRow state="ok" title={t("address.here")} sub={t("address.hereSub")} end={again} />
                    )}
                    {busy ? null : next}
                </CheckList>
            </Reveal>
            <Reveal open={!!problem || domain.state === "failed"} className="flex flex-wrap gap-x-5 pt-2 max-md:gap-y-2 max-md:pt-0">
                {problem && onFix ? <TextButton onClick={onFix}>{t("address.fix")}</TextButton> : null}
                {again}
            </Reveal>
        </div>
    )
}
