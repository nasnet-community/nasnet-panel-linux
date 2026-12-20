import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { settingsApi } from "@/lib/api/settings"
import { queryKeys } from "./keys"
import type { Setting } from "@/lib/domain/setting"
import { toast } from "@/lib/toast"
import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"

// ==================== Queries ====================

// Get all settings (grouped by category)
export function useSettings() {
    return useQuery({
        queryKey: queryKeys.settings,
        queryFn: async () => {
            return await settingsApi.getAll()
        },
        staleTime: 5 * 60 * 1000, // 5 minutes — settings rarely change
    })
}

// What the running hub has in effect: bot, certificate, restart-only changes
// still waiting, last backup. Cheap to compute, so it refreshes while the
// settings page is open.
export function useSettingsStatus() {
    return useQuery({
        queryKey: queryKeys.settingsStatus(),
        queryFn: () => settingsApi.getStatus(),
        refetchInterval: 30_000,
        staleTime: 10_000,
    })
}

// ==================== Mutations ====================

// Saves only the keys given; the settings page's cards toast for themselves.
export function useSaveSettings() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: (values: Record<string, string>) => settingsApi.save(values),
        // the card reads its new values from this refetch; status can follow
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.settingsStatus() })
            return queryClient.invalidateQueries({ queryKey: queryKeys.settings, exact: true })
        },
    })
}

// Update multiple settings
export function useUpdateSettings() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (settings: Setting[]) => {
            return await settingsApi.updateMany(settings)
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.settings.settingsSaved"), {
                description: i18n.t("lib:toast.settings.savedDesc"),
            })
            queryClient.invalidateQueries({ queryKey: queryKeys.settings })
        },
        onError: () => {
            toast.error(i18n.t("lib:toast.settings.errorSavingSettings"), {
                description: i18n.t("lib:toast.settings.saveFailedDesc"),
            })
        },
    })
}

// Export all settings
export function useExportSettings() {
    return useMutation({
        mutationFn: async () => {
            return await settingsApi.exportAll()
        },
        onSuccess: (data) => {
            // Download as JSON file
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
            const url = URL.createObjectURL(blob)
            const a = document.createElement("a")
            a.href = url
            a.download = `settings-export-${new Date().toISOString().split("T")[0]}.json`
            a.click()
            URL.revokeObjectURL(url)
            toast.success(i18n.t("lib:toast.settings.settingsExported"), {
                description: i18n.t("lib:toast.settings.exportedDesc"),
            })
        },
        onError: () => {
            toast.error(i18n.t("lib:toast.settings.exportFailed"), {
                description: i18n.t("lib:toast.settings.exportFailedDesc"),
            })
        },
    })
}

// Import settings: the server applies known keys and says what it skipped.
export function useImportSettings() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: (settings: Pick<Setting, "key" | "value">[]) => settingsApi.importAll(settings),
        onSuccess: (data) => {
            const n = data.applied.length
            toast.success(i18n.t("lib:toast.settings.imported", { count: n }))
            queryClient.invalidateQueries({ queryKey: queryKeys.settings })
        },
        onError: (error: Error) => {
            toast.error(i18n.t("lib:toast.settings.importFailed"), { description: error.message })
        },
    })
}

// Change admin password
export function useChangePassword() {
    return useMutation({
        mutationFn: async (data: {
            current_password: string
            new_password: string
            confirm_password: string
        }) => {
            return await settingsApi.changePassword(data)
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.settings.passwordChanged"), {
                description: i18n.t("lib:toast.settings.passwordChangedDesc"),
            })
        },
        onError: (error: Error) => {
            toast.error(i18n.t("lib:toast.settings.passwordChangeFailed"), {
                description: error.message || i18n.t("lib:toast.settings.passwordChangeFailedDesc"),
            })
        },
    })
}

// ==================== Retention ====================

// Per-table row counts + oldest-row dates, shown under each retention field.
// Low churn (row counts only drift at the stats-sync cadence), so 1-minute
// staleTime is plenty; the cleanup mutation invalidates this key on success.
// `enabled` lets callers keep the hook call unconditional (React requires a
// stable hook order) while still skipping the request. Categories other than
// Data Retention pass false so they don't pay the query cost on mount.
export function useRetentionStats(enabled = true) {
    return useQuery({
        queryKey: queryKeys.retentionStats(),
        queryFn: async () => await settingsApi.getRetentionStats(),
        staleTime: 60 * 1000,
        enabled,
    })
}

// Trigger the retention sweep synchronously. Toasts the total-row summary
// and refreshes the stats query so the UI reflects post-cleanup sizes.
export function useRegenerateCertificate() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async () => await settingsApi.regenerateCertificate(),
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.settings.newCertificate"), { description: i18n.t("lib:toast.settings.newCertificateDesc") })
            queryClient.invalidateQueries({ queryKey: queryKeys.settingsStatus() })
        },
        onError: (err: Error) => toast.error(i18n.t("lib:toast.settings.newCertificateFailed"), { description: err.message }),
    })
}

export function useRunRetentionCleanup() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async () => await settingsApi.runRetentionCleanup(),
        onSuccess: (result) => {
            const taskCount = result.task_count
            const total = result.total_rows
            if (total === 0) {
                toast.success(i18n.t("lib:toast.settings.nothingToClean"), {
                    description: i18n.t("lib:toast.settings.nothingToCleanDesc"),
                })
            } else {
                toast.success(i18n.t("lib:toast.settings.deletedRows", { rows: total.toLocaleString(isFarsi() ? intlLocale() : undefined) }), {
                    description: i18n.t("lib:toast.settings.cleanedTables", { count: taskCount }),
                })
            }
            queryClient.invalidateQueries({ queryKey: queryKeys.retentionStats() })
        },
        onError: () => {
            toast.error(i18n.t("lib:toast.settings.cleanupFailed"), {
                description: i18n.t("lib:toast.settings.cleanupFailedDesc"),
            })
        },
    })
}
