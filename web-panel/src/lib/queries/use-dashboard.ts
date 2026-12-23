import { useQuery } from "@tanstack/react-query"
import { getDashboardStats, getOnlineUsers, getOnlineUsersHistory } from "@/lib/api/dashboard"
import { getOnlineUsersWithIPs } from "@/lib/api/users"
import { queryKeys } from "./keys"
import { useRefreshInterval } from "@/hooks/use-refresh-interval"

// Dashboard stats query
export function useDashboardStats(enabled = true) {
    const refetchInterval = useRefreshInterval()
    return useQuery({
        queryKey: queryKeys.dashboardStats(),
        enabled,
        queryFn: async () => {
            const res = await getDashboardStats()
            if (!res.success) throw new Error(res.error || "Failed to fetch dashboard stats")
            return res.data!
        },
        refetchInterval,
        refetchIntervalInBackground: false,
    })
}

// Online users count
export function useOnlineUsers() {
    return useQuery({
        queryKey: queryKeys.onlineUsers(),
        queryFn: async () => {
            const res = await getOnlineUsers()
            if (!res.success) throw new Error(res.error || "Failed to fetch online users")
            return res.data || []
        },
        staleTime: 10 * 1000, // Refresh more frequently for real-time data
    })
}

// Online users with their connected IPs
export function useOnlineUsersWithIPs() {
    return useQuery({
        queryKey: queryKeys.onlineUsersWithIPs(),
        queryFn: async () => {
            const res = await getOnlineUsersWithIPs()
            if (!res.success) throw new Error(res.error || "Failed to fetch online users with IPs")
            return res.data || {}
        },
        staleTime: 10 * 1000,
    })
}

// Dedup'd global online-user history for sidebar sparkline.
// Backend writes one snapshot per scheduler tick (default 5s);
// we poll at 15s so we don't burn requests faster than new data arrives.
export function useOnlineUsersHistory(minutes: number = 15, enabled = true) {
    return useQuery({
        queryKey: queryKeys.onlineUsersHistory(minutes),
        enabled,
        queryFn: async () => {
            const res = await getOnlineUsersHistory(minutes)
            if (!res.success) throw new Error(res.error || "Failed to fetch online users history")
            return res.data?.points ?? []
        },
        refetchInterval: 15_000,
        staleTime: 10_000,
    })
}
