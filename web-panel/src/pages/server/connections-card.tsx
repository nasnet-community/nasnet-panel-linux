import { useRef, useState } from "react"
import { Link } from "react-router"
import { useMutationState } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Button, Skeleton } from "@nasnet-community/ui"
import { Late, Reveal, Rows, Swap } from "@/components/motion"
import { InboundSettingsDialog } from "@/components/inbound/inbound-settings-dialog"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Switch } from "@/components/ui/switch"
import type { Account } from "@/lib/api/accounts"
import { useServerAddress } from "@/lib/queries"
import type { Inbound } from "@/lib/types"
import type { CoreInbound } from "@/lib/types/cores"
import { TextButton } from "@/pages/setup/server/parts"
import { freePort, kindOf, nameOf, TEMPLATES, type Template } from "./connections"
import { EditDialog } from "./edit-dialog"
import { PortProblem } from "./port-problem"
import type { KeepNote, PortNote, usePortNotes } from "./ports"
import { Section } from "./section"
import { TemplateDialog } from "./template-dialog"
import { SWITCH } from "./touch"
import { ADDING, useSaveConnection, useSwitchConnection, type AddRequest } from "./use-server"

interface ConnectionsCardProps {
    nodeId: number
    inbounds: Inbound[] | undefined
    failed: boolean
    retry: () => void
    tunnels: CoreInbound[]
    accounts: Account[] | undefined
    /** null while the people can't be counted. */
    online: Map<number, number> | null
    ports: ReturnType<typeof usePortNotes>
}

export function ConnectionsCard({ nodeId, inbounds, failed, retry, tunnels, accounts, online, ports }: ConnectionsCardProps) {
    const { t } = useTranslation("server")
    const title = useRef<HTMLHeadingElement>(null)
    const [editing, setEditing] = useState<Inbound | null>(null)
    const [expert, setExpert] = useState(false)
    const save = useSaveConnection(nodeId, ports.keep)
    const focusTitle = () => title.current?.focus()
    const close = () => { setEditing(null); setExpert(false) }

    return (
        <Section id="server-connections" title={t("connections.title")} titleRef={title}>
            {!inbounds && !failed ? <Late className="flex flex-col gap-3 py-3"><Skeleton className="h-10" /><Skeleton className="h-10" /></Late> : null}
            {!inbounds && failed ? (
                <p role="alert" className="py-3 text-base">{t("connections.failed")} <TextButton onClick={retry}>{t("tryAgain")}</TextButton></p>
            ) : null}
            {inbounds?.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <p className="text-base">
                        <span className="block font-medium">{t("connections.none")}</span>
                        <span className="text-sm text-text-secondary">{t("connections.noneSub")}</span>
                    </p>
                    <Button asChild className="max-md:h-11"><Link to="/setup">{t("connections.setup")}</Link></Button>
                </div>
            ) : null}
            {inbounds?.length ? (
                <Rows paired on={inbounds.map((i) => i.id).join()}>
                    {inbounds.map((inbound) => (
                        <ConnectionRow
                            key={inbound.id}
                            nodeId={nodeId}
                            inbound={inbound}
                            online={online && (online.get(inbound.id) ?? 0)}
                            onChange={() => setEditing(inbound)}
                            note={ports.noteFor({ inbound_id: inbound.id }, inbound.port)}
                            keep={ports.keep}
                            focusNext={focusTitle}
                        />
                    ))}
                </Rows>
            ) : null}
            {inbounds ? (
                <Templates nodeId={nodeId} inbounds={inbounds} tunnels={tunnels} keep={ports.keep} onAdded={focusTitle} />
            ) : null}
            {editing && !expert ? (
                <EditDialog
                    nodeId={nodeId}
                    inbound={editing}
                    inbounds={inbounds ?? []}
                    tunnels={tunnels}
                    accounts={accounts}
                    online={online && (online.get(editing.id) ?? 0)}
                    keep={ports.keep}
                    onAll={() => setExpert(true)}
                    onDeleted={() => { close(); requestAnimationFrame(focusTitle) }}
                    onClose={close}
                />
            ) : null}
            {editing && expert ? (
                <InboundSettingsDialog
                    open
                    mode="edit"
                    nodeId={nodeId}
                    inbound={editing}
                    onOpenChange={(open) => { if (!open) close() }}
                    onSave={async (change) => { await save.mutateAsync({ inbound: editing, change }) }}
                />
            ) : null}
        </Section>
    )
}

interface ConnectionRowProps {
    nodeId: number
    inbound: Inbound
    online: number | null
    onChange: () => void
    note: PortNote | undefined
    keep: KeepNote
    focusNext: () => void
}

