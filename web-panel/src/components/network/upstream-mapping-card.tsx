import { useState } from "react"
import { toast } from "@/lib/toast"
import { Trans, useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"
import { Plus, RefreshCw, ShieldAlert, Trash2, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
    Card,
    CardAction,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { PortSocket, Wire, WireEmpty, type WireState } from "@/components/network/wire"
import {
    useDeletePortMapRule,
    usePortMapRules,
    usePortMapStatus,
    useProbePortMap,
    useSavePortMapRule,
} from "@/lib/queries/use-network"
import { useUpdateSettings } from "@/lib/queries/use-settings"
import { needsConfirm, verdictsFromError } from "@/lib/api/network"
import { cn } from "@/lib/utils"
import type {
    NetworkInterfaceView,
    NetworkState,
    PortMapRule,
    PortMapVerdict,
    PortMapWANView,
    Verdict,
} from "@/lib/types/network"

interface Props {
    state: NetworkState | undefined
    interfaces: NetworkInterfaceView[]
}

/** Where the path to the internet breaks, which is what each verdict means.
 *  "above" is past the upstream router, "at" is the router itself. */
const VERDICT: Record<
    PortMapVerdict,
    { label: string; tone: "ok" | "warn" | "bad" | "idle"; breaks: "none" | "above" | "at"; hint: string }
> = {
    pending: { label: "portmap.verdict.pending", tone: "idle", breaks: "none", hint: "" },
    disabled: { label: "portmap.verdict.disabled", tone: "idle", breaks: "none", hint: "" },
    public_direct: {
        label: "portmap.verdict.publicDirect",
        tone: "ok",
        breaks: "none",
        hint: "portmap.hint.publicDirect",
    },
    ok: { label: "portmap.verdict.ok", tone: "ok", breaks: "none", hint: "" },
    partial: {
        label: "portmap.verdict.partial",
        tone: "warn",
        breaks: "none",
        hint: "portmap.hint.partial",
    },
    nested_nat: {
        label: "portmap.verdict.nestedNat",
        tone: "warn",
        breaks: "above",
        hint: "portmap.hint.nestedNat",
    },
    no_service: {
        label: "portmap.verdict.noService",
        tone: "warn",
        breaks: "at",
        hint: "portmap.hint.noService",
    },
    denied: {
        label: "portmap.verdict.denied",
        tone: "warn",
        breaks: "at",
        hint: "portmap.hint.denied",
    },
    error: { label: "portmap.verdict.error", tone: "bad", breaks: "at", hint: "" },
}

const TONE_BADGE = {
    ok: "success",
    warn: "warning",
    bad: "danger",
    idle: "outline",
} as const

type Draft = {
    uplink_key: string
    proto: "tcp" | "udp"
    port: string
    external_hint: string
    comment: string
}

const blankDraft: Draft = { uplink_key: "", proto: "tcp", port: "", external_hint: "", comment: "" }

export function UpstreamMappingCard({ state, interfaces }: Props) {
    const { t } = useTranslation("router")
    const status = usePortMapStatus()
    const rules = usePortMapRules()
    const save = useSavePortMapRule()
    const remove = useDeletePortMapRule()
    const probe = useProbePortMap()
    const settings = useUpdateSettings()
    const confirm = useConfirm()

    const [draft, setDraft] = useState<Draft | null>(null)
    const [verdicts, setVerdicts] = useState<Verdict[]>([])

    const uplinks = interfaces
        .filter((i) => i.role === "wan" && i.present)
        .map((i) => ({
            key: i.key,
            label:
                i.label || state?.uplinks?.find((u) => u.if_name === i.if_name)?.label || i.if_name,
        }))

    const enabled = status.data?.enabled ?? false

    async function toggleFeature(on: boolean) {
        try {
            await settings.mutateAsync([
                {
                    key: "router_portmap_enabled",
                    value: on ? "true" : "false",
                    type: "bool",
                    category: "router",
                    label: "Upstream port mapping",
                    description:
                        "Ask the router in front of this box (UPnP, NAT-PMP or PCP) to forward the VPN ports here.",
                },
            ])
            void status.refetch()
        } catch {
            // useUpdateSettings already says the save failed.
        }
    }

    async function submit(confirmed = false) {
        if (!draft) return
        const payload = {
            uplink_key: draft.uplink_key,
            proto: draft.proto,
            port: Number(draft.port),
            external_hint: draft.external_hint ? Number(draft.external_hint) : 0,
            comment: draft.comment,
            enabled: true,
            confirmed,
        }
        setVerdicts([])
        try {
            await save.mutateAsync(payload)
            setDraft(null)
            toast.success(t("portmap.ruleAdded"))
        } catch (err) {
            const vs = verdictsFromError(err)
            if (needsConfirm(err)) {
                const ok = await confirm({
                    title: t("portmap.exposeTitle"),
                    confirmLabel: t("portmap.exposeConfirm"),
                    variant: "warning" as const,
                    typeToConfirm: "CONFIRM",
                    description:
                        vs.map((v) => v.message).join(" ") ||
                        t("portmap.exposeFallback"),
                    icon: <ShieldAlert className="h-5 w-5" />,
                })
                if (ok) await submit(true)
                return
            }
            setVerdicts(vs.length ? vs : [{ rule: "", level: "reject", message: String(err) }])
        }
    }

    async function toggleRule(rule: PortMapRule, on: boolean, confirmed = false) {
        try {
            await save.mutateAsync({ ...rule, enabled: on, confirmed })
            toast.success(
                on
                    ? t("forwards.turnedOn", { name: `${rule.proto}/${rule.port}` })
                    : t("forwards.turnedOff", { name: `${rule.proto}/${rule.port}` }),
            )
        } catch (err) {
            if (!confirmed && needsConfirm(err)) {
                const ok = await confirm({
                    title: t("portmap.exposeTitle"),
                    confirmLabel: t("portmap.exposeConfirm"),
                    variant: "warning" as const,
                    typeToConfirm: "CONFIRM",
                    description:
                        verdictsFromError(err)
                            .map((v) => v.message)
                            .join(" ") || t("portmap.exposeFallback"),
                    icon: <ShieldAlert className="h-5 w-5" />,
                })
                if (ok) await toggleRule(rule, on, true)
                return
            }
            toast.error(err instanceof Error ? err.message : t("portmap.ruleSaveFailed"))
        }
    }

    async function del(rule: PortMapRule) {
        const ok = await confirm({
            title: t("portmap.removeTitle"),
            description: t("portmap.removeDescription", { name: `${rule.proto}/${rule.port}` }),
            confirmLabel: t("forwards.remove"),
            variant: "destructive",
        })
        if (!ok) return
        try {
            await remove.mutateAsync(rule.id)
            toast.success(t("portmap.removed"))
        } catch (e) {
            toast.error(e instanceof Error ? e.message : t("portmap.removeFailed"))
        }
    }

    if (status.isLoading) return <Skeleton className="h-40 w-full" />

    const wans = status.data?.wans ?? []
    const ruleRows = rules.data ?? []

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("portmap.title")}</CardTitle>
                <CardDescription>
                    {t("portmap.description")}
                </CardDescription>
                <CardAction>
                    <div className="flex items-center gap-2">
                        {enabled && (
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={probe.isPending}
                                onClick={() =>
                                    void probe.mutateAsync().then(
                                        () => toast.success(t("portmap.asking")),
                                        (e: unknown) =>
                                            toast.error(e instanceof Error ? e.message : t("portmap.probeFailed")),
                                    )
                                }
                            >
                                <RefreshCw
                                    className={cn("me-1.5 h-3.5 w-3.5", probe.isPending && "animate-spin")}
                                />
                                {t("portmap.checkAgain")}
                            </Button>
                        )}
                        <Switch
                            checked={enabled}
                            aria-label={enabled ? t("portmap.turnOff") : t("portmap.turnOn")}
                            disabled={settings.isPending}
                            onCheckedChange={(v) => void toggleFeature(v)}
                        />
                    </div>
                </CardAction>
            </CardHeader>

            <CardContent className="space-y-6">
                {status.isError && (
                    <Alert variant="warning">
                        <TriangleAlert className="h-4 w-4" />
                        <AlertDescription>
                            {t("portmap.readError")} {status.error?.message}
                        </AlertDescription>
                    </Alert>
                )}

                {!enabled ? (
                    <WireEmpty
                        from={t("forwards.internet")}
                        to={t("uplink.thisBox")}
                        title={t("portmap.offTitle")}
                        description={t("portmap.offDescription")}
                    />
                ) : wans.length === 0 ? (
                    <WireEmpty
                        from={t("forwards.internet")}
                        to={t("uplink.thisBox")}
                        title={t("portmap.noUplinksTitle")}
                        description={t("portmap.noUplinksDescription")}
                    />
                ) : (
                    <div className="space-y-3">
                        {wans.map((wan) => (
                            <WanBlock key={wan.key} wan={wan} />
                        ))}
                    </div>
                )}

                {enabled && (
                    <div className="space-y-3">
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm font-medium">{t("portmap.extraPorts")}</p>
                                <p className="text-text-secondary text-xs">
                                    {t("portmap.extraHint")}
                                </p>
                            </div>
                            {!draft && (
                                <Button size="sm" variant="success" onClick={() => setDraft(blankDraft)}>
                                    <Plus className="me-1.5 h-3.5 w-3.5" />
                                    {t("portmap.addPort")}
                                </Button>
                            )}
                        </div>

                        {ruleRows.length > 0 && (
                            <ul className="divide-border-subtle divide-y">
                                {ruleRows.map((r) => (
                                    <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                                        <div className="flex min-w-0 items-center gap-3">
                                            <Switch
                                                checked={r.enabled}
                                                aria-label={t("portmap.toggle", { name: `${r.proto}/${r.port}` })}
                                                disabled={save.isPending}
                                                onCheckedChange={(v) => void toggleRule(r, v)}
                                            />
                                            <PortSocket className={cn(!r.enabled && "text-text-tertiary")}>
                                                {r.proto}/{r.port}
                                                {r.external_hint > 0 && ` ${t("portmap.asPort", { port: String(r.external_hint) })}`}
                                            </PortSocket>
                                            <span className="text-text-secondary truncate text-xs">
                                                {r.uplink_key
                                                    ? (uplinks.find((u) => u.key === r.uplink_key)?.label ??
                                                      r.uplink_key)
                                                    : t("portmap.everyWan")}
                                                {r.comment && ` · ${r.comment}`}
                                            </span>
                                        </div>
                                        <Button
                                            size="icon-sm"
                                            variant="ghost"
                                            aria-label={t("checks.removeAria", { name: `${r.proto}/${r.port}` })}
                                            onClick={() => void del(r)}
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}

                        {draft && (
                            <div className="border-border-subtle space-y-3 rounded-lg border p-3">
                                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                                    <div className="space-y-1.5">
                                        <Label className="text-xs">{t("forwards.protocol")}</Label>
                                        <Select
                                            value={draft.proto}
                                            onValueChange={(v) =>
                                                setDraft({ ...draft, proto: v as "tcp" | "udp" })
                                            }
                                        >
                                            <SelectTrigger>
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="tcp">TCP</SelectItem>
                                                <SelectItem value="udp">UDP</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label className="text-xs">{t("portmap.portHere")}</Label>
                                        <Input
                                            inputMode="numeric"
                                            value={draft.port}
                                            onChange={(e) => setDraft({ ...draft, port: e.target.value })}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label className="text-xs">{t("portmap.portOutside")}</Label>
                                        <Input
                                            inputMode="numeric"
                                            placeholder={t("portmap.same")}
                                            value={draft.external_hint}
                                            onChange={(e) =>
                                                setDraft({ ...draft, external_hint: e.target.value })
                                            }
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label className="text-xs">{t("wifi.uplink")}</Label>
                                        <Select
                                            value={draft.uplink_key || "all"}
                                            onValueChange={(v) =>
                                                setDraft({ ...draft, uplink_key: v === "all" ? "" : v })
                                            }
                                        >
                                            <SelectTrigger>
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="all">{t("portmap.everyWanOption")}</SelectItem>
                                                {uplinks.map((u) => (
                                                    <SelectItem key={u.key} value={u.key}>
                                                        {u.label}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label className="text-xs">{t("portmap.note")}</Label>
                                        <Input
                                            value={draft.comment}
                                            onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                                        />
                                    </div>
                                </div>

                                {verdicts.map((v) => (
                                    <Alert key={v.rule + v.message} variant="warning">
                                        <TriangleAlert className="h-4 w-4" />
                                        <AlertDescription>
                                            {v.rule && (
                                                <span className="text-text-tertiary font-mono text-xs">
                                                    {v.rule}{" "}
                                                </span>
                                            )}
                                            {v.message}
                                        </AlertDescription>
                                    </Alert>
                                ))}

                                <div className="flex justify-end gap-2">
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => {
                                            setDraft(null)
                                            setVerdicts([])
                                        }}
                                    >
                                        {t("forwards.cancel")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        disabled={!draft.port || save.isPending}
                                        onClick={() => void submit()}
                                    >
                                        {t("portmap.addPort")}
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}

/** One uplink: the path out, then what is riding it. */
function WanBlock({ wan }: { wan: PortMapWANView }) {
    const { t } = useTranslation("router")
    const v = VERDICT[wan.verdict] ?? VERDICT.error
    const protocols = [
        wan.probe.pmp && "NAT-PMP",
        wan.probe.pcp && "PCP",
        wan.probe.upnp && "UPnP",
    ].filter(Boolean) as string[]

    return (
        <div className="border-border-subtle rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{wan.label || wan.if_name}</span>
                {wan.label && (
                    <span className="text-text-tertiary font-mono text-xs">{wan.if_name}</span>
                )}
                <Badge variant={TONE_BADGE[v.tone]}>{t(v.label)}</Badge>
                {wan.suspended && <Badge variant="outline">{t("portmap.uplinkDown")}</Badge>}
                {protocols.length > 0 && (
                    <span className="text-text-tertiary ms-auto text-xs">{protocols.join(" · ")}</span>
                )}
            </div>

            <PathStrip wan={wan} breaks={v.breaks} />

            {(v.hint || wan.error) && (
                <p className="text-text-secondary mt-2 text-xs">{v.hint ? t(v.hint) : wan.error}</p>
            )}

            {(wan.unmapped_ranges?.length ?? 0) > 0 && (
                <p className="text-text-secondary mt-2 text-xs">
                    <Trans
                        t={t}
                        i18nKey="portmap.unmappedRanges"
                        values={{ ranges: wan.unmapped_ranges!.join(", ") }}
                        components={{ code: <span className="font-mono" dir="ltr" /> }}
                    />
                </p>
            )}

            {wan.failures?.length > 0 && (
                <ul className="border-border-subtle mt-3 space-y-1.5 border-t pt-3">
                    {wan.failures.map((f) => (
                        <li
                            key={`fail:${f.proto}:${f.internal_port}`}
                            className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs"
                        >
                            <PortSocket className="text-text-tertiary">
                                {f.proto}/{f.internal_port}
                            </PortSocket>
                            <Wire state="cut" className="max-w-16" />
                            <span className="text-status-warning">{t("portmap.notMapped")}</span>
                            <span className="text-text-tertiary ms-auto truncate">
                                {f.source} · {f.error}
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            {wan.leases.length > 0 && (
                <ul className="border-border-subtle mt-3 space-y-1.5 border-t pt-3">
                    {wan.leases.map((l) => (
                        <li
                            key={`${l.proto}:${l.internal_port}`}
                            className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs"
                        >
                            <PortSocket>
                                {l.proto}/{l.internal_port}
                            </PortSocket>
                            <span className="text-text-tertiary">{t("portmap.reachableAt")}</span>
                            <span className="font-mono tabular-nums" dir="ltr">
                                {l.external_ip}:{l.external_port}
                            </span>
                            <span className="text-text-tertiary ms-auto">
                                {l.source} · {t("portmap.renews", { time: new Date(l.renews_at).toLocaleTimeString(intlLocale()) })}
                            </span>
                            {l.warning && (
                                <span className="text-status-warning basis-full">
                                    {t("portmap.leaseWarning", {
                                        external: String(l.external_port),
                                        internal: String(l.internal_port),
                                        target: `${l.external_ip}:${l.external_port}`,
                                    })}
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

/** The chain from the internet to this box. Where it is cut is the diagnosis:
 *  above the router means only the ISP can fix it, at the router means the
 *  operator can. Whole chain flows when the mapping works. */
function PathStrip({ wan, breaks }: { wan: PortMapWANView; breaks: "none" | "above" | "at" }) {
    const { t } = useTranslation("router")
    const direct = wan.verdict === "public_direct"
    const upstream = wan.external_ip || wan.gateway || t("uplink.upstreamRouter")
    const live = direct || wan.verdict === "ok"
    const seg = (cut: boolean): WireState => (cut ? "cut" : live ? "live" : "off")

    return (
        <div className="mt-3 flex items-center gap-2.5 overflow-x-auto font-mono text-xs whitespace-nowrap">
            <span className="text-text-tertiary">{t("forwards.internet")}</span>
            <Wire state={seg(breaks === "above")} className="min-w-8" />
            {!direct && (
                <>
                    <span className="text-text-primary tabular-nums">{upstream}</span>
                    <Wire state={seg(breaks === "at")} className="min-w-8" />
                </>
            )}
            <span className="text-text-tertiary">{t("uplink.thisBox")}</span>
        </div>
    )
}
