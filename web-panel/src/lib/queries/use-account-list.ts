import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import {
    getAccounts,
    deleteAccount as deleteAccountAdmin,
    syncAccountStats,
    getAccountCounts,
    type ListAccountsParams,
    type Account,
} from "@/lib/api/accounts"
import { getAccountLink } from "@/lib/api/accounts"
import { copyToClipboard } from "@/lib/utils"
import {
    disableAccount,
    enableAccount,
    updateAccount,
    type UpdateAccountRequest,
} from "@/lib/api/accounts"
import { queryKeys } from "./keys"
import { useRefreshInterval } from "@/hooks/use-refresh-interval"
import { toast } from "@/lib/toast"
import i18n from "@/i18n"

// ==================== Types ====================

export interface UseAccountListParams {
    status?: string
    page: number
    perPage: number
    search?: string
    exhausted?: string
    nodeId?: number
    inboundId?: number
    source?: string
}

// ==================== Queries ====================

export function useAccountList(params: UseAccountListParams) {
    const refetchInterval = useRefreshInterval()
    return useQuery({
        queryKey: queryKeys.accountList(params),
        queryFn: async () => {
            const apiParams: ListAccountsParams = {
                offset: (params.page - 1) * params.perPage,
                limit: params.perPage,
            }
            if (params.status && params.status !== "all") apiParams.status = params.status
            if (params.search) apiParams.search = params.search
            if (params.exhausted && params.exhausted !== "all") apiParams.exhausted = params.exhausted === "true"
            if (params.nodeId) apiParams.node_id = params.nodeId
            if (params.inboundId) apiParams.inbound_id = params.inboundId
            if (params.source && params.source !== "all") apiParams.source = params.source

            const res = await getAccounts(apiParams)
            if (!res.success) throw new Error(res.error || "Failed to fetch accounts")
            return {
                accounts: Array.isArray(res.data) ? res.data : [],
                total: res.meta?.total ?? 0,
            }
        },
        refetchInterval,
        refetchIntervalInBackground: false,
    })
}

export function useAccountCounts() {
    return useQuery({
        queryKey: queryKeys.accountCounts(),
        queryFn: async () => {
            const res = await getAccountCounts()
            if (!res.success) throw new Error(res.error || "Failed to fetch counts")
            return res.data!
        },
    })
}

// ==================== Mutations ====================

export function useDeleteAccountMutation() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await deleteAccountAdmin(id)
            if (!res.success) throw new Error(res.error || "Failed to delete account")
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.accountList.accountDeleted"))
            queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}

export function useDisableAccountMutation() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await disableAccount(id)
            if (!res.success) throw new Error("Failed to disable account")
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.accountList.accountDisabled"))
            queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}

export function useEnableAccountMutation() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await enableAccount(id)
            if (!res.success) throw new Error("Failed to enable account")
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.accountList.accountEnabled"))
            queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}

export function useSyncAccountMutation() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await syncAccountStats(id)
            if (!res.success) throw new Error(res.error || "Failed to sync account")
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.accountList.syncRequested"))
            queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}

export function useCopyAccountLink() {
    return useMutation({
        mutationFn: async (id: number) => {
            const res = await getAccountLink(id)
            if (!res.success || !res.data?.link) throw new Error("Failed to get link")
            if (!(await copyToClipboard(res.data.link))) throw new Error(i18n.t("common:copy.failed"))
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.accountList.subscriptionLinkCopied"))
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}

export function useUpdateAccountMutation() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, data }: { id: number; data: UpdateAccountRequest }) => {
            const res = await updateAccount(id, data)
            if (!res.success) throw new Error(res.error || "Failed to update account")
        },
        onSuccess: () => {
            toast.success(i18n.t("lib:toast.accountList.accountUpdated"))
            queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}

export type BulkAccountAction = "sync" | "disable" | "enable" | "delete"

export function useBulkAccountAction() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ action, ids }: { action: BulkAccountAction; ids: number[] }) => {
            const actionFn = {
                sync: (id: number) => syncAccountStats(id),
                disable: (id: number) => disableAccount(id),
                enable: (id: number) => enableAccount(id),
                delete: (id: number) => deleteAccountAdmin(id),
            }[action]

            const results = await Promise.allSettled(ids.map(id => actionFn(id)))
            const succeeded = results.filter(r => r.status === "fulfilled").length
            const failed = results.filter(r => r.status === "rejected").length
            return { succeeded, failed }
        },
        onSuccess: (data, { action }) => {
            if (data.failed > 0) {
                toast.warning(i18n.t("lib:toast.bulk.partial", { action: i18n.t(`lib:toast.bulk.action.${action}`, { defaultValue: action }), succeeded: data.succeeded, failed: data.failed }))
            } else {
                toast.success(i18n.t("lib:toast.bulk.done", { action: i18n.t(`lib:toast.bulk.action.${action}`, { defaultValue: action }), succeeded: data.succeeded }))
            }
            queryClient.invalidateQueries({ queryKey: queryKeys.accounts })
        },
        onError: (error: Error) => {
            toast.error(error.message)
        },
    })
}
