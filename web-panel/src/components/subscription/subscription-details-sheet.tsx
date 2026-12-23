import { useState, useCallback } from "react"
import { Trans, useTranslation } from "react-i18next"
import { FaTelegram } from "react-icons/fa"
import { Skeleton } from "@/components/ui/skeleton"
import { Separator } from "@/components/ui/separator"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { UserSearchSelect } from "@/components/ui/user-search-select"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { BulkManageInboundsDialog } from "@/components/subscription/bulk-manage-inbounds-dialog"
import { Loader2 } from "lucide-react"
import {
    usePauseSubscription,
    useResumeSubscription,
    useRevokeSubscription,
    useSetDataLimit,
    useSetBandwidthLimit,
    useSetMaxDevices,
    useExtendSubscription,
    useSetExpiry,
    useResetData,
    useRenameSubscription,
    useRegenerateSubscriptionKey,
    useSubscription,
    useAssignSubscriptionUser,
    useDeleteSubscription,
    useSetPanelPassword,
    useSubscriptionIPs,
    useSetSubscriptionUUID,
} from "@/lib/queries"
import { useAccountsBySubscription } from "@/lib/queries/use-accounts"
import i18n from "@/i18n"
import { Button } from "@/components/ui/button"
import { Unlink, UserPen, UserPlus } from "lucide-react"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useSubscriptionsStore } from "@/store/subscriptions-store"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useSubscriptionDerived } from "@/lib/subscription-derived"
import { OverviewSection } from "./sections/overview-section"
import { IdentitySection, SubscriptionLabelLine } from "./sections/identity-section"
import { LimitsSection } from "./sections/limits-section"
import { AccessSection } from "./sections/access-section"
import { DangerSection } from "./sections/danger-section"
import { formatBytes } from "@/lib/utils"
import { EntityMaintenanceCard } from "@/components/maintenance/entity-maintenance-card"
import { AccessHistoryDialog } from "./access-history/access-history-dialog"

