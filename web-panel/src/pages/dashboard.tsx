import { useTranslation } from "react-i18next"
import { BandSkeleton } from "@/components/dashboard/band"
import { HeroSkeleton, PAGE } from "@/components/dashboard/parts"
import { RouterDashboard } from "@/components/dashboard/router-dashboard"
import { ServerDashboard } from "@/components/dashboard/server-dashboard"
import { Late } from "@/components/motion"
import { useMode } from "@/lib/queries"

export default function DashboardPage() {
    const { t } = useTranslation("dashboard")
    const { role, mode, known } = useMode()
    if (!known) return <Late className={PAGE}><HeroSkeleton role={role} /><BandSkeleton rows={role === "server" ? 1 : 2} /></Late>
    return (
        <div aria-label={t("title")} role="region">
            {role === "server" ? <ServerDashboard mode={mode} /> : <RouterDashboard mode={mode} />}
        </div>
    )
}
