import { useState } from "react"
import { toast } from "@/lib/toast"
import { Trans, useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { Settings2, ShieldAlert, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetFooter,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { ClassificationLadder } from "@/components/network/classification-ladder"
import { LanDevices } from "@/components/network/lan-devices"
import { useLAN, useUpdateLAN } from "@/lib/queries/use-network"
import { verdictsFromError } from "@/lib/api/network"
import { isDomesticSlot } from "@/lib/network-labels"
import type { LANConfig, NetworkState, Verdict } from "@/lib/types/network"

interface Props {
    state: NetworkState | undefined
    /** A change is already armed, so a second one must wait for it. */
    armed: boolean
    onApplied: () => void
}

type Draft = Pick<
    LANConfig,
    "enabled" | "cidr" | "dhcp_range_low" | "dhcp_range_high" | "lease_hours" | "input_firewall"
>

// The domestic side is a failover chain and the foreign side a pool, so the
// two sentences differ on purpose.
export function uplinkLabel(state: NetworkState | undefined, want: "domestic" | "secondary"): string {
    const all = state?.uplinks ?? []
    const matches =
        want === "domestic"
            ? all.filter((x) => isDomesticSlot(x.slot))
            : all.filter((x) => x.slot.startsWith("secondary"))
    // The API lists uplinks by interface name, but slot order is failover order.
    matches.sort((a, b) => a.slot.localeCompare(b.slot))
    const u = matches[0]
    if (!u) return want === "domestic" ? i18n.t("router:lan.uplink.domestic") : i18n.t("router:lan.uplink.secondary")
    const name = u.label || u.if_name
    if (matches.length === 1) return name
    if (want === "secondary") return i18n.t("router:lan.uplink.andMore", { name, count: matches.length - 1 })
    if (matches.length === 2) {
        const backup = matches[1]
        return i18n.t("router:lan.uplink.orBackup", { name, backup: backup.label || backup.if_name })
    }
    return i18n.t("router:lan.uplink.orBackups", { name, count: matches.length - 1 })
}

export function LanTab({ state, armed, onApplied }: Props) {
    const { t } = useTranslation("router")
    const lan = useLAN()
    const save = useUpdateLAN()
    const confirm = useConfirm()

    // null means untouched: the server stays the truth until an edit.
    const [edited, setEdited] = useState<Draft | null>(null)
    const [verdicts, setVerdicts] = useState<Verdict[]>([])
    const [settingsOpen, setSettingsOpen] = useState(false)

    if (lan.isError) {
        return (
            <Alert variant="warning">
                <TriangleAlert className="h-4 w-4" />
                <AlertDescription>
                    {t("lan.readError")} {lan.error?.message}
                </AlertDescription>
            </Alert>
        )
    }
    if (lan.isLoading || !lan.data) {
        return <Skeleton className="h-96 w-full" />
    }

    const stored = lan.data
    const draft: Draft = edited ?? {
        enabled: stored.enabled,
        cidr: stored.cidr,
        dhcp_range_low: stored.dhcp_range_low,
        dhcp_range_high: stored.dhcp_range_high,
        lease_hours: stored.lease_hours,
        input_firewall: stored.input_firewall,
    }
    const dirty =
        draft.enabled !== stored.enabled ||
        draft.cidr !== stored.cidr ||
        draft.dhcp_range_low !== stored.dhcp_range_low ||
        draft.dhcp_range_high !== stored.dhcp_range_high ||
        draft.lease_hours !== stored.lease_hours ||
        draft.input_firewall !== stored.input_firewall

    const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
        setEdited({ ...draft, [key]: value })

    function discard() {
        setEdited(null)
        setVerdicts([])
    }

    async function apply() {
        setVerdicts([])
        // The one change here that can cut the operator off.
        if (draft.input_firewall && !stored.input_firewall) {
            const ok = await confirm({
                title: t("lan.firewall.label"),
                description: t("lan.firewall.confirmDescription"),
                confirmLabel: t("lan.firewall.confirmLabel"),
                variant: "warning",
                typeToConfirm: "CONFIRM",
                icon: <ShieldAlert className="h-5 w-5" />,
            })
            if (!ok) return
        }

        try {
            await save.mutateAsync(draft)
            setEdited(null)
            setSettingsOpen(false)
            toast.success(t("lan.applied"))
            onApplied()
        } catch (err) {
            const vs = verdictsFromError(err)
            setVerdicts(vs)
            if (vs.length === 0) {
                toast.error(err instanceof Error ? err.message : t("lan.applyFailed"))
            }
        }
    }

    const domestic = uplinkLabel(state, "domestic")
    const foreign = uplinkLabel(state, "secondary")

    const fields = (
        <>
            {!stored.resolver_ready && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        <Trans
                            t={t}
                            i18nKey="lan.noDnsmasq"
                            components={{ code: <code dir="ltr" /> }}
                        />
                    </AlertDescription>
                </Alert>
            )}

            {/* Installed but down is a different problem with a different fix, and
                one process serves both, so DHCP is gone too. */}
            {stored.resolver_ready && !stored.resolver_running && draft.enabled && (
                <Alert variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        <Trans
                            t={t}
                            i18nKey="lan.dnsmasqDown"
                            components={{ code: <code dir="ltr" /> }}
                        />
                    </AlertDescription>
                </Alert>
            )}

            <div className="border-border-subtle flex items-center justify-between rounded-lg border p-3">
                <div className="pe-4">
                    <Label htmlFor="lan-enabled" className="text-sm font-medium">
                        {t("lan.serve")}
                    </Label>
                    <p className="text-text-secondary mt-0.5 text-xs">
                        {t("lan.serveHint")}
                    </p>
                </div>
                <Switch
                    id="lan-enabled"
                    checked={draft.enabled}
                    onCheckedChange={(v) => set("enabled", v)}
                />
            </div>

            <fieldset disabled={!draft.enabled} className="space-y-4 disabled:opacity-50">
                <div className="space-y-1.5">
                    <Label htmlFor="lan-cidr">{t("lan.cidr")}</Label>
                    <Input
                        id="lan-cidr"
                        dir="ltr"
                        className="font-mono"
                        value={draft.cidr}
                        onChange={(e) => set("cidr", e.target.value)}
                        placeholder="10.77.0.1/24"
                    />
                    <p className="text-text-tertiary text-xs">
                        {t("lan.cidrHint")}
                    </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                        <Label htmlFor="lan-low">{t("lan.rangeLow")}</Label>
                        <Input
                            id="lan-low"
                            dir="ltr"
                            className="font-mono"
                            value={draft.dhcp_range_low}
                            onChange={(e) => set("dhcp_range_low", e.target.value)}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="lan-high">{t("lan.rangeHigh")}</Label>
                        <Input
                            id="lan-high"
                            dir="ltr"
                            className="font-mono"
                            value={draft.dhcp_range_high}
                            onChange={(e) => set("dhcp_range_high", e.target.value)}
                        />
                    </div>
                </div>
                <p className="text-text-tertiary -mt-2 text-xs">
                    {t("lan.rangeHint")}
                </p>

                <div className="space-y-1.5 sm:max-w-[12rem]">
                    <Label htmlFor="lan-lease">{t("lan.lease")}</Label>
                    <Input
                        id="lan-lease"
                        type="number"
                        min={1}
                        className="font-mono tabular-nums"
                        value={draft.lease_hours}
                        onChange={(e) => set("lease_hours", Number(e.target.value))}
                    />
                </div>
            </fieldset>

            <div className="border-status-warning/40 bg-status-warning/[0.05] rounded-lg border p-3">
                <div className="flex items-center justify-between">
                    <div className="pe-4">
                        <Label htmlFor="lan-fw" className="text-sm font-medium">
                            {t("lan.firewall.label")}
                        </Label>
                        <p className="text-text-secondary mt-0.5 text-xs">
                            {t("lan.firewall.hint", { domestic })}
                        </p>
                    </div>
                    <Switch
                        id="lan-fw"
                        checked={draft.input_firewall}
                        onCheckedChange={(v) => set("input_firewall", v)}
                    />
                </div>
                {draft.input_firewall && !stored.input_firewall && (
                    <p className="text-status-warning mt-2 text-xs">
                        {t("lan.firewall.warning", { seconds: 90 })}
                    </p>
                )}
            </div>

            {verdicts.map((v) => (
                <Alert key={v.rule + v.message} variant="warning">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>
                        <span className="text-text-tertiary font-mono text-xs">{v.rule}</span>{" "}
                        {v.message}
                    </AlertDescription>
                </Alert>
            ))}
        </>
    )

    // No gray dead button: the apply control exists only once there is
    // something to apply.
    const applyRow = dirty ? (
        <div className="flex items-center gap-3">
            <Button
                onClick={apply}
                disabled={save.isPending || armed || (draft.enabled && !stored.resolver_ready)}
            >
                {save.isPending ? t("lan.applying") : t("lan.reviewApply")}
            </Button>
            {!armed && (
                <span className="text-text-tertiary text-xs">
                    {t("lan.revertsHint", { seconds: 90 })}
                </span>
            )}
            {armed && (
                <span className="text-text-tertiary text-xs">
                    {t("lan.settleFirst")}
                </span>
            )}
        </div>
    ) : (
        <p className="text-text-tertiary text-xs">{t("lan.nothingToApply")}</p>
    )

    // First run: the LAN is off, so setup is the page's whole job.
    if (!stored.enabled) {
        return (
            <div className="grid gap-4 lg:grid-cols-5">
                <Card className="lg:col-span-3">
                    <CardHeader>
                        <CardTitle>{t("lan.title")}</CardTitle>
                        <CardDescription>
                            {t("lan.setupDescription")}
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-5">
                        {fields}
                        {applyRow}
                    </CardContent>
                </Card>

                <Card className="lg:col-span-2">
                    <CardHeader>
                        <CardTitle>{t("lan.sortedTitle")}</CardTitle>
                        <CardDescription>
                            {t("lan.sortedDescription")}
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <ClassificationLadder
                            geoipPrefixes={stored.geoip_prefixes}
                            domainLayer={stored.domain_layer}
                            rangesFetchedAt={stored.ranges_fetched_at ?? null}
                            lanCidr={draft.cidr}
                            domesticLabel={domestic}
                            foreignLabel={foreign}
                        />
                    </CardContent>
                </Card>
            </div>
        )
    }

    // Serving: what's connected is the daily read, so it comes first. The
    // write-once settings live behind the sheet.
    return (
        <div className="space-y-4">
            <LanDevices
                lanEnabled={stored.enabled}
                action={
                    <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
                        <Settings2 className="me-1.5 h-3.5 w-3.5" />
                        {t("lan.settings")}
                    </Button>
                }
            />

            <Sheet
                open={settingsOpen}
                onOpenChange={(o) => {
                    setSettingsOpen(o)
                    if (!o) discard()
                }}
            >
                <SheetContent className="overflow-y-auto sm:max-w-lg">
                    <SheetHeader className="pb-0">
                        <SheetTitle>{t("lan.settingsTitle")}</SheetTitle>
                        <SheetDescription>
                            {t("lan.settingsDescription")}
                        </SheetDescription>
                    </SheetHeader>
                    <div className="space-y-5 px-4">{fields}</div>
                    <SheetFooter>{applyRow}</SheetFooter>
                </SheetContent>
            </Sheet>
        </div>
    )
}
