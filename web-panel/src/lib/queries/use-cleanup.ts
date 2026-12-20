import { useMutation, useQueryClient } from "@tanstack/react-query"
import { cleanupDatabase } from "@/lib/api/backup"
import type { CleanupResult } from "@/lib/api/backup"
import { toast } from "@/lib/toast"
import i18n from "@/i18n"

export function useDatabaseCleanup() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async () => {
            const res = await cleanupDatabase()
            if (!res.success) throw new Error(res.error || "Failed to cleanup database")
            return res.data!
        },
        onSuccess: (data: CleanupResult) => {
            const total =
                data.accounts_removed +
                data.subscriptions_deleted +
                data.users_deleted +
                data.audit_logs_deleted +
                data.notification_logs_deleted
            toast.success(i18n.t("lib:toast.cleanup.done", { total }), { duration: 10000 })
            queryClient.invalidateQueries()
        },
        onError: (error: Error) => {
            toast.error(error.message, { duration: 10000 })
        },
    })
}
