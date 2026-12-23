import { useQuery } from "@tanstack/react-query"
import {
    getBlockedDomainStats,
    getUserUsagePattern,
    getExhaustionPrediction,
} from "@/lib/api/dashboard"
import { queryKeys } from "./keys"

// The logs are added up by the hour, so asking more often brings nothing new.
export function useBlockedDomains(days: number, top: number) {
    return useQuery({
        queryKey: queryKeys.blockedDomains(days, top),
        queryFn: async () => {
            const res = await getBlockedDomainStats({ days, top })
            if (!res.success) throw new Error(res.error || "Failed to fetch blocked domains")
            return res.data!
        },
        staleTime: 5 * 60 * 1000,
        refetchInterval: 5 * 60 * 1000,
    })
}

export function useUserUsagePattern(userId: number, days = 7) {
    return useQuery({
        queryKey: queryKeys.userUsagePattern(userId, days),
        queryFn: async () => {
            const res = await getUserUsagePattern(userId, days)
            if (!res.success) throw new Error(res.error || "Failed to fetch usage pattern")
            return res.data!
        },
        staleTime: 5 * 60 * 1000,
        enabled: userId > 0,
    })
}

export function useExhaustionPrediction(subId: number, enabled = true) {
    return useQuery({
        queryKey: queryKeys.exhaustionPrediction(subId),
        queryFn: async () => {
            const res = await getExhaustionPrediction(subId)
            if (!res.success) throw new Error(res.error || "Failed to fetch exhaustion prediction")
            return res.data!
        },
        staleTime: 60 * 1000,
        enabled: enabled && subId > 0,
    })
}
