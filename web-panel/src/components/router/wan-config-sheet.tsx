import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, Check, ChevronRight, Loader2, ShieldCheck, TriangleAlert } from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    applyNetworkChange,
    confirmNetworkApply,
    getNetworkState,
    planNetworkChange,
    remainingSeconds,
    rollbackNetworkApply,
} from "@/lib/api/network"
import { ApiError } from "@/lib/api"
import { queryKeys } from "@/lib/queries/keys"
import {
    defaultWAN,
    describeWAN,
    normalizeWAN,
    recoveryURL,
    savedWAN,
    validateWAN,
} from "@/lib/wan-config"
import { cn, generateUUID } from "@/lib/utils"
import type {
    AssignRoleRequest,
    NetworkApply,
    NetworkInterfaceView,
    NetworkPlan,
    UplinkView,
    WANConfig,
} from "@/lib/types/network"

type Step =
    | "edit"
    | "review"
    | "applying"
    | "pending"
    | "recovering"
    | "kept"
    | "reverted"
    | "failed"

export interface WANEditorTarget {
    iface: NetworkInterfaceView
    request: AssignRoleRequest
}

function Field({
    id,
    label,
    error,
    children,
}: {
    id: string
    label: string
    error?: string
    children: ReactNode
}) {
    return (
        <div className="min-w-0 space-y-2">
            <label htmlFor={id} className="text-sm font-medium">
                {label}
            </label>
            {children}
            {error && (
                <p id={`${id}-error`} role="alert" className="text-status-danger text-xs">
                    {error}
                </p>
            )}
        </div>
    )
}

