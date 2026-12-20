import { useState, useEffect, useRef } from "react"
import { Search, X, Loader2 } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { useSearchMessages } from "@/lib/queries/use-chat"
import { cn } from "@/lib/utils"
import { format } from "date-fns"
import { useTranslation } from "react-i18next"
import { dateLocale } from "@/i18n/format"

interface Props {
    subscriptionId: number
    onJump: (messageId: number) => void
}

export function ConversationSearch({ subscriptionId, onJump }: Props) {
    const { t } = useTranslation("chats")
    const [open, setOpen] = useState(false)
    const [q, setQ] = useState("")
    const [debounced, setDebounced] = useState("")
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        const timer = setTimeout(() => setDebounced(q), 250)
        return () => clearTimeout(timer)
    }, [q])

    useEffect(() => { if (open) inputRef.current?.focus() }, [open])

    const { data, isFetching } = useSearchMessages(subscriptionId, debounced)
    const hits = data?.hits ?? []

    if (!open) {
        return (
            <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={() => setOpen(true)}
                aria-label={t("search.open")}
                title={t("search.open")}
            >
                <Search className="h-4 w-4" />
            </Button>
        )
    }

    return (
        <div className="border-b border-border bg-background shrink-0 w-full">
            <div className="flex items-center gap-2 p-2">
                <div className="relative flex-1">
                    <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                        ref={inputRef}
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        placeholder={t("search.placeholder")}
                        className="ps-9 h-8"
                        aria-label={t("search.label")}
                    />
                    {isFetching && (
                        <Loader2 className="absolute end-2.5 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
                    )}
                </div>
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => { setOpen(false); setQ("") }}
                    aria-label={t("search.close")}
                >
                    <X className="h-4 w-4" />
                </Button>
            </div>
            {debounced.length >= 2 && (
                <div className="max-h-64 overflow-y-auto border-t border-border" role="listbox">
                    {hits.length === 0 && !isFetching && (
                        <div className="p-3 text-xs text-muted-foreground text-center">{t("search.noMatches")}</div>
                    )}
                    {hits.map((h) => (
                        <button
                            key={h.id}
                            onClick={() => { onJump(h.id); setOpen(false) }}
                            role="option"
                            aria-selected={false}
                            className={cn(
                                "w-full text-start px-3 py-2 text-xs border-b border-border/50",
                                "hover:bg-muted/60 transition-colors flex flex-col gap-0.5",
                            )}
                        >
                            <span className="text-muted-foreground">
                                {h.sender_type === "admin" ? t("sender.admin") : t("sender.user")} · {format(new Date(h.created_at), "MMM d, h:mm a", { locale: dateLocale() })}
                            </span>
                            <span className="line-clamp-2" dir="auto">{h.content}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}
