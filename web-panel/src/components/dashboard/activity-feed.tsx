import { useState, useCallback, useRef } from "react"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { intlLocale } from "@/i18n/format"
import { WidgetWrapper } from "./widget-wrapper"
import { cn } from "@/lib/utils"
import { Rss } from "lucide-react"
import { useEventListener } from "@/components/providers/events-provider"
import type { EventType, ServerEvent } from "@/lib/hooks/use-events"

interface FeedEvent {
    id: string
    type: EventType
    event: ServerEvent
    timestamp: Date
}

const EVENT_COLORS: Record<string, string> = {
    "node.online": "bg-emerald-500",
    "node.offline": "bg-red-500",
    "payment.created": "bg-amber-500",
    "payment.completed": "bg-emerald-500",
    "payment.failed": "bg-red-500",
    "subscription.created": "bg-blue-500",
    "subscription.expired": "bg-amber-500",
    "system.alert": "bg-red-500",
}

const EVENT_LABELS: Record<string, string> = {
    "node.online": "node",
    "node.offline": "node",
    "payment.created": "payment",
    "payment.completed": "payment",
    "payment.failed": "payment",
    "subscription.created": "subscription",
    "subscription.expired": "subscription",
    "subscription.expiring": "subscription",
    "system.alert": "system",
}

function formatTime(date: Date): string {
    return date.toLocaleTimeString(intlLocale(), { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
}

/** Build a human-readable message from an SSE event. Returns "" for events we skip. */
function eventToMessage(eventType: EventType, event: ServerEvent, t: TFunction<"dashboard">): string {
    const payload = event.payload as any
    switch (eventType) {
        case "node.online":
            return t("activityFeed.messages.nodeOnline", { name: payload.node_name })
        case "node.offline":
            return t("activityFeed.messages.nodeOffline", { name: payload.node_name })
        case "node.stats_updated":
            return "" // Too frequent — skip
        case "payment.created":
            return t("activityFeed.messages.paymentCreated", { amount: payload.amount, username: payload.username || t("activityFeed.messages.defaultUser") })
        case "payment.completed":
            return t("activityFeed.messages.paymentCompleted", { amount: payload.amount })
        case "payment.failed":
            return t("activityFeed.messages.paymentFailed", { amount: payload.amount })
        case "subscription.created":
            return t("activityFeed.messages.subscriptionCreated", { plan: payload.plan_name || t("activityFeed.messages.defaultPlan") })
        case "subscription.expiring":
            return t("activityFeed.messages.subscriptionExpiring", { plan: payload.plan_name || t("activityFeed.messages.defaultPlan") })
        case "subscription.expired":
            return t("activityFeed.messages.subscriptionExpired", { plan: payload.plan_name || t("activityFeed.messages.defaultPlan") })
        case "system.alert":
            return payload.title || payload.message || t("activityFeed.messages.systemAlert")
        default:
            return eventType
    }
}

interface ActivityFeedProps {
    isEditMode?: boolean
}

export function ActivityFeed({ isEditMode }: ActivityFeedProps) {
    const { t } = useTranslation("dashboard")
    const [events, setEvents] = useState<FeedEvent[]>([])
    const scrollRef = useRef<HTMLDivElement>(null)

    const addEvent = useCallback((type: EventType, event: ServerEvent) => {
        setEvents((prev) => {
            const newEvent: FeedEvent = {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                type,
                event,
                timestamp: new Date(),
            }
            const updated = [newEvent, ...prev]
            return updated.slice(0, 50) // Keep last 50 events
        })
    }, [])

    // Subscribe to the shared SSE connection from EventsProvider
    useEventListener(useCallback((eventType: EventType, event: ServerEvent) => {
        if (eventToMessage(eventType, event, t)) addEvent(eventType, event)
    }, [addEvent, t]))

    return (
        <WidgetWrapper
            title={t("widgets.activityFeed")}
            icon={<Rss className="w-4 h-4 text-emerald-500" />}
            isEditMode={isEditMode}
            headerRight={
                <span className="text-[11px] text-muted-foreground">{t("activityFeed.events", { count: events.length })}</span>
            }
            noPadding
        >
            <div ref={scrollRef} className="h-full overflow-auto">
                {events.length === 0 ? (
                    <div className="flex items-center justify-center h-full min-h-[200px] text-sm text-muted-foreground">
                        <div className="text-center">
                            <Rss className="w-8 h-8 mx-auto mb-2 opacity-30" />
                            <p>{t("activityFeed.waiting")}</p>
                            <p className="text-[11px] mt-1">{t("activityFeed.waitingHint")}</p>
                        </div>
                    </div>
                ) : (
                    <div className="divide-y divide-border/50">
                        {events.map((event) => (
                            <div
                                key={event.id}
                                className="flex items-start gap-2.5 px-4 py-2.5 hover:bg-muted/30 transition-colors animate-in fade-in slide-in-from-top-1 duration-300"
                            >
                                <div className={cn(
                                    "w-1.5 h-1.5 rounded-full mt-1.5 shrink-0",
                                    EVENT_COLORS[event.type] || "bg-muted-foreground"
                                )} />
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                            {t(`activityFeed.labels.${EVENT_LABELS[event.type] || "other"}`)}
                                        </span>
                                        <span className="text-[11px] text-muted-foreground/70 font-mono">
                                            {formatTime(event.timestamp)}
                                        </span>
                                    </div>
                                    <p className="text-xs text-foreground/90 truncate">{eventToMessage(event.type, event.event, t)}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </WidgetWrapper>
    )
}