export function SubscriptionDetailsSheet() {
    const { t } = useTranslation("subscriptions")
    const { detailsSheet, closeDetailsSheet } = useSubscriptionsStore()
    const { subscription: initialSubscription, open } = detailsSheet
    const confirm = useConfirm()

    const { data: fetchedSubscription, isLoading: subscriptionLoading } = useSubscription(
        initialSubscription?.id || 0,
    )
    const subscription = fetchedSubscription || initialSubscription
    const { data: accountsData, isLoading: accountsLoading } = useAccountsBySubscription(subscription?.id)
    const accounts = accountsData || []
    const { data: ipsData = [], isLoading: ipsLoading } = useSubscriptionIPs(subscription?.id)
    const derived = useSubscriptionDerived(subscription)

    const extendMutation = useExtendSubscription()
    const pauseMutation = usePauseSubscription()
    const resumeMutation = useResumeSubscription()
    const revokeMutation = useRevokeSubscription()
    const setLimitMutation = useSetDataLimit()
    const setBandwidthMutation = useSetBandwidthLimit()
    const setMaxDevicesMutation = useSetMaxDevices()
    const setExpiryMutation = useSetExpiry()
    const resetDataMutation = useResetData()
    const renameMutation = useRenameSubscription()
    const regenerateKeyMutation = useRegenerateSubscriptionKey()
    const assignUserMutation = useAssignSubscriptionUser()
    const deleteMutation = useDeleteSubscription()
    const panelPasswordMutation = useSetPanelPassword()
    const setUuidMutation = useSetSubscriptionUUID()

    const [assignUserOpen, setAssignUserOpen] = useState(false)
    const [assignInboundOpen, setAssignInboundOpen] = useState(false)
    const [accessHistoryOpen, setAccessHistoryOpen] = useState(false)

    const runMutationAsPromise = useCallback(
        <TArgs, TData>(
            mutation: {
                mutateAsync: (args: TArgs) => Promise<TData>
            },
            args: TArgs,
        ): Promise<void> =>
            mutation.mutateAsync(args).then(() => undefined),
        [],
    )

    // --- Action handlers (wrapped with confirmations where destructive) ---

    const handleRename = async (label: string) => {
        if (!subscription) return
        await runMutationAsPromise(renameMutation, { id: subscription.id, label })
    }

    const handleRegenerateKey = async (key: string) => {
        if (!subscription) return
        await runMutationAsPromise(regenerateKeyMutation, { id: subscription.id, key })
    }

    const handleSetUUID = async (uuid: string) => {
        if (!subscription) return
        const ok = await confirm({
            title: t("details.setUuid.title"),
            description: t("details.setUuid.description"),
            confirmLabel: t("actions.apply"),
            variant: "warning",
        })
        if (!ok) return
        await runMutationAsPromise(setUuidMutation, { id: subscription.id, uuid })
    }

    const handleExtend = (days: number) => {
        if (!subscription) return
        extendMutation.mutate({ id: subscription.id, days })
    }

    const handleSetExpiry = (endDateISO: string | null, unlimited?: boolean) => {
        if (!subscription) return
        setExpiryMutation.mutate({ id: subscription.id, expiryDate: endDateISO, unlimited })
    }

    const handleSetDataLimit = (limitGb: number | null) => {
        if (!subscription) return
        setLimitMutation.mutate({ id: subscription.id, limitGb })
    }

    const handleSetBandwidth = (limitMbps: number | null) => {
        if (!subscription) return
        setBandwidthMutation.mutate({ id: subscription.id, limitMbps })
    }

    const handleSetMaxDevices = (maxDevices: number) => {
        if (!subscription) return
        setMaxDevicesMutation.mutate({ id: subscription.id, maxDevices })
    }

    const handlePauseResume = async () => {
        if (!subscription || !derived) return
        if (!derived.isActive) {
            resumeMutation.mutate(subscription.id)
            return
        }
        // Pausing cuts the customer off, so ask first. Resuming needs no confirm.
        const ok = await confirm({
            title: t("details.pause.title"),
            description: t("details.pause.description"),
            confirmLabel: t("actions.pause"),
            variant: "warning",
        })
        if (!ok) return
        pauseMutation.mutate(subscription.id)
    }

    const handleReset = async () => {
        if (!subscription) return
        const ok = await confirm({
            title: t("details.reset.title"),
            description: t("details.reset.description"),
            confirmLabel: t("actions.reset"),
        })
        if (!ok) return
        resetDataMutation.mutate(subscription.id)
    }

    const handleRevoke = async () => {
        if (!subscription) return
        const ok = await confirm({
            title: t("details.revoke.title"),
            description: t("details.revoke.description"),
            confirmLabel: t("details.revoke.confirm"),
            variant: "warning",
        })
        if (!ok) return
        revokeMutation.mutate(subscription.id, {
            onSuccess: () => closeDetailsSheet(),
        })
    }

    const handleDelete = async () => {
        if (!subscription) return
        const confirmWord = subscription.label?.trim() || `sub-${subscription.id}`
        const ok = await confirm({
            title: t("details.delete.title"),
            description: (
                <Trans
                    t={t}
                    i18nKey="details.delete.description"
                    values={{ id: subscription.id }}
                    components={{ id: <strong className="font-mono text-foreground" />, b: <strong /> }}
                />
            ),
            confirmLabel: t("details.delete.title"),
            variant: "destructive",
            typeToConfirm: confirmWord,
        })
        if (!ok) return
        deleteMutation.mutate(subscription.id, {
            onSuccess: () => closeDetailsSheet(),
        })
    }

    const handleSetPanelPassword = (mode: "default" | "custom" | "disabled", password?: string) => {
        if (!subscription) return
        panelPasswordMutation.mutate({ id: subscription.id, mode, password })
    }

    const handleUnlinkUser = async () => {
        if (!subscription) return
        const ok = await confirm({
            title: t("details.unlink.title"),
            description: t("details.unlink.description"),
            confirmLabel: t("details.unlink.confirm"),
            variant: "warning",
        })
        if (!ok) return
        assignUserMutation.mutate({ subId: subscription.id, userId: null })
    }

    const username = !subscription
        ? ""
        : subscription.user_id === null || subscription.user_id === 0
            ? t("details.unassigned")
            : subscription.user?.username || t("table.userFallback", { id: subscription.user_id })

    const showSkeleton = !subscription && subscriptionLoading

    return (
        <>
            {/* A side pane: the list stays visible beside it, at the end edge in either direction. */}
            <Sheet open={open} onOpenChange={(v) => !v && closeDetailsSheet()}>
                <SheetContent
                    side={i18n.dir() === "rtl" ? "left" : "right"}
                    className="w-full p-0 gap-0 overflow-hidden flex flex-col sm:max-w-2xl lg:max-w-3xl"
                    // Focus the pane itself on open, not its first button: focusing the pencil
                    // would pop its tooltip open every time. Tab still moves through the pane.
                    onOpenAutoFocus={(e) => {
                        e.preventDefault()
                        ;(e.currentTarget as HTMLElement | null)?.focus()
                    }}
                >
                    {/* Header: only the title; everything about this subscription is below the line. */}
                    <SheetHeader className="px-4 py-4 border-b bg-popover shrink-0">
                        <SheetTitle className="text-base font-semibold leading-tight pe-10">{t("details.paneTitle")}</SheetTitle>
                        <SheetDescription className="sr-only">
                            {subscription ? t("details.srDescription", { id: subscription.id }) : t("details.loadingDescription")}
                        </SheetDescription>
                    </SheetHeader>

                    {/* Body */}
                    <div className="flex-1 min-h-0 overflow-y-auto">
                        {/* Extra room at the bottom so the last section doesn't sit on the edge. */}
                        <div className="px-4 pt-3 pb-10 space-y-4">
                            {showSkeleton ? (
                                <SheetSkeleton />
                            ) : subscription && derived ? (
                                <>
                                    {/* Plan and label, status, and who it belongs to. */}
                                    <div className="space-y-1.5">
                                        <SubscriptionLabelLine
                                            subscription={subscription}
                                            onRename={handleRename}
                                            trailing={
                                                <EntityMaintenanceCard
                                                    type="subscription"
                                                    id={subscription.id}
                                                    initialEnabled={!!subscription.maintenance_mode}
                                                    initialMessage={subscription.maintenance_message || ""}
                                                    initialSince={subscription.maintenance_since}
                                                    invalidateKey={["subscriptions"] as const}
                                                    variant="inline"
                                                />
                                            }
                                        />
                                        {/* Who it belongs to, with the user assignment buttons. */}
                                        <div className="flex items-center gap-1.5 text-sm text-muted-foreground flex-wrap">
                                            <span className="font-medium text-foreground">{username}</span>
                                            {subscription.user?.telegram_id && subscription.user.telegram_id > 0 && (
                                                <>
                                                    <span>·</span>
                                                    <FaTelegram className="w-3 h-3 text-[#229ED9]" />
                                                    <span className="font-mono text-xs">{subscription.user.telegram_id}</span>
                                                </>
                                            )}
                                            <span className="ms-auto flex gap-1.5">
                                                {subscription.user_id && subscription.user_id > 0 ? (
                                                    <>
                                                        <TooltipProvider delayDuration={200}>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setAssignUserOpen(true)} aria-label={t("access.change")}>
                                                                    <UserPen className="h-3.5 w-3.5" />
                                                                </Button>
                                                            </TooltipTrigger>
                                                            <TooltipContent side="bottom" className="max-w-56">
                                                                <p className="font-medium">{t("access.change")}</p>
                                                                <p className="opacity-80">{t("access.changeHint")}</p>
                                                            </TooltipContent>
                                                        </Tooltip>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <Button variant="destructive" size="icon" className="h-7 w-7" onClick={handleUnlinkUser} aria-label={t("access.unlink")}>
                                                                    <Unlink className="h-3.5 w-3.5" />
                                                                </Button>
                                                            </TooltipTrigger>
                                                            <TooltipContent side="bottom" className="max-w-56">
                                                                <p className="font-medium">{t("access.unlink")}</p>
                                                                <p className="opacity-80">{t("access.unlinkHint")}</p>
                                                            </TooltipContent>
                                                        </Tooltip>
                                                        </TooltipProvider>
                                                    </>
                                                ) : (
                                                    <Button variant="success" size="sm" className="h-7 text-xs" onClick={() => setAssignUserOpen(true)}>
                                                        <UserPlus className="w-3.5 h-3.5 me-1" />
                                                        {t("access.assign")}
                                                    </Button>
                                                )}
                                            </span>
                                        </div>
                                    </div>
                                    <OverviewSection
                                        subscription={subscription}
                                        derived={derived}
                                        afterCards={
                                            <IdentitySection
                                                subscription={subscription}
                                                accounts={accounts}
                                                accountsLoading={accountsLoading}
                                                onRegenerateKey={handleRegenerateKey}
                                                onSetUUID={handleSetUUID}
                                                actions={
                                                    <DangerSection
                                                        part="actions"
                                                        onAccessHistory={() => setAccessHistoryOpen(true)}
                                                        subscription={subscription}
                                                        derived={derived}
                                                        onPauseResume={handlePauseResume}
                                                        onReset={handleReset}
                                                        onRevoke={handleRevoke}
                                                        onDelete={handleDelete}
                                                        onSetPanelPassword={handleSetPanelPassword}
                                                        mutationsPending={{
                                                            pauseResume: pauseMutation.isPending || resumeMutation.isPending,
                                                            reset: resetDataMutation.isPending,
                                                            revoke: revokeMutation.isPending,
                                                            delete: deleteMutation.isPending,
                                                            panelPassword: panelPasswordMutation.isPending,
                                                        }}
                                                    />
                                                }
                                            />
                                        }
                                    />
                                    <Separator />
                                    <LimitsSection
                                        subscription={subscription}
                                        derived={derived}
                                        onExtend={handleExtend}
                                        onSetExpiry={handleSetExpiry}
                                        onSetDataLimit={handleSetDataLimit}
                                        onSetBandwidth={handleSetBandwidth}
                                        onSetMaxDevices={handleSetMaxDevices}
                                        mutationsPending={{
                                            extend: extendMutation.isPending,
                                            setExpiry: setExpiryMutation.isPending,
                                            setDataLimit: setLimitMutation.isPending,
                                            setBandwidth: setBandwidthMutation.isPending,
                                            setMaxDevices: setMaxDevicesMutation.isPending,
                                        }}
                                    />
                                    <Separator />
                                    <AccessSection
                                        subscription={subscription}
                                        accounts={accounts}
                                        accountsLoading={accountsLoading}
                                        ips={ipsData}
                                        ipsLoading={ipsLoading}
                                        onAssignInbound={() => setAssignInboundOpen(true)}
                                        security={
                                            <DangerSection
                                                part="security"
                                            onAccessHistory={() => setAccessHistoryOpen(true)}
                                            subscription={subscription}
                                            derived={derived}
                                            onPauseResume={handlePauseResume}
                                            onReset={handleReset}
                                            onRevoke={handleRevoke}
                                            onDelete={handleDelete}
                                            onSetPanelPassword={handleSetPanelPassword}
                                            mutationsPending={{
                                                pauseResume: pauseMutation.isPending || resumeMutation.isPending,
                                                reset: resetDataMutation.isPending,
                                                revoke: revokeMutation.isPending,
                                                delete: deleteMutation.isPending,
                                                panelPassword: panelPasswordMutation.isPending,
                                            }}
                                            />
                                        }
                                    />
                                </>
                            ) : null}
                        </div>
                    </div>
                </SheetContent>
            </Sheet>

            {/* Assign User form dialog (stays inline — it's a form, not a confirm) */}
            <Dialog open={assignUserOpen} onOpenChange={setAssignUserOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>
                            {subscription?.user_id && subscription.user_id > 0 ? t("details.changeUser") : t("details.assignUser")}
                        </DialogTitle>
                        <DialogDescription>{t("details.assignUserDescription")}</DialogDescription>
                    </DialogHeader>
                    <UserSearchSelect
                        value={null}
                        onChange={(user) => {
                            if (user && subscription) {
                                assignUserMutation.mutate(
                                    { subId: subscription.id, userId: user.id },
                                    { onSuccess: () => setAssignUserOpen(false) },
                                )
                            }
                        }}
                        placeholder={t("details.searchUsers")}
                    />
                    {assignUserMutation.isPending && (
                        <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            {t("details.assigning")}
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            <BulkManageInboundsDialog
                open={assignInboundOpen}
                onOpenChange={setAssignInboundOpen}
                selectedSubscriptionIds={subscription?.id ? [subscription.id] : []}
            />

            <AccessHistoryDialog
                subId={subscription?.id}
                open={accessHistoryOpen}
                onOpenChange={setAccessHistoryOpen}
            />
        </>
    )
}

function SheetSkeleton() {
    return (
        <div className="space-y-4">
            <div className="rounded-lg border p-3 space-y-3">
                <Skeleton className="h-2 w-full" />
                <div className="space-y-1.5">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-4 w-28" />
                </div>
            </div>
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-16 w-full" />
        </div>
    )
}
