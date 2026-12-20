import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Plus, Trash2, KeyRound, Users } from "lucide-react"
import { toast } from "@/lib/toast"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/ui/empty-state"
import { CopyableText } from "@/components/ui/copyable-text"
import { useConfirm } from "@/components/ui/confirm-dialog"
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { useCoreUsers, useToggleCoreUser, useDeleteCoreUser } from "@/lib/queries"
import type { CoreProtocol, CoreUser } from "@/lib/types/cores"
import { CreateCoreUserDialog } from "./create-core-user-dialog"
import { CoreConfigCard } from "./core-config-card"

export function CoreUsersPanel({
    inboundId,
    nodeId,
    protocol,
    host,
    hostOnline,
}: {
    inboundId: number
    nodeId: number
    protocol: CoreProtocol
    host?: string
    hostOnline: boolean
}) {
    const { t } = useTranslation("cores")
    const { data: users = [], isLoading } = useCoreUsers(inboundId)
    const toggle = useToggleCoreUser(inboundId)
    const del = useDeleteCoreUser(inboundId, nodeId)
    const confirm = useConfirm()

    const [addOpen, setAddOpen] = useState(false)
    const [configUser, setConfigUser] = useState<CoreUser | null>(null)

    const handleDelete = async (u: CoreUser) => {
        const ok = await confirm({
            title: t("users.deleteTitle"),
            description: t("users.deleteDescription", { email: u.email }),
            confirmLabel: t("users.delete"),
            variant: "destructive",
        })
        if (ok) del.mutate(u.id)
    }

    const openConfig = (u: CoreUser) => {
        if (!hostOnline) {
            toast.warning(t("users.offlineToast"))
            return
        }
        setConfigUser(u)
    }

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                    <Users className="size-4 text-muted-foreground" />
                    {t("users.title")}
                    {users.length > 0 && (
                        <span className="text-muted-foreground">({users.length})</span>
                    )}
                </h3>
                <Button variant="success" size="sm" onClick={() => setAddOpen(true)}>
                    <Plus className="size-4" />
                    {t("users.add")}
                </Button>
            </div>

            {isLoading ? (
                <div className="space-y-2">
                    {Array.from({ length: 3 }).map((_, i) => (
                        <Skeleton key={i} className="h-12 w-full rounded-lg" />
                    ))}
                </div>
            ) : users.length === 0 ? (
                <div className="rounded-lg border border-dashed">
                    <EmptyState
                        icon={Users}
                        title={t("users.emptyTitle")}
                        description={t("users.emptyDescription")}
                    />
                </div>
            ) : (
                <div className="overflow-hidden rounded-lg border">
                    <div className="divide-y">
                        {users.map((u) => (
                            <div
                                key={u.id}
                                className={cn(
                                    "flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm",
                                    !u.enabled && "opacity-60",
                                )}
                            >
                                <span
                                    className={cn(
                                        "size-2 shrink-0 rounded-full",
                                        u.enabled ? "bg-emerald-500" : "bg-muted-foreground",
                                    )}
                                    title={u.enabled ? t("users.enabled") : t("users.disabled")}
                                />
                                <div className="min-w-0 flex-1">
                                    <CopyableText text={u.email} className="font-medium" />
                                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                        <CopyableText text={u.username} className="font-mono" />
                                        <span>·</span>
                                        <span>{t("users.deviceCount", { count: u.k_limit })}</span>
                                        {u.subscription_id ? (
                                            <>
                                                <span>·</span>
                                                <span
                                                    className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
                                                    title={t("users.subTitle")}
                                                >
                                                    {t("users.sub", { id: String(u.subscription_id) })}
                                                </span>
                                            </>
                                        ) : null}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    <Switch
                                        checked={u.enabled}
                                        disabled={toggle.isPending}
                                        onCheckedChange={() => toggle.mutate(u.id)}
                                        aria-label={u.enabled ? t("users.disableUser") : t("users.enableUser")}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => openConfig(u)}
                                        className="h-8"
                                    >
                                        <KeyRound className="size-4" />
                                        {t("users.config")}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="size-8 text-muted-foreground hover:text-destructive"
                                        onClick={() => handleDelete(u)}
                                        aria-label={t("users.deleteUser")}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <CreateCoreUserDialog
                inboundId={inboundId}
                nodeId={nodeId}
                protocol={protocol}
                host={host}
                hostOnline={hostOnline}
                open={addOpen}
                onOpenChange={setAddOpen}
            />

            <Dialog open={!!configUser} onOpenChange={(o) => !o && setConfigUser(null)}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("users.clientConfig")}</DialogTitle>
                        <DialogDescription>
                            {t("users.clientConfigDescription", { email: configUser?.email ?? "" })}
                        </DialogDescription>
                    </DialogHeader>
                    {configUser && (
                        <CoreConfigCard
                            userId={configUser.id}
                            host={host}
                            protocol={protocol}
                            enabled={!!configUser}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </div>
    )
}
