import { useRef, type ReactNode } from "react"
import { useNavigate } from "react-router"
import { useTranslation } from "react-i18next"
import { DataTable, type DataTableColumn } from "@nasnet-community/ui"
import { dateLocales, fmtDay } from "@/components/user/format"
import { getApiBaseUrl } from "@/lib/config"
import { cn } from "@/lib/utils"
import type { UserGroup, UserListItem } from "@/lib/types"
import { Figure, LastSeenCell, SubscriptionCell, UserCell } from "./cells"
import { gb, listName } from "./format"
import { NO_TIME_LEFT, type SortKey, type SortOrder } from "./groups"
import { RowMenu, TelegramButton, type UserRowActions } from "./row-actions"

export interface UsersTableProps {
    users: UserListItem[]
    loading: boolean
    skeletonRows: number
    group: UserGroup
    sort: SortKey
    order: SortOrder
    onSort: (key: SortKey) => void
    selected: ReadonlyMap<number, boolean>
    onToggle: (user: UserListItem) => void
    onTogglePage: (users: UserListItem[], select: boolean) => void
    actions: UserRowActions
    empty: ReactNode
}

// Banned users stay listed but faded.
const fade = (u: UserListItem, node: ReactNode) => <div className={cn(u.is_banned && "opacity-60")}>{node}</div>

/** The Users list on nasnet-ui's DataTable; sorting happens on the server. */
export function UsersTable(p: UsersTableProps) {
    const { t } = useTranslation("users")
    const navigate = useNavigate()
    const byId = new Map(p.users.map((u) => [String(u.id), u]))
    const timeSortable = !NO_TIME_LEFT.includes(p.group)

    const columns: DataTableColumn<UserListItem>[] = [
        { key: "username", header: t("columns.user"), sortValue: (u) => u.username, cell: (u) => fade(u, <UserCell user={u} />) },
        {
            key: "time_left", header: t("columns.subscription"), width: "31%",
            sortValue: timeSortable ? () => 0 : undefined, cell: (u) => fade(u, <SubscriptionCell user={u} />),
        },
        { key: "last_active_at", header: t("columns.seen"), sortValue: () => 0, cell: (u) => fade(u, <LastSeenCell user={u} />) },
        {
            key: "data_used", header: t("columns.data"), align: "end", hideBelow: "lg", sortValue: () => 0,
            cell: (u) => fade(u, <Figure value={u.total_subscriptions > 0 ? `${gb(u.data_used)} GB` : null} />),
        },
        {
            key: "created_at", header: t("columns.joined"), hideBelow: "lg", sortValue: () => 0,
            cell: (u) => (
                <span className={cn("text-[13px] text-muted-foreground", u.is_banned && "opacity-60")} title={new Date(u.created_at).toLocaleString(dateLocales())}>
                    {fmtDay(u.created_at)}
                </span>
            ),
        },
        {
            key: "actions", header: <span className="sr-only">{t("columns.actions")}</span>, width: "72px",
            cell: (u) => (
                <div className="group flex items-center justify-end gap-0.5">
                    <TelegramButton user={u} />
                    <RowMenu user={u} actions={p.actions} />
                </div>
            ),
        },
    ]

    // DataTable's row click also fires for buttons and links inside the row; skip those.
    const skipNext = useRef(false)
    const openUser = (u: UserListItem) => {
        if (skipNext.current) { skipNext.current = false; return }
        navigate(`/users/${u.id}`)
    }
    const INTERACTIVE = "a, button, input, label, [role=checkbox], [role=menuitem]"

    return (
        <div
            onClickCapture={(e) => {
                const target = e.target as HTMLElement
                skipNext.current = !!target.closest(INTERACTIVE)
                if (skipNext.current || !(e.metaKey || e.ctrlKey)) return
                // Ctrl/⌘-click opens the user in a new tab, as a link would.
                const tr = target.closest("tbody tr")
                const index = tr ? Array.from(tr.parentElement!.children).indexOf(tr) : -1
                const u = p.users[index]
                if (!u) return
                skipNext.current = true
                window.open(`${getApiBaseUrl()}/users/${u.id}`, "_blank", "noopener")
            }}
        >
            <DataTable
                columns={columns}
                rows={p.users}
                rowKey={(u) => String(u.id)}
                sort={{ key: p.sort, direction: p.order }}
                manualSort
                onSortChange={(next) => p.onSort((next?.key ?? p.sort) as SortKey)}
                onRowClick={openUser}
                selected={new Set([...p.selected.keys()].map(String))}
                onSelectedChange={(next) => {
                    const added = p.users.filter((u) => next.has(String(u.id)) && !p.selected.has(u.id))
                    const removed = p.users.filter((u) => !next.has(String(u.id)) && p.selected.has(u.id))
                    if (added.length > 1 || removed.length > 1) p.onTogglePage(added.length ? added : removed, added.length > 0)
                    else {
                        const one = added[0] ?? removed[0]
                        if (one) p.onToggle(one)
                    }
                }}
                loading={p.loading}
                loadingRows={p.skeletonRows}
                empty={p.empty}
                caption={t("page.title")}
                labels={{
                    selectAll: t("columns.selectAll"),
                    selectRow: (key) => t("columns.select", { name: byId.has(key) ? listName(byId.get(key)!) : key }),
                }}
            />
        </div>
    )
}
