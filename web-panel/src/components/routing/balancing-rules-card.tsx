import { useState } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { useTranslation } from "react-i18next"
import { toast } from "@/lib/toast"
import { HiOutlinePlus, HiOutlinePencil, HiOutlineTrash } from "react-icons/hi"
import { deleteBalancingRule } from "@/lib/api/routing"
import {
    BalancingRuleDialog,
    strategyName,
    expandSelectorPrefixes,
    rulesUsingBalancer,
} from "@/components/routing/balancing-rule-dialog"
import type { BalancingRule, Outbound, RoutingRule, ReverseTunnelTarget } from "@/lib/types"

type Strategy = BalancingRule["strategy"]

interface BalancingRulesCardProps {
    nodeId: number
    outbounds: Outbound[]
    tunnels?: ReverseTunnelTarget[]
    rules: BalancingRule[]
    routingRules?: RoutingRule[]
    onRulesChanged: () => void
}

export function BalancingRulesCard({ nodeId, outbounds, tunnels, rules, routingRules = [], onRulesChanged }: BalancingRulesCardProps) {
    const { t } = useTranslation("routing")
    const [dialogOpen, setDialogOpen] = useState(false)
    const [dialogMode, setDialogMode] = useState<"create" | "edit">("create")
    const [editing, setEditing] = useState<BalancingRule | null>(null)

    const openCreate = () => {
        setEditing(null)
        setDialogMode("create")
        setDialogOpen(true)
    }

    const openEdit = (rule: BalancingRule) => {
        setEditing(rule)
        setDialogMode("edit")
        setDialogOpen(true)
    }

    const handleDelete = async (rule: BalancingRule) => {
        // A rule left pointing at a deleted balancer makes xray reject the whole
        // config on the next push — the BE does not check this, so block here.
        const used = rulesUsingBalancer(rule.tag, routingRules)
        if (used.length > 0) {
            toast.error(
                t("balancersCard.stillTargeted", { count: used.length, tag: rule.tag, rules: used.map(r => r.rule_tag).join(", ") }),
            )
            return
        }
        if (!confirm(t("balancersCard.confirmDelete", { tag: rule.tag }))) return
        try {
            const res = await deleteBalancingRule(rule.id)
            if (!res.success) throw new Error(res.error || t("balancersCard.deleteFailed"))
            toast.success(t("balancersCard.deleted"))
            onRulesChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("balancersCard.deleteFailedShort"))
        }
    }

    const strategyLabel = (s: Strategy) => strategyName(s)

    const strategyColor = (s: Strategy) => {
        switch (s) {
            case "random": return "bg-blue-500/10 text-blue-400 border-blue-500/30"
            case "leastping": return "bg-green-500/10 text-green-400 border-green-500/30"
            case "roundrobin": return "bg-amber-500/10 text-amber-400 border-amber-500/30"
            case "leastload": return "bg-purple-500/10 text-purple-400 border-purple-500/30"
        }
    }

    return (
        <>
            <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
                    <div>
                        <CardTitle className="text-lg font-semibold">{t("balancersCard.title")}</CardTitle>
                        <p className="text-sm text-muted-foreground mt-0.5">
                            {t("balancersCard.description")}
                        </p>
                    </div>
                    <Button variant="success" size="sm" onClick={openCreate}>
                        <HiOutlinePlus className="w-4 h-4 me-2" />
                        {t("balancersCard.add")}
                    </Button>
                </CardHeader>
                <CardContent>
                    {rules.length === 0 ? (
                        <p className="text-sm text-muted-foreground text-center py-8">
                            {t("balancersCard.empty")}
                        </p>
                    ) : (
                        <div className="space-y-3">
                            {rules.map(rule => {
                                const extras = expandSelectorPrefixes(rule.outbound_selectors, outbounds)
                                // Xray matches selectors by prefix: count the outbounds that
                                // actually match (a pool selector matches only its members).
                                const matched = outbounds.filter(ob =>
                                    rule.outbound_selectors.some(selector => selector !== "" && ob.tag.startsWith(selector)),
                                ).length
                                const used = rulesUsingBalancer(rule.tag, routingRules)
                                return (
                                    <div
                                        key={rule.id}
                                        className="flex items-center gap-3 p-3 rounded-lg border bg-card group"
                                    >
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="font-mono font-semibold text-sm">{rule.tag}</span>
                                                <Badge variant="outline" className={strategyColor(rule.strategy)}>
                                                    {strategyLabel(rule.strategy)}
                                                </Badge>
                                                <Badge variant="secondary" className="text-xs">
                                                    {t("common.outboundCount", { count: matched })}
                                                </Badge>
                                                {extras.length > 0 && (
                                                    <span className="text-[12px] text-amber-300">
                                                        {t("balancersCard.byPrefix", { count: extras.length })}
                                                    </span>
                                                )}
                                                {rule.fallback_tag && (
                                                    <span className="text-xs text-muted-foreground">
                                                        {t("balancersCard.fallback")} <span className="font-mono" dir="ltr">{rule.fallback_tag}</span>
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[12px] text-muted-foreground mt-1">
                                                {used.length === 0 ? (
                                                    t("balancersCard.unused")
                                                ) : (
                                                    <>{t("balancersCard.usedBy")} <span className="font-mono" dir="ltr">{used.map(r => r.rule_tag).join(", ")}</span></>
                                                )}
                                            </p>
                                        </div>
                                        <Badge variant={rule.enabled ? "success" : "secondary"} className="shrink-0">
                                            {rule.enabled ? t("rulesTable.active") : t("common.disabled")}
                                        </Badge>
                                        <div className="flex gap-1 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 transition-opacity">
                                            <Button variant="ghost" size="icon" onClick={() => openEdit(rule)}>
                                                <HiOutlinePencil className="w-4 h-4" />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => handleDelete(rule)}
                                                className="text-red-500 hover:text-red-600 hover:bg-red-100/50"
                                            >
                                                <HiOutlineTrash className="w-4 h-4" />
                                            </Button>
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                </CardContent>
            </Card>

            <BalancingRuleDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                mode={dialogMode}
                rule={editing}
                nodeId={nodeId}
                outbounds={outbounds}
                tunnels={tunnels}
                existingBalancers={rules}
                routingRules={routingRules}
                onSaved={onRulesChanged}
            />
        </>
    )
}
