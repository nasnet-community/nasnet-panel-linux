import { useEffect, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { Bell, Send, Settings2, Info } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { formatRelativeTime } from "@/lib/utils"
import {
    useAlertRules,
    useSetAlertRuleEnabled,
    useSetAlertRuleThreshold,
    useTestAlertRule,
} from "@/lib/queries"
import type { AlertRule, AlertThreshold } from "@/lib/api/alerts"

// ruleTypeMeta centralises per-type display text so the RuleRow and
// threshold modal stay consistent. Adjust here when adding new rule
// types in the backend.
export const RULE_TYPE_META: Record<string, { label: (t: TFunction<"logs">) => string; summary: (th: AlertThreshold, t: TFunction<"logs">) => string; fields: ("value" | "count" | "window_sec" | "duration_sec")[] }> = {
    node_offline: {
        label: (t) => t("alerts.ruleTypes.nodeOffline.label"),
        summary: (_th, t) => t("alerts.ruleTypes.nodeOffline.summary"),
        fields: [],
    },
    node_crash_loop: {
        label: (t) => t("alerts.ruleTypes.crashLoop.label"),
        summary: (th, t) => t("alerts.ruleTypes.crashLoop.summary", { count: th.count ?? 5, window: th.window_sec ?? 300 }),
        fields: ["count", "window_sec"],
    },
    high_cpu: {
        label: (t) => t("alerts.ruleTypes.highCpu.label"),
        summary: (th, t) => t("alerts.ruleTypes.highCpu.summary", { value: th.value ?? 90, duration: th.duration_sec ?? 300 }),
        fields: ["value", "duration_sec"],
    },
    high_disk: {
        label: (t) => t("alerts.ruleTypes.highDisk.label"),
        summary: (th, t) => t("alerts.ruleTypes.highDisk.summary", { value: th.value ?? 90 }),
        fields: ["value", "duration_sec"],
    },
    reverse_tunnel_down: {
        label: (t) => t("alerts.ruleTypes.reverseTunnelDown.label"),
        summary: (th, t) => t("alerts.ruleTypes.reverseTunnelDown.summary", { duration: th.duration_sec ?? 180 }),
        fields: ["duration_sec"],
    },
}

/** The alert rules: what fires an alert, each with a switch, its threshold and a test button. */
export function AlertRulesCard() {
    const { data: rules, isLoading: rulesLoading } = useAlertRules()
    const [editing, setEditing] = useState<AlertRule | null>(null)
    const { t } = useTranslation("logs")
    return (
        <>
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Bell className="w-4 h-4" /> {t("alerts.rules.title")}
                    </CardTitle>
                    <CardDescription>
                        {t("alerts.rules.description")}
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    {rulesLoading ? (
                        [1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 w-full" />)
                    ) : rules && rules.length > 0 ? (
                        rules.map((rule) => (
                            <RuleRow key={rule.id} rule={rule} onEdit={() => setEditing(rule)} />
                        ))
                    ) : (
                        <EmptyRules />
                    )}
                </CardContent>
            </Card>
            <ThresholdDialog rule={editing} onClose={() => setEditing(null)} />
        </>
    )
}

// ──────────────────── RuleRow ────────────────────

function RuleRow({ rule, onEdit }: { rule: AlertRule; onEdit: () => void }) {
    const toggleMut = useSetAlertRuleEnabled()
    const testMut = useTestAlertRule()
    const { t } = useTranslation("logs")
    const meta = RULE_TYPE_META[rule.rule_type] ?? { label: () => rule.rule_type, summary: () => "", fields: [] }

    return (
        <div className="flex flex-col md:flex-row md:items-center gap-3 border rounded-lg p-4 hover:border-border/80 transition-colors">
            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold">{rule.name}</h3>
                    <Badge variant="outline" className="text-[11px] font-mono">{meta.label(t)}</Badge>
                    {rule.last_fired_at && (
                        <Badge variant="secondary" className="text-[11px]">
                            {t("alerts.rule.lastFired", { time: formatRelativeTime(rule.last_fired_at) })}
                        </Badge>
                    )}
                </div>
                <p className="text-xs text-muted-foreground mt-1">{rule.description || meta.summary(rule.threshold, t)}</p>
                <p className="text-xs text-muted-foreground mt-1 font-mono">
                    {meta.summary(rule.threshold, t)} · {t("alerts.rule.cooldown", { seconds: rule.cooldown_sec })}
                </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
                {meta.fields.length > 0 && (
                    <Button variant="outline" size="sm" onClick={onEdit}>
                        <Settings2 className="w-3.5 h-3.5 me-1.5" /> {t("alerts.rule.threshold")}
                    </Button>
                )}
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => testMut.mutate(rule.id)}
                    disabled={testMut.isPending}
                    title={t("alerts.rule.testTitle")}
                >
                    <Send className="w-3.5 h-3.5 me-1.5" /> {t("alerts.rule.test")}
                </Button>
                <Switch
                    checked={rule.enabled}
                    onCheckedChange={(val) => toggleMut.mutate({ id: rule.id, enabled: val })}
                    aria-label={t("alerts.rule.toggle", { name: rule.name })}
                />
            </div>
        </div>
    )
}

// ──────────────────── Threshold edit dialog ────────────────────

function ThresholdDialog({ rule, onClose }: { rule: AlertRule | null; onClose: () => void }) {
    const mut = useSetAlertRuleThreshold()
    const [draft, setDraft] = useState<AlertThreshold>({})
    const [cooldown, setCooldown] = useState<number>(0)
    const { t } = useTranslation("logs")

    // Reset draft state each time a new rule opens.
    useEffect(() => {
        if (rule) {
            setDraft({ ...rule.threshold })
            setCooldown(rule.cooldown_sec)
        }
    }, [rule])

    if (!rule) return null
    const meta = RULE_TYPE_META[rule.rule_type] ?? { fields: [] as ("value" | "count" | "window_sec" | "duration_sec")[] }

    const save = () => {
        mut.mutate(
            { id: rule.id, threshold: draft, cooldownSec: cooldown },
            { onSuccess: onClose },
        )
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("alerts.threshold.title", { name: rule.name })}</DialogTitle>
                    <DialogDescription>
                        {t("alerts.threshold.description")}
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 py-2">
                    {meta.fields.includes("value") && (
                        <ThresholdField
                            label={t("alerts.threshold.value")}
                            hint={t("alerts.threshold.valueHint")}
                            value={draft.value ?? 0}
                            onChange={(v) => setDraft((d) => ({ ...d, value: v }))}
                            min={0}
                            max={100}
                        />
                    )}
                    {meta.fields.includes("count") && (
                        <ThresholdField
                            label={t("alerts.threshold.count")}
                            hint={t("alerts.threshold.countHint")}
                            value={draft.count ?? 0}
                            onChange={(v) => setDraft((d) => ({ ...d, count: v }))}
                            min={1}
                        />
                    )}
                    {meta.fields.includes("window_sec") && (
                        <ThresholdField
                            label={t("alerts.threshold.window")}
                            hint={t("alerts.threshold.windowHint")}
                            value={draft.window_sec ?? 0}
                            onChange={(v) => setDraft((d) => ({ ...d, window_sec: v }))}
                            min={10}
                        />
                    )}
                    {meta.fields.includes("duration_sec") && (
                        <ThresholdField
                            label={t("alerts.threshold.duration")}
                            hint={t("alerts.threshold.durationHint")}
                            value={draft.duration_sec ?? 0}
                            onChange={(v) => setDraft((d) => ({ ...d, duration_sec: v }))}
                            min={0}
                        />
                    )}

                    <Separator />

                    <ThresholdField
                        label={t("alerts.threshold.cooldown")}
                        hint={t("alerts.threshold.cooldownHint")}
                        value={cooldown}
                        onChange={setCooldown}
                        min={0}
                    />
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={onClose}>{t("alerts.threshold.cancel")}</Button>
                    <Button onClick={save} disabled={mut.isPending}>
                        {mut.isPending ? t("alerts.threshold.saving") : t("alerts.threshold.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function ThresholdField({ label, hint, value, onChange, min, max }: {
    label: string
    hint?: string
    value: number
    onChange: (v: number) => void
    min?: number
    max?: number
}) {
    return (
        <div className="space-y-1.5">
            <Label className="text-sm">{label}</Label>
            <Input
                type="number"
                value={value}
                min={min}
                max={max}
                onChange={(e) => onChange(Number(e.target.value))}
            />
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
    )
}

function EmptyRules() {
    const { t } = useTranslation("logs")
    return (
        <div className="text-center py-8 text-muted-foreground">
            <Info className="w-8 h-8 mx-auto mb-3 opacity-50" />
            <p className="text-sm">{t("alerts.rules.empty")}</p>
        </div>
    )
}
