import { api, type ApiResponse } from "@/lib/api"
import { buildQueryString } from "./utils"
import type {
    BlockedDomainSummary,
    DashboardStats,
    XraySystemStats,
    OnlineUsersHistoryPoint,
    HourlyUsagePoint,
    ExhaustionPrediction,
} from "@/lib/types"

// ==================== Dashboard ====================

export async function getDashboardStats(): Promise<ApiResponse<DashboardStats>> {
    return api.get<DashboardStats>("/api/v1/admin/dashboard")
}

export async function getXraySystemStats(): Promise<ApiResponse<XraySystemStats>> {
    return api.get<XraySystemStats>("/api/v1/admin/xray/stats")
}

export async function getOnlineUsers(): Promise<ApiResponse<string[]>> {
    return api.get<string[]>("/api/v1/admin/users/online")
}

export async function getOnlineUsersHistory(minutes: number = 15): Promise<ApiResponse<{ points: OnlineUsersHistoryPoint[] }>> {
    return api.get<{ points: OnlineUsersHistoryPoint[] }>(`/api/v1/admin/dashboard/online-users-history?minutes=${minutes}`)
}

// ==================== Analytics ====================

export async function getBlockedDomainStats(params: { days: number; top: number }): Promise<ApiResponse<BlockedDomainSummary>> {
    return api.get<BlockedDomainSummary>(`/api/v1/admin/analytics/blocked-domains${buildQueryString(params)}`)
}

export async function getUserUsagePattern(userId: number, days: number = 7): Promise<ApiResponse<HourlyUsagePoint[]>> {
    return api.get<HourlyUsagePoint[]>(`/api/v1/admin/users/${userId}/usage-pattern?days=${days}`)
}

export async function getExhaustionPrediction(subId: number): Promise<ApiResponse<ExhaustionPrediction>> {
    return api.get<ExhaustionPrediction>(`/api/v1/admin/subscriptions/${subId}/exhaustion-prediction`)
}
