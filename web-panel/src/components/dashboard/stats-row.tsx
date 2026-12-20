import { useTranslation } from "react-i18next"
import { KpiCard } from "@/components/ui/kpi-card"
import { Skeleton } from "@/components/ui/skeleton"
import {
    HiOutlineUsers,
    HiOutlineGlobeAlt,
    HiOutlineStatusOnline,
} from "react-icons/hi"
import type { DashboardStats } from "@/lib/types"

interface StatsRowProps {
    stats: DashboardStats | undefined
    isLoading: boolean
}

export function StatsRow({ stats, isLoading }: StatsRowProps) {
    const { t } = useTranslation("dashboard")
    if (isLoading) {
        return (
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4 lg:gap-5">
                {Array.from({ length: 3 }).map((_, i) => (
                    <Skeleton key={i} className="h-24 rounded-lg" />
                ))}
            </div>
        )
    }

    if (!stats) {
        return (
            <div className="text-center py-4 text-sm text-muted-foreground">
                {t("statsRow.empty")}
            </div>
        )
    }

    return (
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4 lg:gap-5">
            <KpiCard
                title={t("statsRow.totalUsers")}
                value={stats.total_users}
                description={t("statsRow.activeUsers", { n: stats.active_users })}
                icon={HiOutlineUsers}
                variant="default"
                compact
            />
            <KpiCard
                title={t("statsRow.subscriptions")}
                value={stats.active_subscriptions}
                description={t("statsRow.expiredSubscriptions", { n: stats.expired_subscriptions })}
                icon={HiOutlineGlobeAlt}
                variant="success"
                compact
            />
            <KpiCard
                title={t("statsRow.onlineNow")}
                value={stats.online_users}
                description={t("statsRow.connectedUsers")}
                icon={HiOutlineStatusOnline}
                variant="success"
                compact
            />
        </div>
    )
}
