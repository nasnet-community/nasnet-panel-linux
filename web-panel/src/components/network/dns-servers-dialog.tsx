import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown, ChevronUp, X } from "lucide-react"
import { Reveal, Rows } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { DnsServerName } from "@/components/network/dns-server-name"
import { serversChange } from "@/components/network/dns-changes"
import { ChangeFlow } from "@/components/router/change-flow"
import { Field, Segment } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { MAX_SERVERS, VPN_SERVER, added, sameList, serversOf, shifted } from "@/lib/dns-servers"
import { panelSays } from "@/lib/panel-says"
import { useTryDNSServer } from "@/lib/queries/use-dns"
import type { DNSGroup, DNSKind, DNSReply, DNSView } from "@/lib/types/home-dns"

interface Props {
    group: DNSGroup
    view: DNSView
    onClose: () => void
}

type Checked = { reply?: DNSReply; error?: string }

/** Which servers answer for one kind of names, and in what order. */
export function DnsServersDialog({ group, view, onClose }: Props) {
    const { t } = useTranslation("dns")
    const { t: r } = useTranslation("router")
    const [own, setOwn] = useState(view[group].length > 0)
    const [list, setList] = useState(view[group])
    const [kind, setKind] = useState<DNSKind>(group === "foreign" ? "https" : "plain")
    const [typed, setTyped] = useState("")
    const [error, setError] = useState("")
    const [checked, setChecked] = useState<Record<string, Checked>>({})
    const [change, setChange] = useState<Change | null>(null)
    const look = useTryDNSServer(group)
    const full = list.length >= MAX_SERVERS
    const providers = view.providers.filter((p) => p.group === group)

    const add = (more: string[]) => {
        setError("")
        setList((l) => added(l, more))
    }
    const check = async (spec: string): Promise<boolean> => {
        try {
            const replies = await look.mutateAsync(spec)
            const reply = replies.find((x) => x.ok) ?? replies[0]
            setChecked((c) => ({ ...c, [spec]: { reply } }))
            return true
        } catch (e) {
            const said = e instanceof Error ? panelSays(e.message) : t("noAnswer")
            setChecked((c) => ({ ...c, [spec]: { error: said } }))
            setError(said)
            return false
        }
    }
    // The router says whether it is a server at all, with its answer.
    const addTyped = async () => {
        const spec = typed.trim()
        if (!spec) return setError(t("dialog.typeFirst"))
        if (list.includes(spec)) return setError(t("dialog.twice"))
        setError("")
        if (await check(spec)) {
            add([spec])
            setTyped("")
        }
    }
    const checkAll = async () => {
        setError("")
        for (const spec of list) await check(spec)
    }

    const save = () => {
        const next = own ? list : []
        if (own && next.length === 0) return setError(t("dialog.addOne"))
        if (sameList(next, view[group])) return onClose()
        setChange(serversChange(view, { [group]: next }))
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[520px] overflow-y-auto">
                {change ? <ChangeFlow change={change} onBack={() => setChange(null)} onClose={onClose} /> : (
                    <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save() }}>
                        <DialogHeader className="border-0 pb-0 pe-8 text-start">
                            <DialogTitle className="leading-6">{t(`dialog.title.${group}`)}</DialogTitle>
                            <DialogDescription className="text-text-secondary">{t(`dialog.lead.${group}`)}</DialogDescription>
                        </DialogHeader>
                        <Segment
                            label={t("servers.title")}
                            size="lg"
                            value={own ? "own" : "auto"}
                            options={[{ value: "auto", label: t("automatic") }, { value: "own", label: t("dialog.choose") }]}
                            onChange={(v) => { setOwn(v === "own"); setError("") }}
                        />
                        <Reveal open={!own}><p className="text-sm text-text-secondary">{t(`dialog.auto.${group}`)}</p></Reveal>
                        <Reveal open={own} className="grid grid-cols-1 gap-5">
                            {group === "foreign" && view.family && <p className="text-sm text-text-secondary">{t("dialog.familyOn")}</p>}
                            {list.length > 0 && (
                                <div>
                                    <Rows as="ol" on={list.join()} className="divide-y divide-border-subtle border-y border-border-subtle">
                                        {list.map((spec, i) => (
                                            <li key={spec} className="flex min-h-14 items-center gap-3 py-2">
                                                <span className="w-4 shrink-0 text-sm text-text-secondary tabular-nums">{i + 1}</span>
                                                <span className="min-w-0 flex-1">
                                                    <DnsServerName spec={spec} group={group} providers={view.providers} />
                                                    <Answer checked={checked[spec]} />
                                                </span>
                                                <span className="flex shrink-0 gap-1">
                                                    <Button type="button" variant="outline" size="icon" className="size-7 max-md:size-11" disabled={i === 0} aria-label={r("order.up", { name: spec })} onClick={() => setList(shifted(list, i, -1))}><ChevronUp aria-hidden className="size-3.5" /></Button>
                                                    <Button type="button" variant="outline" size="icon" className="size-7 max-md:size-11" disabled={i === list.length - 1} aria-label={r("order.down", { name: spec })} onClick={() => setList(shifted(list, i, 1))}><ChevronDown aria-hidden className="size-3.5" /></Button>
                                                    <Button type="button" variant="ghost" size="icon" className="size-7 max-md:size-11" aria-label={t("dialog.drop", { name: spec })} onClick={() => setList(list.filter((s) => s !== spec))}><X aria-hidden className="size-3.5" /></Button>
                                                </span>
                                            </li>
                                        ))}
                                    </Rows>
                                    <div className="mt-2 flex items-center justify-between gap-4 text-sm text-text-secondary">
                                        <p>{t("dialog.order")}</p>
                                        <Button type="button" variant="outline" size="sm" className="max-md:h-11" loading={look.isPending} onClick={() => void checkAll()}>{t("dialog.check")}</Button>
                                    </div>
                                </div>
                            )}
                            {full ? <p className="text-sm text-text-secondary">{t("dialog.full", { count: MAX_SERVERS })}</p> : (
                                <>
                                    <div className="grid gap-3">
                                        <Field label={t("dialog.known")} hint={t(`dialog.knownHint.${group}`)}>
                                            {(c) => (
                                                <Select value="" onValueChange={(id) => add(id === VPN_SERVER ? [VPN_SERVER] : serversOf(providers.find((p) => p.id === id)!, kind))}>
                                                    <SelectTrigger {...c} className="h-11 w-full"><SelectValue placeholder={t("dialog.pick")} /></SelectTrigger>
                                                    <SelectContent>
                                                        {group === "foreign" && !list.includes(VPN_SERVER) && <SelectItem value={VPN_SERVER}>{t("vpnOwn")}</SelectItem>}
                                                        {providers.map((p) => <SelectItem key={p.id} value={p.id}><bdi>{p.name}</bdi></SelectItem>)}
                                                    </SelectContent>
                                                </Select>
                                            )}
                                        </Field>
                                        {group === "foreign" && (
                                            <Segment
                                                label={t("dialog.how")}
                                                size="lg"
                                                value={kind}
                                                options={(["https", "tls", "plain"] as const).map((value) => ({ value, label: t(`dialog.kind.${value}`) }))}
                                                onChange={setKind}
                                            />
                                        )}
                                    </div>
                                    <Field label={t("dialog.typed")} hint={t(`dialog.typedHint.${group}`)} error={error}>
                                        {(c) => (
                                            <div className="flex gap-2">
                                                <Input
                                                    {...c}
                                                    dir="ltr"
                                                    autoComplete="off"
                                                    autoCapitalize="none"
                                                    spellCheck={false}
                                                    className="h-11 font-mono"
                                                    placeholder={group === "foreign" ? "https://dns.quad9.net/dns-query" : "178.22.122.100"}
                                                    value={typed}
                                                    onChange={(e) => { setTyped(e.target.value); setError("") }}
                                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addTyped() } }}
                                                />
                                                <Button type="button" variant="outline" className="h-11" loading={look.isPending} onClick={() => void addTyped()}>{t("add")}</Button>
                                            </div>
                                        )}
                                    </Field>
                                </>
                            )}
                            {full && error && <p role="alert" className="text-sm text-destructive-text">{error}</p>}
                        </Reveal>
                        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                            <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
                            <Button type="submit" disabled={look.isPending}>{t("save")}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}

function Answer({ checked }: { checked?: Checked }) {
    const { t } = useTranslation("dns")
    if (!checked) return null
    if (checked.error) return <span className="block text-sm text-destructive-text">{checked.error}</span>
    return checked.reply?.ok
        ? <span className="block text-sm text-success-text">{t("dialog.answered", { ms: checked.reply.ms })}</span>
        : <span className="block text-sm text-destructive-text">{t(`why.${checked.reply?.code}`, { defaultValue: t("why.silent") })}</span>
}
