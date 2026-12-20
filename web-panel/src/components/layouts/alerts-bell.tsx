import { useMemo } from "react"
import { useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import { formatDistanceToNow } from "date-fns"
import { faIR } from "date-fns/locale"
import { useTranslation } from "react-i18next"
import { NotificationBell, type NotificationItem } from "@nasnet-community/ui"
import { listAlertEvents, type AlertEvent } from "@/lib/api/alerts"
import { alertKeys } from "@/lib/queries/use-alerts"
import { unreadIds } from "@/lib/alerts-unread"
import { useAlertsReadStore } from "@/store/alerts-read-store"
import { ALERTS_ITEM } from "./nav-config"

const LIMIT = 20

/** Bell at the top right: unread alerts still firing as the count, the latest events in its panel. */
export function AlertsBell() {
    const navigate = useNavigate()
    const { t, i18n } = useTranslation("layout")
    const fa = i18n.resolvedLanguage === "fa"
    const { data: events = [], isLoading } = useQuery<AlertEvent[]>({
        queryKey: alertKeys.events(LIMIT),
        queryFn: async () => {
            const res = await listAlertEvents(LIMIT)
            if (!res.success) throw new Error(res.error || "Failed to fetch alert events")
            return res.data || []
        },
        refetchInterval: 60_000,
    })

    const readIds = useAlertsReadStore((st) => st.readIds)
    const { items, firing } = useMemo(() => {
        const unread = unreadIds(events, readIds)
        const sorted = [...events].sort((a, b) => b.created_at.localeCompare(a.created_at))
        const items: NotificationItem[] = sorted.map((e) => ({
            id: String(e.id),
            title: e.status === "resolved" ? t("alerts.resolved", { title: e.title }) : e.title,
            message: e.message,
            time: formatDistanceToNow(new Date(e.created_at), { addSuffix: true, locale: fa ? faIR : undefined }),
            unread: unread.has(e.id),
        }))
        return { items, firing: unread.size }
    }, [events, readIds, t, fa])

    return (
        <NotificationBell
            items={items}
            unreadCount={firing}
            loading={isLoading}
            viewAllHref={ALERTS_ITEM.href}
            onItemClick={() => navigate(ALERTS_ITEM.href)}
            labels={{
                title: t("alerts.title"),
                button: firing ? t("alerts.buttonFiring", { count: firing }) : t("alerts.button"),
                unread: (n) => t("alerts.firing", { count: n }),
                empty: t("alerts.empty"),
                viewAll: t("alerts.viewAll"),
            }}
        />
    )
}
