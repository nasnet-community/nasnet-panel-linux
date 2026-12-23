import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { dateLocale } from "@/i18n/format"
import {
    Globe,
    Plus,
    Copy,
    Check,
    Loader2,
    X,
    Wifi,
} from "lucide-react"
import { format } from "date-fns"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import type { Subscription, SubscriptionIP } from "@/lib/types"
import type { Account } from "@/lib/api/accounts"
import { getAccountLink } from "@/lib/api/accounts"
import { bulkManageInbounds } from "@/lib/api/subscriptions"
import { useQueryClient } from "@tanstack/react-query"
import { SectionHeader } from "./section-header"
import { SubscriptionCoreTunnels, useSubscriptionCoreAccounts } from "../subscription-core-tunnels"
import { DataTable, Tabs, TabsContent, TabsList, TabsTrigger, type DataTableColumn } from "@nasnet-community/ui"

interface AccessSectionProps {
    subscription: Subscription
    accounts: Account[]
    accountsLoading: boolean
    ips: SubscriptionIP[]
    ipsLoading: boolean
    onAssignInbound: () => void
    /** Panel password setting, shown in its own tab. */
    security?: ReactNode
}

export function AccessSection({
    subscription,
    accounts,
    accountsLoading,
    ips,
    ipsLoading,
    onAssignInbound,
    security,
}: AccessSectionProps) {
    const { t } = useTranslation("subscriptions")
    const queryClient = useQueryClient()
    const [copyingLinkForAccount, setCopyingLinkForAccount] = useState<number | null>(null)
    const [deletingAccountId, setDeletingAccountId] = useState<number | null>(null)
    const [copiedLinkAccount, setCopiedLinkAccount] = useState<number | null>(null)

    const handleCopyLink = async (accountId: number) => {
        setCopyingLinkForAccount(accountId)
        try {
            const res = await getAccountLink(accountId)
            if (res.success && res.data?.link) {
                if (!(await copyToClipboard(res.data.link))) return void toast.error(t("common:copy.failed"))
                setCopiedLinkAccount(accountId)
                toast.success(t("access.accountLinkCopied"))
                setTimeout(() => setCopiedLinkAccount(null), 1500)
            } else {
                toast.error(t("access.noLink"))
            }
        } catch {
            toast.error(t("access.getLinkFailed"))
        } finally {
            setCopyingLinkForAccount(null)
        }
    }

    const handleRemoveInbound = async (account: Account) => {
        if (!subscription.id || !account.inbound_id) return
        setDeletingAccountId(account.id)
        try {
            const res = await bulkManageInbounds({
                subscription_ids: [subscription.id],
                add_inbound_ids: [],
                remove_inbound_ids: [account.inbound_id],
            })
            if (res.success) {
                toast.success(t("access.removed", { name: account.inbound?.tag || t("access.inbound") }))
                queryClient.setQueryData(
                    ["accounts", "subscription", subscription.id],
                    (old: Account[] | undefined) => old?.filter((a) => a.id !== account.id) ?? [],
                )
                queryClient.invalidateQueries({ queryKey: ["accounts", "subscription", subscription.id] })
            } else {
                toast.error(res.error || t("access.removeInboundFailed"))
            }
        } catch {
            toast.error(t("access.removeInboundFailed"))
        } finally {
            setDeletingAccountId(null)
        }
    }

    const { data: tunnels = [], isLoading: tunnelsLoading } = useSubscriptionCoreAccounts(subscription.id)

    const accountColumns: DataTableColumn<Account>[] = [
        {
            key: "inbound", header: t("access.colInbound"), sortValue: (a) => a.inbound?.tag ?? "",
            cell: (a) => (
                <span className="inline-flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                    <span className="font-medium">{a.inbound?.tag || "?"}</span>
                </span>
            ),
        },
        { key: "protocol", header: t("access.colProtocol"), sortValue: (a) => a.inbound?.protocol ?? "", cell: (a) => <span className="text-xs uppercase text-muted-foreground">{a.inbound?.protocol ?? "—"}</span> },
        { key: "node", header: t("access.colNode"), hideBelow: "lg", sortValue: (a) => a.inbound?.node?.name ?? "", cell: (a) => <span className="text-muted-foreground">{a.inbound?.node?.name ?? "—"}</span> },
        { key: "email", header: t("access.colEmail"), hideBelow: "md", sortValue: (a) => a.email, cell: (a) => <span className="font-mono text-xs">{a.email}</span> },
        {
            key: "actions", header: <span className="sr-only">{t("tunnels.colActions")}</span>, align: "end", width: "120px",
            cell: (account) => (
                <div className="flex items-center justify-end gap-0.5">
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={copyingLinkForAccount === account.id}
                        onClick={() => handleCopyLink(account.id)}
                        aria-label={t("access.copyLinkFor", { email: account.email })}
                    >
                        {copyingLinkForAccount === account.id ? (
                            <><Loader2 className="w-3 h-3 me-1 animate-spin" /> {t("access.loading")}</>
                        ) : copiedLinkAccount === account.id ? (
                            <><Check className="w-3 h-3 me-1 text-emerald-500" /> {t("identity.copied")}</>
                        ) : (
                            <><Copy className="w-3 h-3 me-1" /> {t("access.link")}</>
                        )}
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        disabled={deletingAccountId === account.id}
                        onClick={() => handleRemoveInbound(account)}
                        aria-label={t("tunnels.removeAria", { label: account.inbound?.tag || t("access.inbound") })}
                    >
                        {deletingAccountId === account.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                    </Button>
                </div>
            ),
        },
    ]

    return (
        <div className="space-y-4">
            {/* Accounts and Tunnels as tabs, each a sortable table. */}
            <Tabs defaultValue="accounts">
                <TabsList>
                    <TabsTrigger value="accounts">
                        {t("accounts.title")} {!accountsLoading && t("tunnels.count", { n: accounts.length })}
                    </TabsTrigger>
                    <TabsTrigger value="tunnels">
                        {t("tunnels.title")} {!tunnelsLoading && t("tunnels.count", { n: tunnels.length })}
                    </TabsTrigger>
                    {security && <TabsTrigger value="security">{t("access.securityTab")}</TabsTrigger>}
                </TabsList>
                <TabsContent value="accounts" className="space-y-3 pt-3">
                    <div className="flex justify-end">
                        <Button variant="success" size="sm" className="h-8 text-xs" onClick={onAssignInbound}>
                            <Plus className="w-3.5 h-3.5 me-1" />
                            {t("access.assignInbound")}
                        </Button>
                    </div>
                    <DataTable
                        columns={accountColumns}
                        rows={accounts}
                        rowKey={(a) => String(a.id)}
                        defaultSort={{ key: "inbound", direction: "asc" }}
                        loading={accountsLoading}
                        loadingRows={2}
                        empty={t("access.noAccounts")}
                    />
                </TabsContent>
                <TabsContent value="tunnels" className="pt-3">
                    {subscription.id ? <SubscriptionCoreTunnels subscriptionId={subscription.id} /> : null}
                </TabsContent>
                {security && <TabsContent value="security" className="pt-3">{security}</TabsContent>}
            </Tabs>

            {/* Connected IPs */}
            {(ipsLoading || ips.length > 0) && (
                <>
                    <Separator />
                    <div className="space-y-2">
                        <SectionHeader
                            right={
                                ips.length > 1 && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                        onClick={async () => {
                                            const all = ips.map((ip) => ip.ip).join("\n")
                                            if (!(await copyToClipboard(all))) return void toast.error(t("common:copy.failed"))
                                            toast.success(t("access.copiedIps", { count: ips.length }))
                                        }}
                                    >
                                        <Copy className="w-3 h-3 me-1" />
                                        {t("access.copyAll")}
                                    </Button>
                                )
                            }
                        >
                            {t("table.connectedIps")} {!ipsLoading && t("tunnels.count", { n: ips.length })}
                        </SectionHeader>

                        {ipsLoading ? (
                            <div className="space-y-1.5">
                                {[...Array(3)].map((_, i) => (
                                    <div key={i} className="h-8 bg-muted/20 animate-pulse rounded-md" />
                                ))}
                            </div>
                        ) : (
                            <div className="space-y-0.5 max-h-48 overflow-y-auto">
                                {ips.map((ip) => {
                                    const isActive = new Date(ip.last_seen).getTime() > Date.now() - 60_000
                                    return (
                                        <button
                                            key={ip.id}
                                            type="button"
                                            className="w-full flex items-center justify-between py-1.5 px-2 rounded-md hover:bg-muted/50 active:bg-muted/70 transition-colors cursor-pointer text-start group"
                                            onClick={async () => {
                                                if (!(await copyToClipboard(ip.ip))) return void toast.error(t("common:copy.failed"))
                                                toast.success(t("access.copiedValue", { value: ip.ip }))
                                            }}
                                            aria-label={t("access.copyIp", { ip: ip.ip })}
                                        >
                                            <div className="flex items-center gap-2 min-w-0">
                                                <Wifi
                                                    className={cn(
                                                        "w-3.5 h-3.5 shrink-0",
                                                        isActive ? "text-emerald-500" : "text-muted-foreground/50",
                                                    )}
                                                />
                                                <span className="text-sm font-mono truncate" dir="ltr">{ip.ip}</span>
                                                {isActive && (
                                                    <Badge
                                                        variant="outline"
                                                        className="h-4 px-1 text-[11px] text-emerald-600 border-emerald-600/30 shrink-0"
                                                    >
                                                        {t("access.active")}
                                                    </Badge>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0 ms-2">
                                                <span className="text-[12px] text-muted-foreground">
                                                    {format(new Date(ip.last_seen), "MMM d, HH:mm", { locale: dateLocale() })}
                                                </span>
                                                <Copy className="w-3 h-3 text-muted-foreground/0 group-hover:text-muted-foreground transition-colors" />
                                            </div>
                                        </button>
                                    )
                                })}
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    )
}
