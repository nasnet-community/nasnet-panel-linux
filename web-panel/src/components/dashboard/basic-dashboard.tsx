import { useTranslation } from "react-i18next"
import { isLocalNode } from "@/lib/node-kind"
import { useDashboardStats, useMode, useNodes } from "@/lib/queries"
import type { Node } from "@/lib/types"
import type { PanelRole } from "@/lib/types/setup"
import { Skeleton } from "@/components/ui/skeleton"
import { serverName } from "./names"
import { Card, Lead, PathRow } from "./parts"

/** For a panel from before the overview: who is on, and which servers work. */
export function BasicDashboard({ role }: { role: PanelRole }) {
    const { t } = useTranslation("dashboard")
    const { mode } = useMode()
    const { data: stats } = useDashboardStats()
    const { data: nodes, isPending } = useNodes(true, { poll: true })
    // In Easy a VPN server has a page of its own.
    const pageOf = (n: Node) => role === "server" && mode === "easy" && isLocalNode(n) ? "/server" : `/nodes/${n.id}`
    const count = (key: string, n: number) => t(key, { count: n, n: String(n) })
    return (
        <>
            <Lead title={t("basic.title")}>{t("basic.lead")}</Lead>
            <div className="grid items-start gap-6 lg:grid-cols-2">
                <Card title={t("basic.people")}>
                    {!stats ? <Skeleton className="my-3 h-10" /> : (
                        <ul>
                            <PathRow title={count("server.connected", stats.online_users)} sub={count("server.access", stats.active_subscriptions)} end={t("basic.open")} to="/subscriptions" />
                            {stats.expired_subscriptions > 0 && <PathRow title={count("basic.ended", stats.expired_subscriptions)} sub={t("basic.endedSub")} end={t("basic.open")} to="/subscriptions" />}
                        </ul>
                    )}
                </Card>
                <Card title={t("basic.servers")}>
                    {isPending ? <Skeleton className="my-3 h-10" /> : (
                        <ul>
                            {(nodes ?? []).map((n) => {
                                const state = n.maintenance_mode ? "maintenance" : !n.is_active ? "off" : n.is_online ? "good" : "offline"
                                return <PathRow key={n.id} title={serverName(n.name, role)} sub={n.ip} end={t(`condition.${state}`)} tone={state === "good" ? "good" : state === "offline" ? "bad" : "quiet"} to={pageOf(n)} />
                            })}
                        </ul>
                    )}
                    {nodes?.length === 0 && <p className="py-2 text-sm text-text-secondary">{t("basic.noServers")}</p>}
                </Card>
            </div>
        </>
    )
}
