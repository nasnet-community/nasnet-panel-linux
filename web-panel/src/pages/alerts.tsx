import { useMemo } from "react"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { AlertTriangle, Check, CheckCheck, CheckCircle2, Clock } from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn, formatRelativeTime } from "@/lib/utils"
import { useAlertRules, useAlertEvents } from "@/lib/queries"
import type { AlertRule, AlertEvent } from "@/lib/api/alerts"
import { unreadIds } from "@/lib/alerts-unread"
import { useAlertsReadStore } from "@/store/alerts-read-store"

export default function AlertsPage() {
    const { data: rules } = useAlertRules()
    const { data: events, isLoading: eventsLoading } = useAlertEvents(100)
    const { t } = useTranslation("logs")
    const readIds = useAlertsReadStore((s) => s.readIds)
    const markRead = useAlertsReadStore((s) => s.markRead)
    const unread = useMemo(() => unreadIds(events ?? [], readIds), [events, readIds])

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            <h1 className="sr-only">{t("alerts.title")}</h1>

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Clock className="w-4 h-4" /> {t("alerts.events.title")}
                    </CardTitle>
                    <CardDescription>
                        {unread.size > 0 ? t("alerts.unread", { count: unread.size }) : t("alerts.events.description")}
                    </CardDescription>
                    <CardAction>
                        <Button variant="outline" size="sm" disabled={unread.size === 0} onClick={() => markRead([...unread])}>
                            <CheckCheck className="size-4" />
                            {t("alerts.markAllRead")}
                        </Button>
                    </CardAction>
                </CardHeader>
                <CardContent>
                    {eventsLoading ? (
                        <div className="space-y-2">
                            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}
                        </div>
                    ) : events && events.length > 0 ? (
                        <EventsTimeline events={events} rules={rules ?? []} unread={unread} onRead={(id) => markRead([id])} />
                    ) : (
                        <div className="text-sm text-muted-foreground text-center py-8">
                            {t("alerts.events.empty")}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}

// ──────────────────── Events timeline ────────────────────

function EventsTimeline({ events, rules, unread, onRead }: { events: AlertEvent[]; rules: AlertRule[]; unread: Set<number>; onRead: (id: number) => void }) {
    const { t } = useTranslation("logs")
    const ruleById = useMemo(() => {
        const m = new Map<number, AlertRule>()
        for (const r of rules) m.set(r.id, r)
        return m
    }, [rules])

    return (
        <div className="divide-y divide-border/40">
            {events.map((ev) => {
                const rule = ruleById.get(ev.rule_id)
                const isUnread = unread.has(ev.id)
                const Icon = ev.status === "fired" ? AlertTriangle : CheckCircle2
                const iconClass = ev.status === "fired" ? "text-destructive-text" : "text-success-text"
                return (
                    <div key={ev.id} className={cn("group flex items-start gap-3 rounded-md px-2 py-3", isUnread && "bg-surface-alt/60")}>
                        <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconClass}`} />
                        <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                                <span className={cn("text-sm", isUnread ? "font-semibold" : "font-medium")}>{ev.title}</span>
                                {rule && <Badge variant="outline" className="text-[11px]">{rule.name}</Badge>}
                                <Badge
                                    variant={ev.status === "fired" ? "danger" : "success"}
                                    className="text-[11px]"
                                >
                                    {ev.status === "fired" ? t("alerts.status.fired") : ev.status === "resolved" ? t("alerts.status.resolved") : ev.status}
                                </Badge>
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-line">{ev.message}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                            {isUnread && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                                    onClick={() => onRead(ev.id)}
                                >
                                    <Check className="size-3.5" />
                                    {t("alerts.markRead")}
                                </Button>
                            )}
                            {isUnread && <span className="size-2 rounded-full bg-destructive" role="img" aria-label={t("alerts.unreadDot")} />}
                            <span className="text-xs text-muted-foreground">
                                {formatRelativeTime(ev.created_at)}
                            </span>
                        </div>
                    </div>
                )
            })}
        </div>
    )
}
