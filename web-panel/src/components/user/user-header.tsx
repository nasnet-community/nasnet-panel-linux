import { ArrowLeft, Ban, Calendar, Copy, Hash, Languages, MoreHorizontal, Pencil, Send, ShieldCheck, ShieldOff } from "lucide-react"
import { useNavigate } from "react-router"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { toast } from "@/lib/toast"
import { Button } from "@/components/ui/button"
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ActorAt, UserDetails } from "@/lib/types"
import { copyToClipboard, cn } from "@/lib/utils"
import { fmtUTC } from "@/components/access-history/format"
import { dateLocales, displayName, fmtDay, languageName, telegramLink } from "./format"
import { Tag } from "./subscription-panel"
import { lastUsersListUrl } from "@/components/users-list/last-view"

export interface HeaderActions {
    onEditTelegramId: () => void
    onToggleAdmin: () => void
    onBan: () => void
    onUnban: () => void
}

async function copyTelegramId(id: number) {
    await copyToClipboard(String(id))
    toast.success(i18n.t("users:actions.telegramIdCopied"))
}

export function UserHeader({ user, busy, actions }: {
    user: UserDetails
    busy: boolean
    actions: HeaderActions
}) {
    const { t } = useTranslation("users")
    const navigate = useNavigate()
    const name = displayName(user)
    const tg = telegramLink(user)
    const showHandle = !!user.username && name !== `@${user.username}`
    const joined = new Date(user.created_at).toLocaleDateString(dateLocales(), { month: "short", day: "numeric", year: "numeric" })

    const back = (
        <Button variant="ghost" size="icon" onClick={() => navigate(lastUsersListUrl())} aria-label={t("header.back")} className="-ms-2.5 size-10 shrink-0 text-muted-foreground sm:size-9">
            <ArrowLeft className="size-[18px] rtl:rotate-180" />
        </Button>
    )
    const avatar = (
        <span className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold sm:size-10 sm:text-[15px]">
            {name.replace(/^@/, "").charAt(0).toUpperCase()}
        </span>
    )
    const badges = (
        <>
            {user.is_banned && <Tag kind="bad"><Ban className="size-3" />{t("list.banned")}</Tag>}
            {user.is_admin && <Tag kind="muted" className="border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300">{t("header.botAdmin")}</Tag>}
        </>
    )
    const idButton = user.telegram_id > 0 ? (
        <button type="button" onClick={() => copyTelegramId(user.telegram_id)} title={t("rowMenu.copyTelegramId")} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Hash className="size-3" /><span dir="ltr" className="font-mono">{user.telegram_id}</span><Copy className="size-3 opacity-70" />
        </button>
    ) : <span className="whitespace-nowrap">{t("header.noTelegramId")}</span>
    const menu = (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="size-10 sm:size-8" aria-label={t("header.moreActions")} disabled={busy}>
                    <MoreHorizontal className="size-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
                {user.telegram_id > 0 && <DropdownMenuItem onClick={() => copyTelegramId(user.telegram_id)}><Copy className="me-2 size-4" />{t("rowMenu.copyTelegramId")}</DropdownMenuItem>}
                <DropdownMenuItem onClick={actions.onEditTelegramId}><Pencil className="me-2 size-4" />{t("header.editTelegramId")}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={actions.onToggleAdmin}>
                    {user.is_admin ? <><ShieldOff className="me-2 size-4" />{t("header.removeAdmin")}</> : <><ShieldCheck className="me-2 size-4" />{t("header.makeAdmin")}</>}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {user.is_banned
                    ? <DropdownMenuItem onClick={actions.onUnban}><Ban className="me-2 size-4" />{t("header.unbanUser")}</DropdownMenuItem>
                    : <DropdownMenuItem onClick={actions.onBan} className="text-red-600 focus:text-red-600 dark:text-red-400"><Ban className="me-2 size-4" />{t("header.banUser")}</DropdownMenuItem>}
            </DropdownMenuContent>
        </DropdownMenu>
    )
    const message = tg ? (
        <Button asChild size="sm" className="h-10 w-10 gap-1.5 px-0 sm:h-8 sm:w-auto sm:px-3.5" aria-label={t("rowMenu.messageOnTelegram")}>
            <a href={tg} target="_blank" rel="noreferrer"><Send className="size-4 sm:size-3.5" /><span className="hidden sm:inline">{t("header.message")}</span></a>
        </Button>
    ) : null

    return (
        <header className="border-b border-border px-4 py-2.5 sm:px-6 sm:py-3.5">
            {/* Phone */}
            <div className="flex flex-col gap-2 sm:hidden">
                <div className="flex items-center gap-2">
                    {back}
                    {avatar}
                    <h1 className="min-w-0 flex-1 truncate text-[17px] font-bold leading-tight">{name}</h1>
                    {message}
                    {menu}
                </div>
                <div className="flex items-center justify-between gap-2.5 ps-8">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
                        {showHandle && <span dir="ltr" className="whitespace-nowrap">@{user.username}</span>}
                        {idButton}
                        {badges}
                    </div>
                </div>
            </div>

            {/* Desktop */}
            <div className="hidden items-center justify-between gap-4 sm:flex">
                <div className="flex min-w-0 items-center gap-3">
                    {back}
                    {avatar}
                    <div className="flex min-w-0 flex-col gap-[3px]">
                        <div className="flex min-w-0 items-center gap-2">
                            <h1 className="truncate text-lg font-bold leading-tight tracking-tight">{name}</h1>
                            {showHandle && <span dir="ltr" className="shrink-0 text-sm text-muted-foreground">@{user.username}</span>}
                            {badges}
                        </div>
                        <div className="flex items-center gap-4 text-[13px] text-muted-foreground">
                            {idButton}
                            <span className="inline-flex items-center gap-1.5"><Languages className="size-3" />{languageName(user.language)}</span>
                            <span className="inline-flex items-center gap-1.5" title={fmtUTC(user.created_at)}><Calendar className="size-3" />{t("header.customerSince", { date: joined })}</span>
                        </div>
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {message}
                    {menu}
                </div>
            </div>
        </header>
    )
}

/** Full-width strip under the header while the user is banned. */
export function BannedStrip({ ban, pausedIds, onUnban, busy }: { ban?: ActorAt; pausedIds: number[]; onUnban: () => void; busy: boolean }) {
    const { t } = useTranslation("users")
    const when = ban
        ? ban.actor ? t("banned.onBy", { date: fmtDay(ban.at), actor: ban.actor }) : t("banned.on", { date: fmtDay(ban.at) })
        : t("list.banned")
    const paused = pausedIds.length
        ? t("banned.paused", { count: pausedIds.length, ids: pausedIds.map(id => `#${id}`).join(", ") })
        : t("banned.nonePaused")
    return (
        <div role="status" className="flex flex-col gap-3 border-b border-red-500/30 bg-red-500/[0.08] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="flex items-start gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-red-500/15 text-red-600 dark:text-red-400"><Ban className="size-[15px]" /></span>
                <div className="flex flex-col gap-px">
                    <span className={cn("text-sm font-semibold text-red-700 dark:text-red-200")} title={ban ? fmtUTC(ban.at) : undefined}>{when}</span>
                    <span className="text-[13px] text-foreground/80">{t("banned.effect", { paused })}</span>
                </div>
            </div>
            <Button variant="outline" size="sm" className="h-10 shrink-0 border-red-500/45 bg-transparent text-red-700 hover:bg-red-500/10 sm:h-8 dark:text-red-200" onClick={onUnban} disabled={busy}>
                {t("actions.unban")}
            </Button>
        </div>
    )
}
