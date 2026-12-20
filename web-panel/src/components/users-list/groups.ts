import type { UserGroup } from "@/lib/types"

export type SortKey = "username" | "time_left" | "last_active_at" | "data_used" | "created_at"
export type SortOrder = "asc" | "desc"

export interface GroupDef {
    id: UserGroup
    sort: SortKey
    order: SortOrder
}

export const GROUPS: GroupDef[] = [
    { id: "all", sort: "created_at", order: "desc" },
    { id: "active", sort: "time_left", order: "asc" },
    { id: "ending", sort: "time_left", order: "asc" },
    { id: "lapsed", sort: "last_active_at", order: "desc" },
    { id: "never", sort: "created_at", order: "desc" },
    { id: "banned", sort: "created_at", order: "desc" },
]

export function groupDef(id: UserGroup): GroupDef {
    return GROUPS.find((g) => g.id === id) ?? GROUPS[0]
}

/** The direction a column sorts in on its first click. */
export const NATURAL_ORDER: Record<SortKey, SortOrder> = {
    username: "asc", time_left: "asc", last_active_at: "desc", data_used: "desc", created_at: "desc",
}

/** The phone sort menu's keys, in order. */
export const SORT_KEYS_MENU: SortKey[] = ["created_at", "username", "time_left", "last_active_at", "data_used"]

/** Groups where nobody has an active subscription, so "time left" can't sort. */
export const NO_TIME_LEFT: UserGroup[] = ["lapsed", "never", "banned"]
