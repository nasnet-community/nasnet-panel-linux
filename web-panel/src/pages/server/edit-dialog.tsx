import { useId, useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { CircleAlert } from "lucide-react"
import { Alert, Button } from "@nasnet-community/ui"
import { Reveal } from "@/components/motion"
import { Switch } from "@/components/ui/switch"
import type { Account } from "@/lib/api/accounts"
import type { Inbound } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import { cleanDomain, isIPv4, isPublicIPv4 } from "@/pages/setup/server/address"
import { DomainAnswer } from "@/pages/setup/server/address-fields"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { Choice, Choices, Mono, Small, TextButton, TextField } from "@/pages/setup/server/parts"
import { problemText, useAddress } from "@/pages/setup/server/use-address"
import { kindOf, nameOf, ownAddress, peopleOf, portOwner, protoNames, protosOf } from "./connections"
import type { KeepNote } from "./ports"
import { SWITCH } from "./touch"
import { portRefused, reason, useChangeConnection, useDeleteConnection } from "./use-server"

interface EditDialogProps {
    nodeId: number
    inbound: Inbound
    inbounds: Inbound[]
    tunnels: CoreInbound[]
    /** Missing while they can't be read. */
    accounts: Account[] | undefined
    /** How many are on it now. */
    online: number | null
    keep: KeepNote
    /** Leads to every setting there is. */
    onAll: () => void
    onDeleted: () => void
    onClose: () => void
}

/** What anybody can decide about one connection. */
export function EditDialog({ nodeId, inbound, inbounds, tunnels, accounts, online, keep, onAll, onDeleted, onClose }: EditDialogProps) {
    const { t } = useTranslation("server")
    const id = useId()
    const edit = useChangeConnection(nodeId, keep)
    const remove = useDeleteConnection(nodeId, keep)

    const kind = kindOf(inbound)
    const title = nameOf(inbound, t)
    const protos = protosOf(inbound)
    const wasOn = !inbound.is_disabled
    const others = inbounds.filter((i) => i.id !== inbound.id)
    const people = accounts && peopleOf(accounts, inbound.id, others)

    const [name, setName] = useState(inbound.remark)
    const address = useOwnAddress(ownAddress(inbound))
    const [port, setPort] = useState(String(inbound.port))
    const [portError, setPortError] = useState<string>()
    const [on, setOn] = useState(wasOn)
    const [asking, setAsking] = useState(false)
    const moved = port !== String(inbound.port)

    const portProblem = () => {
        if (!moved) return undefined
        const number = Number(port)
        if (!/^\d+$/.test(port) || number < 1 || number > 65535) return t("edit.portWrong")
        const owner = portOwner(number, protos, others, tunnels, t)
        return owner && t("edit.portUsed", { port, name: owner })
    }

    const save = () => {
        if (edit.isPending || remove.isPending) return
        const wrong = portProblem()
        setPortError(wrong)
        const value = address.accept()
        if (wrong || value === undefined) return
        const change: Partial<Inbound> = {}
        if (name.trim() !== inbound.remark) change.remark = name.trim()
        if (address.changed) change.address = value
        if (moved) change.port = Number(port)
        if (on !== wasOn) change.is_disabled = !on
        if (!Object.keys(change).length) return onClose()
        edit.mutate({ inbound, change }, {
            onSuccess: onClose,
            onError: (error) => { if (portRefused(error)) setPortError(reason(error, t, Number(port))) },
        })
    }

    const effects: string[] = []
    if (people?.all !== 0 && (moved || address.changed)) {
        if (wasOn && on) effects.push(moved ? people ? t("edit.moved", { count: people.all }) : t("edit.movedAll") : t("edit.readdressed"))
        effects.push(t("edit.newLinks"))
    }
    if (wasOn && !on && online) effects.push(t("connections.offDesc", { count: online }))

    // Asked in here: a second dialog on top would fight this one for the focus.
    if (asking) return (
        <ChangeDialog
            title={t("delete.title", { name: title })}
            save={t("delete.button")}
            danger
            busy={remove.isPending}
            onSave={() => { if (!remove.isPending) remove.mutate({ inbound, name: title }, { onSuccess: onDeleted }) }}
            onClose={() => setAsking(false)}
        >
            <Loss people={people} last={wasOn && others.every((i) => i.is_disabled)} />
        </ChangeDialog>
    )

    return (
        <ChangeDialog
            title={t("changeWhat", { what: title })}
            desc={t("edit.desc", { type: kind === "other" ? inbound.protocol.toUpperCase() : t(`kind.${kind}`) })}
            save={t("edit.save")}
            onSave={save}
            onClose={onClose}
            busy={edit.isPending || address.busy}
            disabled={address.blocked}
            extra={<Button type="button" variant="ghost" className="text-destructive-text hover:text-destructive-text sm:-ms-3" disabled={edit.isPending} onClick={() => setAsking(true)}>{t("delete.button")}</Button>}
        >
            <TextField
                id={`${id}-name`}
                label={t("edit.name")}
                help={t("edit.nameHelp")}
                value={name}
                placeholder={nameOf({ ...inbound, remark: "" }, t)}
                maxLength={100}
                autoComplete="off"
                onChange={(e) => setName(e.target.value)}
            />
            <AddressChoice id={id} address={address} />
            {accounts?.some((a) => a.inbound_id === inbound.id && a.inbound?.hosts?.some((host) => !host.is_disabled && (host.address || host.port))) ? <Small>{t("edit.hosts")}</Small> : null}
            {inbound.port_range ? (
                <p className="text-sm text-text-secondary"><Trans t={t} i18nKey="edit.range" values={{ ports: inbound.port_range }} components={{ ports: <Mono /> }} /></p>
            ) : (
                <TextField
                    id={`${id}-port`}
                    label={t("fact.port")}
                    help={t("edit.portHelp", { protos: protoNames(protos, t) })}
                    error={portError}
                    value={port}
                    mono
                    className="max-w-32 rtl:text-end"
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => { setPortError(undefined); setPort(latin(e.target.value.trim())) }}
                />
            )}
            <div className="flex items-center justify-between gap-4">
                <div>
                    <p id={`${id}-on`} className="text-base leading-5 font-medium">{t("edit.on")}</p>
                    <p id={`${id}-on-sub`} className="text-sm text-text-secondary">{t(on ? "edit.onSub" : "edit.offSub")}</p>
                </div>
                <Switch className={SWITCH} checked={on} onCheckedChange={setOn} aria-labelledby={`${id}-on`} aria-describedby={`${id}-on-sub`} />
            </div>
            <Reveal open={effects.length > 0}>
                <Alert variant="warning" role="status">
                    <CircleAlert />
                    <span>{effects.map((line) => <span key={line} className="block">{line}</span>)}</span>
                </Alert>
            </Reveal>
            <TextButton className="self-start" disabled={edit.isPending} onClick={onAll}>{t("edit.all")}</TextButton>
        </ChangeDialog>
    )
}

