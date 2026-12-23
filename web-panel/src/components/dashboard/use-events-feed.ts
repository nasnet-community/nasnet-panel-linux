import { useQuery } from "@tanstack/react-query"
import { api, ApiError } from "@/lib/api"
import { queryKeys } from "@/lib/queries/keys"
import type { PanelRole } from "@/lib/types/setup"

export interface FeedEvent {
    at: string
    kind: string
    /** Under dashboard.json, such as "events.vpn_back". */
    text_key: string
    params: Record<string, string | number | boolean>
}

const FEED: Record<PanelRole, { url: string; key: readonly string[] }> = {
    router: { url: "/api/v1/network/events-feed", key: queryKeys.network },
    server: { url: "/api/v1/setup/server/events-feed", key: queryKeys.setup },
}

export function useEventsFeed(role: PanelRole, limit = 7) {
    return useQuery({
        queryKey: [...FEED[role].key, "events-feed", limit],
        queryFn: async () => {
            const res = await api.get<FeedEvent[]>(`${FEED[role].url}?limit=${limit}`)
            if (!res.success) throw new Error(res.error || "Failed to read the events")
            return res.data ?? []
        },
        staleTime: 15 * 1000,
        refetchInterval: 30 * 1000,
        retry: false,
    })
}

/** An older backend answers an address it doesn't know with 404 or with the panel's own page. */
export function isMissing(error: unknown): boolean {
    return error instanceof ApiError && (error.status === 404 || (error.status === 200 && error.code === "INVALID_RESPONSE"))
}
