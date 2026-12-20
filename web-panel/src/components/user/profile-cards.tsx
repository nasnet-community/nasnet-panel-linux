import { useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Copy, Pencil } from "lucide-react"
import { toast } from "@/lib/toast"
import type { UserDetails, UserOverview } from "@/lib/types"
import { useUpdateUserNotes } from "@/lib/queries"
import { copyToClipboard } from "@/lib/utils"
import { FieldLabel } from "@/components/access-history/bits"
import { fmtAgo, fmtDayTime, fmtUTC } from "@/components/access-history/format"
import { languageName, personName } from "./format"

function CopyButton({ value, label }: { value: string; label: string }) {
    const { t } = useTranslation("users")
    return (
        <button
            type="button"
            aria-label={t("profile.copy", { label })}
            onClick={async () => { await copyToClipboard(value); toast.success(t("profile.copied", { label })) }}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            <Copy className="size-[13px]" />
        </button>
    )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="pt-0.5"><FieldLabel>{label}</FieldLabel></dt>
            <dd className="m-0 flex min-w-0 items-center gap-1.5 text-sm">{children}</dd>
        </>
    )
}

const card = "flex flex-col gap-3.5 rounded-xl border border-border bg-card p-5"

export function IdentityCard({ user, overview, onEditTelegramId }: { user: UserDetails; overview?: UserOverview; onEditTelegramId: () => void }) {
    const { t } = useTranslation("users")
    const name = personName(user)
    const lastSeen = user.last_active_at || overview?.last_seen_at
    return (
        <section aria-label={t("profile.identity")} className={card}>
            <h2><FieldLabel>{t("profile.identity")}</FieldLabel></h2>
            <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-3">
                <Row label={t("profile.telegram")}>
                    {user.username ? <><span dir="ltr" className="truncate">@{user.username}</span><CopyButton value={`@${user.username}`} label={t("profile.username")} /></> : <span className="text-muted-foreground">{t("profile.noUsername")}</span>}
                </Row>
                <Row label={t("actions.telegramId")}>
                    <span className="font-mono">{user.telegram_id > 0 ? user.telegram_id : t("profile.notSet")}</span>
                    {user.telegram_id > 0 && <CopyButton value={String(user.telegram_id)} label={t("actions.telegramId")} />}
                    <button type="button" aria-label={t("header.editTelegramId")} onClick={onEditTelegramId} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <Pencil className="size-[13px]" />
                    </button>
                </Row>
                {name && <Row label={t("profile.name")}>{name}</Row>}
                <Row label={t("profile.language")}>{languageName(user.language)}{user.language && <span className="font-mono text-muted-foreground">{user.language}</span>}</Row>
                <Row label={t("columns.joined")}><span title={fmtUTC(user.created_at)}>{fmtDayTime(user.created_at)}</span></Row>
                <Row label={t("columns.seen")}>
                    {lastSeen ? <span title={fmtUTC(lastSeen)}>{fmtAgo(lastSeen)}{overview?.last_seen_node && <span className="text-muted-foreground"> {t("profile.onNode", { node: overview.last_seen_node })}</span>}</span> : <span className="text-muted-foreground">{t("format.neverConnected")}</span>}
                </Row>
                <Row label={t("profile.userId")}><span className="font-mono">#{user.id}</span><CopyButton value={String(user.id)} label={t("profile.userId")} /></Row>
            </dl>
        </section>
    )
}

/** Admin-only notes, saved 1.5s after typing stops or on blur. */
export function NotesCard({ userId, initial }: { userId: number; initial: string }) {
    const { t } = useTranslation("users")
    const [notes, setNotes] = useState(initial)
    const [savedAt, setSavedAt] = useState<number | null>(null)
    const saved = useRef(initial)
    const current = useRef(initial)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const update = useUpdateUserNotes()

    // Take the server's copy only when nothing typed is waiting to be saved;
    // a refetch after a save must not wipe what came after it.
    useEffect(() => {
        if (current.current === saved.current) {
            setNotes(initial)
            current.current = initial
        }
        saved.current = initial
    }, [initial])
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

    const save = (value: string) => {
        if (value === saved.current) return
        saved.current = value
        update.mutate({ userId, notes: value }, { onSuccess: () => setSavedAt(Date.now()) })
    }

    return (
        <section aria-label={t("profile.notes")} className={card}>
            <div className="flex items-center justify-between">
                <label htmlFor="user-notes"><FieldLabel>{t("profile.notes")}</FieldLabel></label>
                <span className="text-[12px] text-muted-foreground">{t("profile.notesHint")}</span>
            </div>
            <textarea
                id="user-notes"
                value={notes}
                placeholder={t("profile.notesPlaceholder")}
                onChange={(e) => {
                    const v = e.target.value
                    setNotes(v)
                    current.current = v
                    if (timer.current) clearTimeout(timer.current)
                    timer.current = setTimeout(() => save(v), 1500)
                }}
                onBlur={() => { if (timer.current) clearTimeout(timer.current); save(notes) }}
                className="min-h-[220px] w-full flex-1 resize-none rounded-lg border border-border bg-surface-alt px-3 py-2.5 text-sm leading-relaxed placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="text-[12px] text-muted-foreground">
                {update.isPending ? t("profile.saving") : savedAt ? t("profile.saved", { ago: fmtAgo(savedAt) }) : t("profile.savesAsYouType")}
            </span>
        </section>
    )
}
