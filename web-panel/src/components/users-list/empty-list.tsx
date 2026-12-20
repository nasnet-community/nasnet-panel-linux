import type { ReactNode } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Clock, Search, SlidersHorizontal, Users, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { MOD_KEY } from "@/lib/platform"
import { groupDef } from "./groups"
import { filterCount, type UsersView } from "./use-users-view"

function Empty({ icon: Icon, title, body, action }: { icon: LucideIcon; title: string; body: ReactNode; action?: ReactNode }) {
    return (
        <div className="mx-auto flex max-w-[420px] flex-col items-center gap-2.5 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-muted text-text-secondary"><Icon className="size-[18px]" /></span>
            <p className="text-[15px] font-semibold">{title}</p>
            <p className="text-[13px] leading-relaxed text-muted-foreground">{body}</p>
            {action}
        </div>
    )
}

export function EmptyList({ view, onClearSearch, onClearFilters }: { view: UsersView; onClearSearch: () => void; onClearFilters: () => void }) {
    const { t } = useTranslation("users")
    if (view.q.trim()) {
        return (
            <Empty
                icon={Search}
                title={t("empty.noMatch", { q: view.q.trim() })}
                body={<Trans t={t} i18nKey="empty.searchHelp" values={{ key: `${MOD_KEY}K` }} components={{ kbd: <kbd dir="ltr" className="rounded border border-border px-1 font-mono text-[11px]" /> }} />}
                action={<Button variant="outline" size="sm" onClick={onClearSearch}>{t("empty.clearSearch")}</Button>}
            />
        )
    }
    if (filterCount(view) > 0) {
        return <Empty icon={SlidersHorizontal} title={t("empty.noFilterMatch")} body={t("empty.loosen")} action={<Button variant="outline" size="sm" onClick={onClearFilters}>{t("empty.clearFilters")}</Button>} />
    }
    const id = groupDef(view.group).id
    return <Empty icon={view.group === "ending" ? Clock : Users} title={t(`groups.${id}.emptyTitle`)} body={t(`groups.${id}.emptyBody`)} />
}
