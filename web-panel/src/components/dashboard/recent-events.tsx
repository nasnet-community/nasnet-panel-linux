import { useTranslation } from "react-i18next"
import { Loaded, Rows } from "@/components/motion"
import type { PanelRole } from "@/lib/types/setup"
import { EVENT_LOOK, eventText } from "./event-text"
import { moment } from "./format"
import { Card, PartError, RowsSkeleton, TextLink } from "./parts"
import { failed } from "./server-facts"
import { useNow } from "./use-clock"
import { useEventsFeed } from "./use-events-feed"

const SHOWN = 8

export function RecentEvents({ role, offset = 0, className }: { role: PanelRole; offset?: number; className?: string }) {
    const { t } = useTranslation("dashboard")
    const now = useNow(60_000, offset)
    const feed = useEventsFeed(role, 10)
    const rows = (feed.data ?? []).flatMap((e) => {
        const text = eventText(e, role)
        return text ? [{ ...e, text }] : []
    }).slice(0, SHOWN)
    // the same event twice in one second still needs a key of its own
    const keys = rows.map((e, i) => `${e.at} ${e.text} ${rows.slice(0, i).filter((r) => r.at === e.at && r.text === e.text).length}`)
    const wrong = failed(feed)
    return (
        <Card title={t("events.title")} right={<TextLink to="/alerts">{t("events.all")}</TextLink>} className={className}>
            <Loaded ready={!!feed.data || wrong} skeleton={<RowsSkeleton rows={SHOWN} className="h-[41px]" />}>
                {wrong && <PartError query={feed}>{t("events.error")}</PartError>}
                {feed.data && rows.length === 0 && <p className="py-2 text-sm text-text-secondary">{t("events.none")}</p>}
                <Rows as="ol" on={keys.join()}>
                    {rows.map((e, i) => {
                        const [Icon, tone] = EVENT_LOOK[e.kind]
                        return (
                            <li key={keys[i]} className="grid grid-cols-[72px_16px_minmax(0,1fr)] gap-x-2.5 border-border-subtle py-2.5 text-sm not-first:border-t">
                                <time dateTime={e.at} className="text-muted-foreground tabular-nums">{moment(e.at, now)}</time>
                                <Icon className={`mt-0.5 size-4 ${tone}`} aria-hidden />
                                <span className="min-w-0 text-pretty">{e.text}</span>
                            </li>
                        )
                    })}
                </Rows>
            </Loaded>
        </Card>
    )
}
