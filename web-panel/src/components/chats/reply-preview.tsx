import { X, CornerUpLeft } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ChatMessage } from "@/lib/api/chat"

interface Props {
    target: ChatMessage
    onClear: () => void
    selfReactor?: "user" | "admin"
}

export function ReplyPreview({ target, onClear, selfReactor }: Props) {
    const { t } = useTranslation("chats")
    const senderIsMe = selfReactor && target.sender_type === selfReactor
    const replyingTo = senderIsMe
        ? t("reply.toSelf")
        : target.sender_type === "admin"
        ? t("reply.toAdmin")
        : t("reply.toUser")
    return (
        <div className="flex items-start gap-2 px-3 py-2 border-t border-border bg-muted/40">
            <CornerUpLeft className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground rtl:-scale-x-100" />
            <div className="flex-1 min-w-0">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    {replyingTo}
                </div>
                <div className="text-xs truncate" dir="auto">{target.content}</div>
            </div>
            <button onClick={onClear} className="text-muted-foreground hover:text-foreground" aria-label={t("reply.cancel")}>
                <X className="h-4 w-4" />
            </button>
        </div>
    )
}
