import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { toast } from "@/lib/toast"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { NumberDialog } from "@/components/user/user-dialogs"
import { useBanUser, useToggleAdmin, useUpdateTelegramID } from "@/lib/queries"
import { copyToClipboard } from "@/lib/utils"
import { useSubscriptionsStore } from "@/store/subscriptions-store"
import type { UserListItem } from "@/lib/types"
import { listName } from "./format"
import type { UserRowActions } from "./row-actions"

export const banCopy = () => i18n.t("users:actions.banCopy")
export const unbanCopy = () => i18n.t("users:actions.unbanCopy")

export function useUserRowActions(): { actions: UserRowActions; dialogs: ReactNode } {
    const { t } = useTranslation("users")
    const confirm = useConfirm()
    const ban = useBanUser()
    const toggleAdmin = useToggleAdmin()
    const updateTelegramId = useUpdateTelegramID()
    const openCreateManualDialog = useSubscriptionsStore((s) => s.openCreateManualDialog)
    const [telegramUser, setTelegramUser] = useState<UserListItem | null>(null)

    const actions: UserRowActions = {
        busy: ban.isPending || toggleAdmin.isPending || updateTelegramId.isPending,
        copyTelegramId: async (u) => {
            if (await copyToClipboard(String(u.telegram_id))) toast.success(t("actions.telegramIdCopied"))
        },
        copyLink: async (s) => {
            if (s.subscription_url && (await copyToClipboard(s.subscription_url))) toast.success(t("actions.linkCopied"))
        },
        newSubscription: (u) => openCreateManualDialog(u.id, u),
        linkTelegram: (u) => setTelegramUser(u),
        toggleAdmin: async (u) => {
            const name = listName(u)
            const ok = await confirm({
                title: u.is_admin ? t("actions.removeAdminTitle", { name }) : t("actions.makeAdminTitle", { name }),
                description: u.is_admin ? t("actions.removeAdminBody") : t("actions.makeAdminBody"),
                confirmLabel: u.is_admin ? t("actions.removeAdmin") : t("actions.makeAdmin"),
                variant: u.is_admin ? "default" : "warning",
            })
            if (ok) toggleAdmin.mutate({ userId: u.id, isAdmin: u.is_admin })
        },
        toggleBan: async (u) => {
            const name = listName(u)
            const ok = await confirm(
                u.is_banned
                    ? { title: t("actions.unbanTitle", { name }), description: t("actions.unbanCopy"), confirmLabel: t("actions.unban") }
                    : { title: t("actions.banTitle", { name }), description: t("actions.banCopy"), confirmLabel: t("actions.ban"), variant: "destructive" },
            )
            if (ok) ban.mutate({ userId: u.id, isBanned: u.is_banned })
        },
    }

    const dialogs = (
        <>
            <NumberDialog
                open={telegramUser !== null}
                onOpenChange={(open) => !open && setTelegramUser(null)}
                title={t("actions.linkTelegramTitle")}
                description={t("actions.telegramIdHelp")}
                label={t("actions.telegramId")}
                initial=""
                min={1}
                pending={updateTelegramId.isPending}
                confirmLabel={() => t("actions.save")}
                onSubmit={(telegramId) => telegramUser && updateTelegramId.mutate({ userId: telegramUser.id, telegramId }, { onSuccess: () => setTelegramUser(null) })}
            />
        </>
    )

    return { actions, dialogs }
}
