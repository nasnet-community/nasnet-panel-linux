import { useEffect, useMemo, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ResponsiveDialog } from "@/components/ui/responsive-dialog"
import { Trans, useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { toast } from "@/lib/toast"
import { HiOutlineExclamation, HiOutlineInformationCircle, HiOutlineSearch } from "react-icons/hi"
import { addBalancingRule, updateBalancingRule } from "@/lib/api/routing"
import type { BalancingRule, Outbound, ReverseTunnelTarget, RoutingRule } from "@/lib/types"

export const STRATEGIES = [
    { value: "leastping", probes: true },
    { value: "random", probes: false },
    { value: "roundrobin", probes: false },
    { value: "leastload", probes: true },
] as const

/** Display name of a balancer strategy; unknown values are shown as-is. */
export function strategyName(value: string): string {
    if (!STRATEGIES.some(s => s.value === value)) return value
    return i18n.t(`routing:strategies.${value}.label`)
}

// Strategies that depend on observatory probe data. The BE auto-emits an
// observatory block when any of these are configured, but users should know
// it adds periodic outbound probes.
const STRATEGY_NEEDS_OBSERVATORY = new Set(["leastping", "leastload"])

const TAG_RE = /^[a-zA-Z0-9_:.-]+$/

type Strategy = BalancingRule["strategy"]

interface FormData {
    tag: string
    strategy: Strategy
    outbound_selectors: string[]
    fallback_tag: string
    enabled: boolean
}

const emptyForm: FormData = {
    tag: "",
    strategy: "random",
    outbound_selectors: [],
    fallback_tag: "",
    enabled: true,
}

/**
 * xray matches balancer selectors by PREFIX, not by exact tag: a selector of
 * "epodonios" also picks up an outbound tagged "epodoniosR". Returns the
 * outbound tags that join the pool without being ticked.
 */
export function expandSelectorPrefixes(selectors: string[], outbounds: Outbound[]): string[] {
    const chosen = new Set(selectors)
    const extra = new Set<string>()
    for (const ob of outbounds) {
        if (chosen.has(ob.tag)) continue
        if (selectors.some(sel => sel !== "" && ob.tag.startsWith(sel))) extra.add(ob.tag)
    }
    return Array.from(extra)
}

/** Lists reverse tunnels as candidates next to the node's outbounds. */
export function withTunnels(outbounds: Outbound[], tunnels: ReverseTunnelTarget[] = []): Outbound[] {
    if (tunnels.length === 0) return outbounds
    return [...outbounds, ...tunnels.map(t => ({ id: -t.id, tag: t.tag, protocol: i18n.t("routing:balancerDialog.reverseTunnel") }) as Outbound)]
}

/** Routing rules that point at this balancer — deleting it while these exist breaks the xray config. */
export function rulesUsingBalancer(tag: string, rules: RoutingRule[]): RoutingRule[] {
    if (!tag) return []
    return rules.filter(r => r.balancing_tag === tag)
}

interface BalancingRuleDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    mode: "create" | "edit"
    rule: BalancingRule | null
    nodeId: number
    outbounds: Outbound[]
    /** Reverse tunnels portalled on this node; they can join the pool or catch its fallback. */
    tunnels?: ReverseTunnelTarget[]
    existingBalancers: BalancingRule[]
    routingRules?: RoutingRule[]
    /** Fired after a successful save with the balancer's tag — parent refreshes and may select it. */
    onSaved: (tag: string) => void
    /** Nested inside the routing-rule dialog: only the fields needed to make a working balancer. */
    compact?: boolean
}