function ConnectionRow({ nodeId, inbound, online, onChange, note, keep, focusNext }: ConnectionRowProps) {
    const { t } = useTranslation("server")
    const confirm = useConfirm()
    const flip = useSwitchConnection(nodeId)
    const kind = kindOf(inbound)
    const name = nameOf(inbound, t)
    const on = !inbound.is_disabled
    // It shows what was asked for until the server's answer is in.
    const shown = flip.isPending ? !on : on

    const press = async () => {
        if (on && online && !await confirm({
            title: t("connections.offTitle", { name }),
            description: t("connections.offDesc", { count: online }),
            confirmLabel: t("turnOff"),
        })) return
        flip.mutate({ inbound, name })
    }

    let status = online === null ? "" : t("connections.online", { count: online })
    if (!on) status = t("connections.off")
    return (
        <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-border-subtle py-3.5 not-first:border-t">
            <div className="min-w-0 flex-1 basis-[calc(100%-64px)] md:basis-0">
                <p className="text-base leading-5 font-medium [overflow-wrap:anywhere]"><bdi>{name}</bdi></p>
                <p className="text-sm text-text-secondary">{t("connections.port", { port: inbound.port_range || inbound.port })}{kind === "other" ? null : ` ${t(`about.${kind}`)}`}</p>
            </div>
            <Swap on={on} className="text-sm text-text-secondary tabular-nums max-md:order-3">{status}</Swap>
            <TextButton className="max-md:order-4" onClick={onChange} aria-label={t("changeWhat", { what: name })}>{t("change")}</TextButton>
            <Switch className={SWITCH} checked={shown} disabled={flip.isPending} onCheckedChange={() => void press()} aria-label={name} />
            <Reveal open={on && !!note} className="basis-full max-md:order-5">
                {note ? <PortProblem target={{ inbound_id: inbound.id }} note={note} keep={keep} focusNext={focusNext} /> : null}
            </Reveal>
        </li>
    )
}

interface TemplatesProps {
    nodeId: number
    inbounds: Inbound[]
    tunnels: CoreInbound[]
    keep: KeepNote
    onAdded: () => void
}

function Templates({ nodeId, inbounds, tunnels, keep, onAdded }: TemplatesProps) {
    const { t } = useTranslation("server")
    const { data: address } = useServerAddress()
    const [adding, setAdding] = useState<Template | null>(null)
    const domain = address?.saved_kind === "domain" ? address.saved : ""
    const portFor = (template: Template, tried?: number[]) => freePort(template.ports, template.protos, inbounds, tunnels, tried)
    // They go on after the page was left, and must not be added twice.
    const pending = useMutationState({ filters: { mutationKey: ADDING, status: "pending" }, select: ({ state }) => (state.variables as AddRequest).template.kind })
    const left = TEMPLATES.filter((template) => !inbounds.some((inbound) => kindOf(inbound) === template.kind))
    if (!left.length && !adding) return null
    return (
        <>
            <h3 className="border-t border-border-subtle pt-5 pb-1.5 text-sm font-semibold">{t("templates.title")}</h3>
            <Rows paired on={left.map((template) => template.kind).join()}>
                {left.map((template) => {
                    const blocked = template.needsDomain && !domain
                    const port = portFor(template) ?? template.ports[0]
                    const busy = pending.includes(template.kind)
                    return (
                        <li key={template.kind} className="flex items-center gap-4 border-border-subtle py-3 not-first:border-t">
                            <div className="min-w-0 flex-1">
                                <p className="text-base leading-5 font-medium">{t(`kind.${template.kind}`)}</p>
                                <p id={`template-${template.kind}`} className="text-sm text-text-secondary">
                                    {busy ? t("templates.adding") : t(`templates.${template.kind}`)} {busy ? null : blocked ? t("templates.needsDomain") : t(template.kind === "hysteria2" ? "templates.portUdp" : "templates.port", { port })}
                                </p>
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                className="relative tap max-md:h-11 max-md:px-4"
                                disabled={blocked}
                                loading={busy}
                                aria-label={t("templates.addWhat", { what: t(`kind.${template.kind}`) })}
                                aria-describedby={`template-${template.kind}`}
                                onClick={() => setAdding(template)}
                            >
                                {t("templates.add")}
                            </Button>
                        </li>
                    )
                })}
            </Rows>
            {adding ? (
                <TemplateDialog
                    nodeId={nodeId}
                    template={adding}
                    domain={domain}
                    portFor={(tried) => portFor(adding, tried)}
                    keep={keep}
                    onClose={() => { setAdding(null); if (pending.length) requestAnimationFrame(onAdded) }}
                    onAdded={() => { setAdding(null); requestAnimationFrame(onAdded) }}
                />
            ) : null}
        </>
    )
}
