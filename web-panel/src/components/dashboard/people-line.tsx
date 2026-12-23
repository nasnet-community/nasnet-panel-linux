import { Fragment, type ReactNode } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { Users } from "lucide-react"
import { Loaded } from "@/components/motion"
import { Skeleton } from "@/components/ui/skeleton"
import { useSubscriptionCounts } from "@/lib/queries"
import type { ServerOverview } from "@/lib/types/setup"
import { useSubscriptionsStore, type StatusFilter } from "@/store/subscriptions-store"
import { PartError } from "./parts"
import { failed, peopleTotals } from "./server-facts"

/** Everybody ever added, in one sentence. Those with access are in the title already, those running out in the list above. */
export function PeopleLine({ people, listed }: { people: ServerOverview["people"]; listed: number }) {
    const { t } = useTranslation("dashboard")
    const counts = useSubscriptionCounts()
    const wrong = failed(counts)
    if (!people.total && !counts.data?.all) return null

    const words = () => {
        if (!counts.data) return wrong && <PartError query={counts}>{t("totals.error")}</PartError>
        const { all, near, ended, usedUp, paused, cancelled, everybodyIn } = peopleTotals(people, counts.data)
        const say = (key: "all" | "near" | "ended" | "usedUp" | "paused" | "cancelled", n: number) => t(`totals.${key}`, { count: n, n: String(n) })
        const parts: ReactNode[] = [
            <Only key="all"><b className="font-semibold text-foreground">{everybodyIn ? t("totals.everybody") : say("all", all)}</b></Only>,
            // a list that shows all of them has said it
            near > 0 && people.attention.length > listed && <span key="near" className="text-warning-text">{say("near", near)}</span>,
            ended > 0 && <Only key="ended" status="expired">{say("ended", ended)}</Only>,
            usedUp > 0 && <Only key="usedUp" usedUp>{say("usedUp", usedUp)}</Only>,
            paused > 0 && <Only key="paused" status="paused">{say("paused", paused)}</Only>,
            cancelled > 0 && <Only key="cancelled" status="cancelled">{say("cancelled", cancelled)}</Only>,
        ].filter(Boolean)
        return <p>{parts.map((part, i) => <Fragment key={i}>{i > 0 && t("totals.and")}{part}</Fragment>)}</p>
    }
    return (
        <div className="flex items-start gap-2.5 text-sm text-text-secondary">
            <Users className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1"><Loaded ready={!!counts.data || wrong} skeleton={<Skeleton className="my-0.5 h-4 w-52 max-w-full" />}>{words()}</Loaded></div>
        </div>
    )
}

/** Opens the list with only these people in it. */
function Only({ status = "all", usedUp, children }: { status?: StatusFilter; usedUp?: boolean; children: ReactNode }) {
    const filter = () => {
        const list = useSubscriptionsStore.getState()
        list.clearAdvancedFilters()
        list.setSearch("")
        list.setStatus(status)
        if (usedUp) list.setExhaustedFilter("true")
    }
    return <Link to="/subscriptions" onClick={filter} className="hover:underline">{children}</Link>
}