export function BalancingRuleDialog({
    open,
    onOpenChange,
    mode,
    rule,
    nodeId,
    outbounds: nodeOutbounds,
    tunnels,
    existingBalancers,
    routingRules = [],
    onSaved,
    compact = false,
}: BalancingRuleDialogProps) {
    const { t } = useTranslation("routing")
    const outbounds = useMemo(() => withTunnels(nodeOutbounds, tunnels), [nodeOutbounds, tunnels])
    const [form, setForm] = useState<FormData>(emptyForm)
    const [saving, setSaving] = useState(false)
    const [filter, setFilter] = useState("")

    useEffect(() => {
        if (!open) return
        setFilter("")
        if (mode === "edit" && rule) {
            setForm({
                tag: rule.tag,
                strategy: rule.strategy,
                outbound_selectors: [...rule.outbound_selectors],
                fallback_tag: rule.fallback_tag,
                enabled: rule.enabled,
            })
        } else {
            setForm(emptyForm)
        }
    }, [open, mode, rule])

    const toggleSelector = (tag: string) => {
        setForm(prev => {
            const selected = new Set(prev.outbound_selectors)
            if (selected.has(tag)) selected.delete(tag)
            else selected.add(tag)
            return { ...prev, outbound_selectors: Array.from(selected) }
        })
    }

    const visibleOutbounds = useMemo(() => {
        const q = filter.trim().toLowerCase()
        if (!q) return outbounds
        return outbounds.filter(o => o.tag.toLowerCase().includes(q) || o.protocol.toLowerCase().includes(q))
    }, [outbounds, filter])

    const prefixExtras = useMemo(
        () => expandSelectorPrefixes(form.outbound_selectors, outbounds),
        [form.outbound_selectors, outbounds],
    )
    const effectiveCount = outbounds.filter(ob =>
        form.outbound_selectors.some(selector => selector !== "" && ob.tag.startsWith(selector)),
    ).length

    const usedBy = useMemo(
        () => (mode === "edit" && rule ? rulesUsingBalancer(rule.tag, routingRules) : []),
        [mode, rule, routingRules],
    )

    const invalidReason = (() => {
        const tag = form.tag.trim()
        if (!tag) return t("balancerDialog.invalidNoTag")
        if (!TAG_RE.test(tag)) return t("balancerDialog.invalidTagChars")
        if (form.outbound_selectors.length === 0) return t("balancerDialog.invalidNoOutbound")
        return null
    })()

    const handleSave = async () => {
        const tag = form.tag.trim()
        if (invalidReason) {
            toast.error(invalidReason)
            return
        }
        // Per-node uniqueness — BE enforces too, but block early.
        const conflict = existingBalancers.some(r =>
            r.tag === tag && (mode === "create" || r.id !== rule?.id)
        )
        if (conflict) {
            toast.error(t("balancerDialog.tagExists", { tag }))
            return
        }
        const fallback = form.fallback_tag.trim()
        if (fallback && !outbounds.some(o => o.tag === fallback)) {
            toast.error(t("balancerDialog.fallbackMissing", { tag: fallback }))
            return
        }
        setSaving(true)
        try {
            const payload = {
                tag,
                strategy: form.strategy,
                outbound_selectors: form.outbound_selectors,
                fallback_tag: fallback,
                enabled: form.enabled,
            }
            if (mode === "create") {
                const res = await addBalancingRule(nodeId, payload)
                if (!res.success) throw new Error(res.error || t("balancerDialog.addFailed"))
                toast.success(t("balancerDialog.created"))
            } else {
                const res = await updateBalancingRule(rule!.id, payload)
                if (!res.success) throw new Error(res.error || t("balancerDialog.updateFailed"))
                toast.success(t("balancerDialog.updated"))
            }
            onOpenChange(false)
            onSaved(tag)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("balancerDialog.operationFailed"))
        } finally {
            setSaving(false)
        }
    }

    const strategyProbes = STRATEGY_NEEDS_OBSERVATORY.has(form.strategy)
    const randomWithFallback = form.strategy === "random" && form.fallback_tag.trim() !== ""

    return (
        <ResponsiveDialog
            open={open}
            onOpenChange={onOpenChange}
            title={mode === "create" ? (compact ? t("balancerDialog.titleNew") : t("balancerDialog.titleAdd")) : t("balancerDialog.titleEdit")}
            description={
                compact
                    ? t("balancerDialog.descCompact")
                    : t("balancerDialog.desc")
            }
            onSave={handleSave}
            saveLabel={saving ? t("common.saving") : mode === "create" ? (compact ? t("balancerDialog.createAndUse") : t("balancerDialog.titleAdd")) : t("common.saveChanges")}
            saveDisabled={saving || Boolean(invalidReason)}
            className="max-w-xl"
            footerNote={
                invalidReason ? (
                    <span className="text-amber-400">{invalidReason}</span>
                ) : compact ? (
                    t("balancerDialog.returnsToRule")
                ) : (
                    <>
                        {t("common.outboundCount", { count: effectiveCount })}
                        {prefixExtras.length > 0 && t("balancerDialog.afterPrefixExpansion")} ·{" "}
                        {strategyName(form.strategy).toLowerCase()}
                        {form.fallback_tag && <> · {t("balancerDialog.fallbackShort")} <span className="font-mono break-all" dir="ltr">{form.fallback_tag}</span></>}
                    </>
                )
            }
        >
            {/* ═══ Identity ═══ */}
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 sm:items-start">
                <div className="space-y-2">
                    <Label htmlFor="bal-tag">{t("balancerDialog.tag")} <span className="text-red-400">*</span></Label>
                    <Input
                        id="bal-tag"
                        className="font-mono"
                        placeholder="eu-pool"
                        value={form.tag}
                        onChange={e => setForm(prev => ({ ...prev, tag: e.target.value }))}
                    />
                    <p className="text-[12px] text-muted-foreground">
                        {usedBy.length > 0
                            ? t("balancerDialog.renameDetaches", { count: usedBy.length })
                            : t("balancerDialog.tagHint")}
                    </p>
                </div>
                {!compact && (
                    <div className="space-y-2">
                        <Label htmlFor="bal-enabled">{t("balancerDialog.isActive")}</Label>
                        <div className="flex items-center gap-3 h-9">
                            <Switch
                                id="bal-enabled"
                                checked={form.enabled}
                                onCheckedChange={v => setForm(prev => ({ ...prev, enabled: v }))}
                            />
                            <span className="text-sm">{form.enabled ? t("common.enabled") : t("common.disabled")}</span>
                        </div>
                    </div>
                )}
            </div>

            {/* ═══ Strategy ═══ */}
            <div className="space-y-3">
                <SectionLabel>{t("balancerDialog.strategy")}</SectionLabel>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {STRATEGIES.map(s => {
                        const active = form.strategy === s.value
                        return (
                            <button
                                key={s.value}
                                type="button"
                                onClick={() => setForm(prev => ({ ...prev, strategy: s.value as Strategy }))}
                                className={`text-start rounded-lg border p-3 transition-colors ${active
                                    ? "border-primary/45 bg-white/[0.05]"
                                    : "border-white/10 bg-white/[0.012] hover:bg-white/[0.03]"
                                    }`}
                            >
                                <div className="flex items-center gap-2">
                                    <span className={`w-3.5 h-3.5 rounded-full border shrink-0 ${active ? "border-primary bg-primary" : "border-white/25"}`} />
                                    <span className="text-[14px] font-semibold">{t(`strategies.${s.value}.label`)}</span>
                                    {s.probes && (
                                        <Badge variant="outline" className="ms-auto text-[10px] uppercase tracking-wide text-amber-300 border-amber-500/35">
                                            {t("balancerDialog.probes")}
                                        </Badge>
                                    )}
                                </div>
                                <p className="text-[12px] text-muted-foreground mt-1 ms-[22px] leading-snug">{t(`strategies.${s.value}.description`)}</p>
                            </button>
                        )
                    })}
                </div>
                {(strategyProbes || randomWithFallback) && (
                    <Notice tone="info">
                        {strategyProbes ? (
                            <Trans
                                t={t}
                                i18nKey="balancerDialog.probesNotice"
                                components={{ mono: <span className="font-mono" />, url: <span className="font-mono" dir="ltr" /> }}
                            />
                        ) : (
                            <>{t("balancerDialog.randomFallbackNotice")}</>
                        )}
                    </Notice>
                )}
            </div>

            {/* ═══ Outbounds ═══ */}
            <div className="space-y-3">
                <SectionLabel
                    right={t("balancerDialog.matchedOf", { count: effectiveCount, total: outbounds.length })}
                >
                    {t("balancerDialog.outbounds")}
                </SectionLabel>
                <div className="rounded-lg border border-white/10 overflow-hidden">
                    {outbounds.length > 6 && (
                        <div className="flex items-center gap-2 px-2 py-2 border-b border-white/[0.06] bg-white/[0.02]">
                            <HiOutlineSearch className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            <input
                                value={filter}
                                onChange={e => setFilter(e.target.value)}
                                placeholder={t("balancerDialog.filterPlaceholder")}
                                className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                            />
                            <Button variant="ghost" size="sm" className="h-7 text-xs"
                                onClick={() => setForm(prev => ({ ...prev, outbound_selectors: outbounds.map(o => o.tag) }))}>
                                {t("balancerDialog.all")}
                            </Button>
                            <Button variant="ghost" size="sm" className="h-7 text-xs"
                                onClick={() => setForm(prev => ({ ...prev, outbound_selectors: [] }))}>
                                {t("balancerDialog.none")}
                            </Button>
                        </div>
                    )}
                    <div className="max-h-64 overflow-y-auto overflow-x-hidden">
                        {visibleOutbounds.length === 0 ? (
                            <p className="text-xs text-muted-foreground text-center py-4">
                                {outbounds.length === 0 ? t("balancerDialog.noOutbounds") : t("balancerDialog.noFilterMatch")}
                            </p>
                        ) : (
                            visibleOutbounds.map(ob => {
                                const checked = form.outbound_selectors.includes(ob.tag)
                                const viaPrefix = !checked && prefixExtras.includes(ob.tag)
                                return (
                                    <button
                                        key={ob.id}
                                        type="button"
                                        onClick={() => toggleSelector(ob.tag)}
                                        className="w-full min-w-0 flex items-center gap-3 px-3 py-2 border-b border-white/[0.06] last:border-b-0 hover:bg-white/[0.03] text-start"
                                    >
                                        <span className={`w-4 h-4 rounded border shrink-0 flex items-center justify-center text-[11px] font-bold ${checked ? "bg-primary border-primary text-primary-foreground" : "border-white/25"}`}>
                                            {checked ? "✓" : ""}
                                        </span>
                                        <span className="min-w-0 flex-1 truncate font-mono text-[14px]" title={ob.tag}>{ob.tag}</span>
                                        <Badge variant="outline" className="shrink-0 text-[11px]">{ob.protocol}</Badge>
                                        {viaPrefix && (
                                            <span className="w-14 shrink-0 text-[11px] text-muted-foreground leading-tight">{t("balancerDialog.matchedByPrefix")}</span>
                                        )}
                                    </button>
                                )
                            })
                        )}
                    </div>
                </div>
            </div>

            {/* ═══ Fallback ═══ */}
            {!compact && (
                <div className="space-y-2">
                    <SectionLabel>{t("balancerDialog.fallback")}</SectionLabel>
                    <Select
                        value={form.fallback_tag === "" ? "__none" : form.fallback_tag}
                        onValueChange={v => setForm(prev => ({ ...prev, fallback_tag: v === "__none" ? "" : v }))}
                    >
                        <SelectTrigger id="bal-fallback" className="w-full min-w-0 [&_[data-slot=select-value]]:min-w-0">
                            <SelectValue placeholder={t("balancerDialog.none")} />
                        </SelectTrigger>
                        <SelectContent position="popper" className="w-[var(--radix-select-trigger-width)]">
                            <SelectItem value="__none">{t("balancerDialog.none")}</SelectItem>
                            {outbounds.map(ob => (
                                <SelectItem key={ob.id} value={ob.tag} className="[&>span:last-child]:min-w-0">
                                    <span className="truncate font-mono" title={ob.tag}>{ob.tag}</span>
                                    <span className="shrink-0 text-muted-foreground"> ({ob.protocol})</span>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <p className="text-[12px] text-muted-foreground leading-snug">
                        {t("balancerDialog.fallbackHint")}
                    </p>
                </div>
            )}

            {/* ═══ Used by ═══ */}
            {!compact && mode === "edit" && (
                <div className="space-y-2">
                    <SectionLabel right={t("balancerDialog.routingRuleCount", { count: usedBy.length })}>
                        {t("balancerDialog.usedBy")}
                    </SectionLabel>
                    {usedBy.length === 0 ? (
                        <p className="text-[12px] text-muted-foreground">
                            {t("balancerDialog.unused")}
                        </p>
                    ) : (
                        <>
                            <div className="flex flex-wrap gap-1.5">
                                {usedBy.map(r => (
                                    <Badge key={r.id} variant="secondary" className="font-mono text-[12px]">{r.rule_tag}</Badge>
                                ))}
                            </div>
                            <Notice tone="danger">
                                {t("balancerDialog.deleteWarning")}
                            </Notice>
                        </>
                    )}
                </div>
            )}
        </ResponsiveDialog>
    )
}

function SectionLabel({ children, right }: { children: React.ReactNode; right?: string }) {
    return (
        <div className="flex items-center gap-2">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-muted-foreground/70 font-medium">{children}</span>
            {right && <span className="text-[12px] text-muted-foreground">{right}</span>}
            <span className="flex-1 h-px bg-white/[0.06]" />
        </div>
    )
}

function Notice({ tone, children }: { tone: "info" | "warn" | "danger"; children: React.ReactNode }) {
    const styles = {
        info: "border-blue-500/28 bg-blue-500/[0.07] text-blue-200",
        warn: "border-amber-500/30 bg-amber-500/[0.07] text-amber-200",
        danger: "border-red-500/30 bg-red-500/[0.07] text-red-200",
    }[tone]
    const Icon = tone === "info" ? HiOutlineInformationCircle : HiOutlineExclamation
    return (
        <div className={`flex gap-2 items-start rounded-lg border px-3 py-2 text-[13px] leading-relaxed ${styles}`}>
            <Icon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0 break-words">{children}</div>
        </div>
    )
}