/** A Persian keyboard types other digits. */
const latin = (text: string) => text.replace(/[۰-۹٠-٩]/g, (digit) => String(digit.charCodeAt(0) & 15))

/** The server's address, or one that only this connection has. */
function useOwnAddress(own: string) {
    const { t } = useTranslation("server")
    const { t: ts } = useTranslation("setupServer")
    const [apart, setApart] = useState(!!own)
    const [text, setText] = useState(own)
    const [error, setError] = useState<string>()
    const typed = cleanDomain(text)
    // What it has already isn't questioned.
    const fresh = apart && text.trim() !== own
    const domain = fresh && !isIPv4(typed) ? typed : ""
    const check = useAddress({ kind: domain ? "domain" : "ip", ip: "", domain })
    const outcome = domain ? check.outcome() : null
    const failed = !!domain && check.domain.state === "failed"

    let problem = error
    if (domain && !problem && check.problem) problem = problemText(check, ts)
    if (failed) problem = ts("address.checkFailed")

    return {
        apart, text, check,
        domain: !!domain,
        changed: apart ? fresh : !!own,
        /** An address that only works at home. */
        closed: isIPv4(typed) && !isPublicIPv4(typed),
        error: problem,
        busy: outcome === "wait" && !failed,
        blocked: outcome === "problem",
        pick: (apart: boolean) => { setError(undefined); setApart(apart) },
        type: (text: string) => { setError(undefined); setApart(true); setText(text) },
        /** What to save, or undefined while it can't be. */
        accept: (): string | undefined => {
            if (!apart) return ""
            if (!text.trim()) setError(ts("address.ipEmpty"))
            else if (!fresh) return own
            else if (!outcome) return typed
            else if (failed) check.domain.again()
            else if (typeof outcome === "object" && "address" in outcome) return outcome.address.value
            else if (typeof outcome === "object") setError(t("edit.addressWrong"))
            return undefined
        },
    }
}

function AddressChoice({ id, address }: { id: string; address: ReturnType<typeof useOwnAddress> }) {
    const { t } = useTranslation("server")
    const { t: ts } = useTranslation("setupServer")
    const { data: found } = address.check.found
    const server = found?.saved || found?.ip
    return (
        <div>
            <p className="mb-1.5 text-sm font-medium">{t("fact.address")}</p>
            <Choices label={t("fact.address")}>
                <Choice
                    name={`${id}-address`}
                    title={t("edit.same")}
                    sub={server ? <Trans t={t} i18nKey="edit.sameSub" values={{ address: server }} components={{ address: <Mono /> }} /> : t("edit.samePlain")}
                    checked={!address.apart}
                    onPick={() => address.pick(false)}
                />
                <Choice name={`${id}-address`} title={t("edit.apart")} sub={t("edit.apartSub")} checked={address.apart} onPick={() => address.pick(true)}>
                    <TextField
                        id={`${id}-own`}
                        label={t("edit.apartLabel")}
                        help={address.closed ? <span className="text-warning-text">{ts("address.ipLocal")}</span> : undefined}
                        error={address.error}
                        value={address.text}
                        onChange={(e) => address.type(e.target.value)}
                        mono
                        inputMode="url"
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                    />
                    {address.domain ? <DomainAnswer address={address.check} certificate={false} /> : null}
                </Choice>
            </Choices>
        </div>
    )
}

/** What goes with a deleted connection. */
function Loss({ people, last }: { people: ReturnType<typeof peopleOf> | undefined; last: boolean }) {
    const { t } = useTranslation("server")
    return (
        <div className="flex flex-col gap-2 text-base text-pretty">
            <p>{people ? people.all ? t("delete.people", { count: people.all }) : t("delete.nobody") : t("delete.unknown")}</p>
            {last ? <p className="font-medium text-destructive-text">{t("delete.last")}</p> : people?.only ? <p>{t(people.only === people.all ? "delete.onlyAll" : "delete.only", { count: people.only })}</p> : null}
        </div>
    )
}