/** Mounted per edit, so cancel discards the draft and reopening reads saved intent. */
export function WANConfigSheet({
    target,
    live,
    onClose,
}: {
    target: WANEditorTarget
    live?: UplinkView
    onClose: () => void
}) {
    const { t } = useTranslation("router")
    const { iface, request } = target
    const qc = useQueryClient()
    const id = useId()
    const initial = useRef(savedWAN(iface, request.slot)).current
    const original = useRef(iface.wan ?? defaultWAN(iface.slot)).current
    const [draft, setDraft] = useState<WANConfig>(initial)
    const [step, setStep] = useState<Step>("edit")
    const [errors, setErrors] = useState<Record<string, string>>({})
    const [plan, setPlan] = useState<NetworkPlan | null>(null)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const [typed, setTyped] = useState("")
    const [applied, setApplied] = useState<NetworkApply | null>(null)
    const [now, setNow] = useState(Date.now())
    const requestID = useRef("")
    const alive = useRef(true)
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
        }
    }, [])
    const active = ["applying", "pending", "recovering"].includes(step)
    const final = ["kept", "reverted", "failed"].includes(step)
    const domestic = request.slot.startsWith("domestic")
    const normalized = normalizeWAN(draft)
    const changed =
        iface.role !== request.role ||
        iface.slot !== request.slot ||
        JSON.stringify(normalized) !== JSON.stringify(normalizeWAN(original))
    const left = applied ? remainingSeconds(applied.confirm_deadline_unix) : 0
    const alternate = recoveryURL(normalized, window.location.href)
    const confirmationRequired = plan?.verdicts.some((v) => v.level === "confirm")
    const rejected = plan?.verdicts.some((v) => v.level === "reject")
    const refresh = () => void qc.invalidateQueries({ queryKey: queryKeys.network })

    // Poll the operation identity after a lost POST response, and verify the
    // outcome after expiry. A local countdown alone cannot prove rollback.
    useEffect(() => {
        if (!active) return
        let stopped = false
        let timer: ReturnType<typeof setTimeout>
        const poll = async () => {
            try {
                const res = await getNetworkState()
                if (stopped || !res.success || !res.data) return
                const state = res.data
                if (state.pending_request_id === requestID.current && state.pending_plan_id) {
                    setApplied({
                        plan_id: state.pending_plan_id,
                        confirm_deadline_unix: state.confirm_deadline_unix,
                        ops: [],
                    })
                    if (
                        state.last_apply_phase === "applied" &&
                        state.last_apply_request_id === requestID.current
                    ) {
                        setStep(
                            remainingSeconds(state.confirm_deadline_unix) > 0
                                ? "pending"
                                : "recovering",
                        )
                        setMessage("")
                    }
                } else if (state.last_apply_request_id === requestID.current) {
                    if (state.last_apply_phase === "confirmed") {
                        setStep("kept")
                        refresh()
                    } else if (state.last_apply_phase === "rolled_back") {
                        setStep("reverted")
                        refresh()
                    } else if (state.last_apply_phase === "failed") {
                        setStep("failed")
                        setMessage(
                            state.last_apply_error || t("wan.applyFailed"),
                        )
                        refresh()
                    }
                }
            } catch {
                /* Keep the recovery view through a temporary disconnect. */
            } finally {
                if (!stopped) timer = setTimeout(poll, 2000)
            }
        }
        void poll()
        const clock = setInterval(() => setNow(Date.now()), 1000)
        return () => {
            stopped = true
            clearTimeout(timer)
            clearInterval(clock)
        }
    }, [active, qc, t])

    useEffect(() => {
        if (step === "pending" && applied && remainingSeconds(applied.confirm_deadline_unix) === 0)
            setStep("recovering")
    }, [now, step, applied])

    const update = (patch: Partial<WANConfig>) => {
        setDraft((d) => ({ ...d, ...patch }))
        setErrors({})
        setMessage("")
    }
    const inputProps = (field: string) => ({
        id: `${id}-${field}`,
        "aria-invalid": !!errors[field],
        "aria-describedby": errors[field] ? `${id}-${field}-error` : undefined,
    })
    const [address = "", prefix = ""] = draft.static_address.split("/")

    async function review() {
        const findings = validateWAN(draft)
        setErrors(findings)
        if (Object.keys(findings).length) return
        setBusy(true)
        setMessage("")
        try {
            const result = await planNetworkChange({ ...request, wan: normalized })
            if (!result.success || !result.data)
                throw new Error(result.error || t("wan.reviewFailed"))
            setPlan(result.data)
            setStep("review")
        } catch (e) {
            setMessage(e instanceof Error ? e.message : t("wan.unreachable"))
        } finally {
            setBusy(false)
        }
    }

    async function apply() {
        requestID.current = generateUUID()
        setMessage("")
        setStep("applying")
        setBusy(true)
        try {
            const result = await applyNetworkChange({
                ...request,
                wan: normalized,
                confirmed: typed === "CONFIRM",
                request_id: requestID.current,
            })
            if (!result.success || !result.data)
                throw new Error(result.error || t("wan.noApplyResponse"))
            if (!alive.current) return
            setApplied(result.data)
            setStep("pending")
            refresh()
        } catch (e) {
            if (!alive.current) return
            if (e instanceof ApiError && (e.status === 400 || e.status === 409)) {
                setStep("review")
                setMessage(e.message)
            } else {
                setStep("recovering")
                setMessage(t("wan.interrupted"))
            }
        } finally {
            if (alive.current) setBusy(false)
        }
    }

    async function settle(keep: boolean) {
        if (!applied) return
        setBusy(true)
        setMessage("")
        try {
            const result = await (keep
                ? confirmNetworkApply(applied.plan_id)
                : rollbackNetworkApply(applied.plan_id))
            if (!result.success) throw new Error(result.error || t("wan.unreachableShort"))
            if (alive.current) {
                setStep(keep ? "kept" : "reverted")
                refresh()
            }
        } catch (e) {
            if (alive.current)
                setMessage(
                    t("wan.settleFailed", {
                        error: e instanceof Error ? e.message : t("wan.connectionInterrupted"),
                    }),
                )
        } finally {
            if (alive.current) setBusy(false)
        }
    }

    const close = () => {
        if (step !== "applying" && !busy) onClose()
    }
    const before = describeWAN(normalizeWAN(original))
    const after = describeWAN(normalized)
    const changes = Object.keys(after).filter(
        (key) => before[key] !== after[key] || iface.role !== "wan",
    )
    const title = t(`wan.title.${step}`)

    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) close()
            }}
        >
            <DialogContent
                data-wan-editor={iface.if_name}
                className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
                onEscapeKeyDown={(e) => {
                    if (step === "applying" || busy) e.preventDefault()
                }}
            >
                <DialogHeader className="border-border-subtle shrink-0 border-b p-5 pe-12 text-start sm:p-6">
                    <p className="text-text-tertiary mb-2 flex flex-wrap items-center gap-1.5 text-xs">
                        {t("page.title")} <ChevronRight className="size-3 rtl:rotate-180" />{" "}
                        {iface.label || (domestic ? t("wan.domesticWan") : t("wan.secondaryWan"))}{" "}
                        <span className="font-mono">{iface.if_name}</span>
                    </p>
                    <DialogTitle className="text-xl tracking-tight">{title}</DialogTitle>
                    <DialogDescription>
                        {step === "edit"
                            ? t("wan.desc.edit")
                            : step === "review"
                              ? t("wan.desc.review")
                              : step === "kept"
                                ? t("wan.desc.kept")
                                : step === "reverted"
                                  ? t("wan.desc.reverted")
                                  : step === "failed"
                                    ? t("wan.desc.failed")
                                    : t("wan.desc.window", { seconds: 90 })}
                    </DialogDescription>
                </DialogHeader>

                <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
                    {message && (
                        <div
                            role="alert"
                            className="bg-status-warning-soft text-text-primary mb-5 rounded-lg p-3 text-sm break-words"
                        >
                            {message}
                        </div>
                    )}
                    {step === "edit" && (
                        <form
                            id={`${id}-form`}
                            onSubmit={(e) => {
                                e.preventDefault()
                                void review()
                            }}
                            className="space-y-6"
                        >
                            <div className="bg-surface-2 flex flex-wrap items-center justify-between gap-3 rounded-lg p-3.5">
                                <div>
                                    <p className="text-text-secondary text-xs">
                                        {t("wan.currentConnection")} ·{" "}
                                        {original.method === "static"
                                            ? t("wan.staticIpv4")
                                            : original.method === "rawip"
                                              ? t("wan.cellular")
                                              : "DHCP"}
                                    </p>
                                    <p className="mt-1 font-mono text-sm break-all" dir="ltr">
                                        {(live?.addrs ?? iface.addrs)?.filter(
                                            (a) => !a.includes(":"),
                                        )[0] || t("wan.waitingAddress")}
                                    </p>
                                    {live?.gateway && (
                                        <p className="text-text-tertiary mt-1 text-xs">
                                            {t("wan.gateway")} <span dir="ltr">{live.gateway}</span>
                                        </p>
                                    )}
                                </div>
                                <span
                                    className={cn(
                                        "rounded-full px-2.5 py-1 text-xs font-medium",
                                        live?.healthy || iface.healthy
                                            ? "bg-status-success-soft text-status-success"
                                            : "bg-surface-3 text-text-secondary",
                                    )}
                                >
                                    {live?.healthy || iface.healthy ? t("wan.connected") : t("wan.checking")}
                                </span>
                            </div>
                            <fieldset className="space-y-4" disabled={busy}>
                                <legend className="mb-3 text-sm font-semibold">{t("wan.ipAddress")}</legend>
                                <div className="border-border-subtle bg-surface-2 grid grid-cols-2 gap-1 rounded-lg border p-1">
                                    {(
                                        [
                                            ["dhcp4", t("wan.automaticDhcp")],
                                            ["static", t("wan.staticIpv4")],
                                        ] as const
                                    ).map(([method, label]) => (
                                        <label
                                            key={method}
                                            className={cn(
                                                "relative cursor-pointer rounded-md px-2 py-2.5 text-center text-sm transition-colors",
                                                draft.method === method
                                                    ? "bg-surface-1 text-text-primary shadow-sm"
                                                    : "text-text-secondary",
                                            )}
                                        >
                                            <input
                                                type="radio"
                                                name={`${id}-method`}
                                                value={method}
                                                checked={draft.method === method}
                                                onChange={() => update({ method })}
                                                className="peer sr-only"
                                            />
                                            <span className="peer-focus-visible:outline-ring rounded-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4">
                                                {label}
                                            </span>
                                        </label>
                                    ))}
                                </div>
                                <p className="text-text-secondary text-xs">
                                    {draft.method === "dhcp4"
                                        ? t("wan.dhcpHint")
                                        : t("wan.staticHint")}
                                </p>
                                {draft.method === "static" && (
                                    <>
                                        <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
                                            <Field
                                                id={`${id}-address`}
                                                label={t("wan.ipv4Address")}
                                                error={errors.address}
                                            >
                                                <Input
                                                    {...inputProps("address")}
                                                    dir="ltr"
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    value={address}
                                                    placeholder="10.0.2.20"
                                                    onChange={(e) =>
                                                        update({
                                                            static_address: `${e.target.value}/${prefix}`,
                                                        })
                                                    }
                                                />
                                            </Field>
                                            <Field
                                                id={`${id}-prefix`}
                                                label={t("wan.prefixLength")}
                                                error={errors.prefix}
                                            >
                                                <Input
                                                    {...inputProps("prefix")}
                                                    inputMode="numeric"
                                                    value={prefix}
                                                    placeholder="24"
                                                    onChange={(e) =>
                                                        update({
                                                            static_address: `${address}/${e.target.value}`,
                                                        })
                                                    }
                                                />
                                            </Field>
                                        </div>
                                        <Field
                                            id={`${id}-gateway`}
                                            label={t("wan.gateway")}
                                            error={errors.gateway}
                                        >
                                            <Input
                                                {...inputProps("gateway")}
                                                dir="ltr"
                                                inputMode="decimal"
                                                autoComplete="off"
                                                value={draft.static_gateway}
                                                placeholder="10.0.2.1"
                                                onChange={(e) =>
                                                    update({ static_gateway: e.target.value })
                                                }
                                            />
                                        </Field>
                                        <details
                                            className="text-sm"
                                            open={draft.gateway_on_link || undefined}
                                        >
                                            <summary className="text-text-secondary cursor-pointer py-1">
                                                {t("wan.advancedAddressing")}
                                            </summary>
                                            <label className="mt-3 flex items-start gap-2.5">
                                                <input
                                                    className="mt-1"
                                                    type="checkbox"
                                                    checked={draft.gateway_on_link}
                                                    onChange={(e) =>
                                                        update({
                                                            gateway_on_link: e.target.checked,
                                                        })
                                                    }
                                                />
                                                <span>
                                                    {t("wan.onLink")}
                                                    <span className="text-text-tertiary mt-1 block text-xs leading-relaxed">
                                                        {t("wan.onLinkHint")}
                                                    </span>
                                                </span>
                                            </label>
                                        </details>
                                    </>
                                )}
                            </fieldset>
                            <fieldset
                                className="border-border-subtle space-y-4 border-t pt-5"
                                disabled={busy}
                            >
                                <legend className="float-start mb-4 w-full text-sm font-semibold">
                                    DNS
                                </legend>
                                {domestic ? (
                                    <>
                                        <Field id={`${id}-dns-mode`} label={t("wan.dnsMode")}>
                                            <select
                                                id={`${id}-dns-mode`}
                                                className="bg-surface-alt border-border focus-visible:ring-ring h-10 w-full rounded-md border px-3 text-sm focus-visible:ring-2"
                                                value={draft.dns_mode}
                                                onChange={(e) =>
                                                    update({
                                                        dns_mode: e.target
                                                            .value as WANConfig["dns_mode"],
                                                    })
                                                }
                                            >
                                                <option value="default">{t("wan.dnsDefault")}</option>
                                                <option value="custom">{t("wan.dnsCustom")}</option>
                                            </select>
                                        </Field>
                                        {draft.dns_mode === "custom" && (
                                            <div className="grid gap-4 sm:grid-cols-2">
                                                {[0, 1].map((n) => (
                                                    <Field
                                                        key={n}
                                                        id={`${id}-dns${n + 1}`}
                                                        label={n ? t("wan.dnsServerOptional", { n: n + 1 }) : t("wan.dnsServer", { n: n + 1 })}
                                                        error={errors[`dns${n + 1}`]}
                                                    >
                                                        <Input
                                                            {...inputProps(`dns${n + 1}`)}
                                                            dir="ltr"
                                                            inputMode="decimal"
                                                            autoComplete="off"
                                                            value={draft.dns_servers[n] ?? ""}
                                                            onChange={(e) => {
                                                                const servers = [
                                                                    draft.dns_servers[0] ?? "",
                                                                    draft.dns_servers[1] ?? "",
                                                                ]
                                                                servers[n] = e.target.value
                                                                update({ dns_servers: servers })
                                                            }}
                                                        />
                                                    </Field>
                                                ))}
                                            </div>
                                        )}
                                        <p className="text-text-secondary text-xs leading-relaxed">
                                            {t("wan.dnsHint")}{" "}
                                            {draft.dns_mode === "custom"
                                                ? t("wan.dnsCustomHint")
                                                : t("wan.dnsDefaultHint")}
                                        </p>
                                    </>
                                ) : (
                                    <div className="bg-surface-2 flex gap-3 rounded-lg p-4">
                                        <ShieldCheck className="text-text-secondary size-5 shrink-0" />
                                        <div>
                                            <p className="text-sm font-medium">
                                                {t("wan.managedVpn")}
                                            </p>
                                            <p className="text-text-secondary mt-1 text-xs leading-relaxed">
                                                {t("wan.managedVpnHint")}
                                            </p>
                                        </div>
                                    </div>
                                )}
                            </fieldset>
                        </form>
                    )}

                    {step === "review" && (
                        <div className="space-y-5">
                            <div className="border-border-subtle overflow-hidden rounded-lg border">
                                <div className="bg-surface-2 grid grid-cols-2 gap-4 px-4 py-3 text-xs font-medium">
                                    <span>{t("wan.savedSettings")}</span>
                                    <span>{t("wan.afterApplying")}</span>
                                </div>
                                {iface.role !== request.role || iface.slot !== request.slot ? (
                                    <div className="border-border-subtle border-t p-4">
                                        <p className="text-text-tertiary mb-2 text-xs">
                                            {t("wan.assignment")}
                                        </p>
                                        <div className="grid grid-cols-2 gap-4 text-sm">
                                            <span>
                                                {iface.role === "wan" ? iface.slot : t("wan.unassigned")}
                                            </span>
                                            <span className="font-medium">{request.slot}</span>
                                        </div>
                                    </div>
                                ) : null}
                                {changes.map((key) => (
                                    <div key={key} className="border-border-subtle border-t p-4">
                                        <p className="text-text-tertiary mb-2 text-xs">{key}</p>
                                        <div className="grid grid-cols-2 gap-4 text-sm break-words">
                                            <span className="text-text-secondary">
                                                {before[key]}
                                            </span>
                                            <span className="font-medium">{after[key]}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {request.evict_id && (
                                <p className="text-status-warning text-sm">
                                    {t("wan.evicts")}
                                </p>
                            )}
                            <div className="bg-surface-2 flex gap-3 rounded-lg p-4">
                                <ShieldCheck className="text-text-secondary size-5 shrink-0" />
                                <p className="text-text-secondary text-sm">
                                    {t("wan.mayPause", { seconds: 90 })}
                                </p>
                            </div>
                            {plan?.verdicts.map((v, n) => (
                                <p
                                    role={v.level === "reject" ? "alert" : undefined}
                                    key={n}
                                    className={cn(
                                        "rounded-md p-3 text-sm",
                                        v.level === "reject"
                                            ? "bg-status-danger-soft text-status-danger"
                                            : "bg-status-warning-soft text-text-primary",
                                    )}
                                >
                                    {v.message}
                                </p>
                            ))}
                            {confirmationRequired && (
                                <Field
                                    id={`${id}-confirm`}
                                    label={t("wan.typeConfirm")}
                                >
                                    <Input
                                        id={`${id}-confirm`}
                                        autoComplete="off"
                                        value={typed}
                                        onChange={(e) => setTyped(e.target.value)}
                                    />
                                </Field>
                            )}
                            <details className="text-text-tertiary text-xs">
                                <summary className="cursor-pointer">{t("wan.technicalChanges")}</summary>
                                <ul className="mt-2 list-disc space-y-1 ps-4" dir="ltr">
                                    {plan?.ops.map((op, n) => (
                                        <li key={n}>{op}</li>
                                    ))}
                                </ul>
                            </details>
                        </div>
                    )}

                    {active && (
                        <div className="space-y-6 py-3">
                            <div className="text-center">
                                <div className="bg-surface-2 mx-auto mb-5 flex size-14 items-center justify-center rounded-full">
                                    {step === "pending" ? (
                                        <ShieldCheck className="size-6" />
                                    ) : (
                                        <Loader2 className="size-6 animate-spin motion-reduce:animate-none" />
                                    )}
                                </div>
                                <p className="text-lg font-medium" role="status">
                                    {step === "pending"
                                        ? t("wan.reachable")
                                        : t("wan.waitingRouter")}
                                </p>
                                <p className="text-text-secondary mx-auto mt-2 max-w-sm text-sm leading-relaxed">
                                    {step === "pending"
                                        ? t("wan.pendingHint")
                                        : t("wan.waitingHint")}
                                </p>
                            </div>
                            {applied && (
                                <div className="bg-surface-2 rounded-lg p-4 text-center">
                                    <p className="font-mono text-3xl tabular-nums">
                                        {left > 0 ? t("wan.secondsLeft", { count: left }) : t("wan.checkingEllipsis")}
                                    </p>
                                    <p className="text-text-secondary mt-1 text-xs">
                                        {left > 0
                                            ? t("wan.untilRecovery")
                                            : t("wan.windowEnded")}
                                    </p>
                                </div>
                            )}
                            {alternate && (
                                <div className="border-border-subtle rounded-lg border p-4">
                                    <p className="text-sm font-medium">
                                        {t("wan.reconnecting")}
                                    </p>
                                    <a
                                        className="text-primary mt-2 block text-sm break-all underline"
                                        href={alternate}
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        {t("wan.openNew")}
                                    </a>
                                    <p className="text-text-tertiary mt-2 text-xs">
                                        {t("wan.signInAgain")}
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    {final && (
                        <div className="py-8 text-center">
                            <div className="bg-surface-2 mx-auto mb-5 flex size-14 items-center justify-center rounded-full">
                                {step === "failed" ? (
                                    <TriangleAlert className="text-status-warning size-6" />
                                ) : (
                                    <Check className="text-status-success size-6" />
                                )}
                            </div>
                            <p className="text-text-secondary text-sm">
                                {step === "kept"
                                    ? t("wan.final.kept")
                                    : step === "reverted"
                                      ? t("wan.final.reverted")
                                      : t("wan.final.failed")}
                            </p>
                        </div>
                    )}
                </div>

                <div className="border-border-subtle bg-popover flex shrink-0 flex-wrap items-center justify-between gap-3 border-t p-4 sm:px-6">
                    <span className="text-text-tertiary text-xs">
                        {step === "edit"
                            ? t("wan.footer.edit")
                            : step === "review"
                              ? t("wan.footer.review")
                              : active
                                ? applied
                                    ? t("wan.footer.recoveryActive")
                                    : t("wan.footer.checkingStatus")
                                : t("wan.footer.confirmed")}
                    </span>
                    <div className="ms-auto flex gap-2">
                        {step === "edit" && (
                            <>
                                <Button variant="outline" disabled={busy} onClick={close}>
                                    {t("wan.cancel")}
                                </Button>
                                <Button
                                    type="submit"
                                    form={`${id}-form`}
                                    disabled={busy || !changed}
                                >
                                    {busy ? t("wan.checkingEllipsis") : t("wan.reviewChanges")}
                                </Button>
                            </>
                        )}
                        {step === "review" && (
                            <>
                                <Button
                                    variant="outline"
                                    onClick={() => {
                                        setStep("edit")
                                        setMessage("")
                                    }}
                                >
                                    <ArrowLeft className="size-3.5 rtl:rotate-180" /> {t("wan.edit")}
                                </Button>
                                <Button
                                    disabled={
                                        rejected || (confirmationRequired && typed !== "CONFIRM")
                                    }
                                    onClick={() => void apply()}
                                >
                                    {t("wan.applyChanges")}
                                </Button>
                            </>
                        )}
                        {step === "pending" && (
                            <>
                                <Button
                                    variant="outline"
                                    disabled={busy || left <= 0}
                                    onClick={() => void settle(false)}
                                >
                                    {t("wan.revertNow")}
                                </Button>
                                <Button
                                    disabled={busy || left <= 0}
                                    onClick={() => void settle(true)}
                                >
                                    {busy ? t("wan.pleaseWait") : t("wan.keepSettings")}
                                </Button>
                            </>
                        )}
                        {step === "recovering" && !busy && (
                            <Button variant="outline" onClick={onClose}>
                                {t("wan.backToRouter")}
                            </Button>
                        )}
                        {final && <Button onClick={onClose}>{t("wan.done")}</Button>}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}
