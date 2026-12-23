import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { settingsApi } from "@/lib/api/settings"
import { queryKeys } from "@/lib/queries/keys"
import type { NavBadgeKey } from "./nav-config"

export interface NavBadgeValue {
    count: number
    tone: "warning" | "danger"
    /** a dot instead of a number, for "there's something to see" */
    dot?: boolean
    label?: string
}

export type NavBadges = Partial<Record<NavBadgeKey, NavBadgeValue>>

export function useNavBadges(): NavBadges {
    const { t } = useTranslation("layout")
    // the Settings page asks every 30 s; from anywhere else every 5 min is plenty
    const { data: status } = useQuery({
        queryKey: queryKeys.settingsStatus(),
        queryFn: () => settingsApi.getStatus(),
        refetchInterval: 5 * 60_000,
        staleTime: 60_000,
    })
    const update = status?.hub.update
    return {
        settings: { count: update?.available ? 1 : 0, tone: "warning", dot: true, label: update?.version ? t("menu.updateAvailable", { version: update.version }) : undefined },
    }
}
