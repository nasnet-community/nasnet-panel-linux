import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, X } from "lucide-react"
import { toast } from "@/lib/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { useAllCoreInbounds, useNodes } from "@/lib/queries"
import { queryKeys } from "@/lib/queries/keys"
import { coreProtocolMeta, type CoreProtocol } from "@/lib/types/cores"
import { CoreProtocolIcon } from "@/components/cores/core-protocol-badge"
import {
    listSubscriptionCoreAccounts,
    assignSubscriptionToCoreInbound,
    unassignSubscriptionFromCoreInbound,
    type SubscriptionCoreAccount,
} from "@/lib/api/subscriptions"
import { DataTable, type DataTableColumn } from "@nasnet-community/ui"

/**
 * SubscriptionCoreTunnels — assign/unassign SSH and MTProto tunnels to a
 * subscription. Assigning provisions a tunnel user keyed by the subscription's
 * email and reconciles the node, so the tunnel accepts it.
 */
/** The subscription's tunnel users; the tab label reads its count. */
export function useSubscriptionCoreAccounts(subscriptionId: number) {
    return useQuery({
        queryKey: ["core-accounts", "subscription", subscriptionId],
        queryFn: async () => {
            const res = await listSubscriptionCoreAccounts(subscriptionId)
            if (!res.success) throw new Error(res.error || "Failed")
            return res.data?.accounts ?? []
        },
    })
}

export function SubscriptionCoreTunnels({ subscriptionId }: { subscriptionId: number }) {
    const { t } = useTranslation("subscriptions")
    const qc = useQueryClient()
    const confirm = useConfirm()
    const [busy, setBusy] = useState<number | null>(null)

    const queryKey = ["core-accounts", "subscription", subscriptionId]
    const { data: accounts = [], isLoading } = useSubscriptionCoreAccounts(subscriptionId)
    const { data: allCore = [] } = useAllCoreInbounds()
    const { data: nodes = [] } = useNodes()
    const nodeName = useMemo(() => new Map(nodes.map((n) => [n.id, n.name])), [nodes])

    const assignedIds = useMemo(() => new Set(accounts.map((a) => a.core_inbound_id)), [accounts])
    const available = useMemo(
        () => allCore.filter((ci) => !assignedIds.has(ci.id) && !ci.is_disabled),
        [allCore, assignedIds],
    )

    // The tunnel lists count each inbound's users, so they change too.
    const refetch = () => {
        qc.invalidateQueries({ queryKey })
        qc.invalidateQueries({ queryKey: queryKeys.cores })
    }

    const assign = async (coreInboundId: number) => {
        setBusy(coreInboundId)
        try {
            const res = await assignSubscriptionToCoreInbound(subscriptionId, coreInboundId)
            if (res.success) {
                toast.success(t("tunnels.assigned"))
                refetch()
            } else {
                toast.error(res.error || t("tunnels.assignFailed"))
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("tunnels.assignFailed"))
        } finally {
            setBusy(null)
        }
    }

    const unassign = async (coreInboundId: number, label: string) => {
        const ok = await confirm({
            title: t("tunnels.removeTitle"),
            description: t("tunnels.removeDescription", { label }),
            confirmLabel: t("tunnels.remove"),
            variant: "destructive",
        })
        if (!ok) return
        setBusy(coreInboundId)
        try {
            const res = await unassignSubscriptionFromCoreInbound(subscriptionId, coreInboundId)
            if (res.success) {
                toast.success(t("tunnels.removed"))
                refetch()
            } else {
                toast.error(res.error || t("tunnels.removeFailed"))
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("tunnels.removeFailed"))
        } finally {
            setBusy(null)
        }
    }

    const columns: DataTableColumn<SubscriptionCoreAccount>[] = [
        {
            key: "protocol", header: t("tunnels.colProtocol"), sortValue: (a) => safeMeta(a.protocol)?.label ?? a.protocol,
            cell: (a) => (
                <span className="inline-flex items-center gap-2">
                    <CoreProtocolIcon protocol={a.protocol as CoreProtocol} />
                    <span className="font-medium">{safeMeta(a.protocol)?.label ?? a.protocol}</span>
                </span>
            ),
        },
        { key: "port", header: t("tunnels.colPort"), sortValue: (a) => a.port, cell: (a) => <span className="font-mono text-xs">:{a.port}</span> },
        {
            key: "node", header: t("tunnels.colNode"), sortValue: (a) => nodeName.get(a.node_id) ?? "",
            cell: (a) => <span className="text-muted-foreground">{nodeName.get(a.node_id) ?? t("tunnels.nodeFallback", { id: a.node_id })}</span>,
        },
        {
            key: "status", header: t("tunnels.colStatus"), sortValue: (a) => (a.enabled ? 0 : 1),
            cell: (a) => a.enabled
                ? <Badge variant="success" className="text-[11px]">{t("tunnels.enabled")}</Badge>
                : <Badge variant="warning" className="text-[11px]">{t("tunnels.disabled")}</Badge>,
        },
        {
            key: "actions", header: <span className="sr-only">{t("tunnels.colActions")}</span>, align: "end", width: "48px",
            cell: (a) => {
                const label = `${safeMeta(a.protocol)?.label ?? a.protocol} :${a.port}`
                return (
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        disabled={busy === a.core_inbound_id}
                        onClick={() => unassign(a.core_inbound_id, label)}
                        aria-label={t("tunnels.removeAria", { label })}
                    >
                        {busy === a.core_inbound_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
                    </Button>
                )
            },
        },
    ]

    return (
        <div className="space-y-3">
            {available.length > 0 && (
                <div className="flex justify-end">
                                <Select
                                    value=""
                                    onValueChange={(v) => assign(Number(v))}
                                    disabled={busy !== null}
                                >
                                    <SelectTrigger className="h-8 w-[200px] text-xs">
                                        <SelectValue placeholder={t("tunnels.assignPlaceholder")} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {available.map((ci) => {
                                            const meta = safeMeta(ci.protocol)
                                            return (
                                                <SelectItem key={ci.id} value={String(ci.id)}>
                                                    {(meta?.label ?? ci.protocol)} · :{ci.port} ·{" "}
                                                    {nodeName.get(ci.node_id) ?? t("tunnels.nodeFallback", { id: ci.node_id })}
                                                </SelectItem>
                                            )
                                        })}
                                    </SelectContent>
                                </Select>
                </div>
            )}
            <DataTable
                columns={columns}
                rows={accounts}
                rowKey={(a) => String(a.core_user_id)}
                defaultSort={{ key: "protocol", direction: "asc" }}
                loading={isLoading}
                loadingRows={2}
                empty={t("tunnels.none")}
            />
        </div>
    )
}

function safeMeta(protocol: string) {
    try {
        return coreProtocolMeta(protocol as CoreProtocol)
    } catch {
        return undefined
    }
}
