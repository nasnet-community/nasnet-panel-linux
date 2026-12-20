import { useState } from "react"
import { Copy, Pin, PinOff, Pencil, Trash2, Reply, Smile } from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import {
    usePinMessage,
    useUnpinMessage,
    useEditMessage,
    useDeleteMessage,
} from "@/lib/queries/use-chat"
import { EditMessageDialog } from "./edit-message-dialog"
import { DeleteMessageDialog } from "./delete-message-dialog"
import { MessageActionsSheet, type MessageAction } from "./message-actions-sheet"
import { useLongPress } from "@/lib/hooks/use-long-press"
import type { ChatMessage } from "@/lib/api/chat"

interface Props {
    message: ChatMessage
    subscriptionId: number
    isMine: boolean
    onQuote?: (m: ChatMessage) => void
    onReact?: (messageId: number) => void
    children: React.ReactNode
}

export function MessageToolbar({ message, subscriptionId, isMine, onQuote, onReact, children }: Props) {
    const { t } = useTranslation("chats")
    const [editOpen, setEditOpen] = useState(false)
    const [delOpen, setDelOpen] = useState(false)
    const [sheetOpen, setSheetOpen] = useState(false)
    const pin = usePinMessage()
    const unpin = useUnpinMessage()
    const edit = useEditMessage(subscriptionId)
    const del = useDeleteMessage(subscriptionId)

    const actions: MessageAction[] = [
        {
            label: t("toolbar.copy"),
            icon: <Copy className="h-4 w-4" />,
            onSelect: () => {
                void copyToClipboard(message.content).then((ok) => (ok ? toast.success(t("toolbar.copied")) : toast.error(t("toolbar.copyFailed"))))
            },
        },
        ...(onQuote
            ? [{ label: t("toolbar.reply"), icon: <Reply className="h-4 w-4" />, onSelect: () => onQuote(message) }]
            : []),
        ...(onReact
            ? [{ label: t("toolbar.react"), icon: <Smile className="h-4 w-4" />, onSelect: () => onReact(message.id) }]
            : []),
        {
            label: message.is_pinned ? t("toolbar.unpin") : t("toolbar.pin"),
            icon: message.is_pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
            onSelect: () =>
                message.is_pinned
                    ? unpin.mutate({ subscriptionId, messageId: message.id })
                    : pin.mutate({ subscriptionId, messageId: message.id }),
        },
        ...(isMine
            ? [
                  { label: t("toolbar.edit"), icon: <Pencil className="h-4 w-4" />, onSelect: () => setEditOpen(true) },
                  {
                      label: t("toolbar.delete"),
                      icon: <Trash2 className="h-4 w-4" />,
                      danger: true,
                      onSelect: () => setDelOpen(true),
                  },
              ]
            : []),
    ]

    const longPress = useLongPress({ onLongPress: () => setSheetOpen(true) })

    return (
        <>
            <div
                {...longPress}
                onContextMenu={(e) => {
                    e.preventDefault()
                    setSheetOpen(true)
                }}
                onDoubleClick={() => setSheetOpen(true)}
                className="group relative"
            >
                {children}
                {/* Hover-only quick toolbar (desktop) */}
                <div
                    className={cn(
                        "hidden sm:flex absolute -top-3 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity",
                        "gap-0.5 rounded-md border border-border bg-background shadow-sm p-0.5",
                        isMine ? "end-2" : "start-2",
                    )}
                    role="toolbar"
                    aria-label={t("actions.title")}
                >
                    <button
                        className="p-1 hover:bg-muted rounded"
                        onClick={() => {
                            void copyToClipboard(message.content).then((ok) => (ok ? toast.success(t("toolbar.copied")) : toast.error(t("toolbar.copyFailed"))))
                        }}
                        title={t("toolbar.copy")}
                        aria-label={t("toolbar.copy")}
                    >
                        <Copy className="h-3 w-3" />
                    </button>
                    {onReact && (
                        <button
                            className="p-1 hover:bg-muted rounded"
                            onClick={() => onReact(message.id)}
                            title={t("toolbar.react")}
                            aria-label={t("toolbar.react")}
                        >
                            <Smile className="h-3 w-3" />
                        </button>
                    )}
                    {onQuote && (
                        <button
                            className="p-1 hover:bg-muted rounded"
                            onClick={() => onQuote(message)}
                            title={t("toolbar.reply")}
                            aria-label={t("toolbar.reply")}
                        >
                            <Reply className="h-3 w-3" />
                        </button>
                    )}
                    <button
                        className="p-1 hover:bg-muted rounded"
                        onClick={() =>
                            message.is_pinned
                                ? unpin.mutate({ subscriptionId, messageId: message.id })
                                : pin.mutate({ subscriptionId, messageId: message.id })
                        }
                        title={message.is_pinned ? t("toolbar.unpin") : t("toolbar.pin")}
                        aria-label={message.is_pinned ? t("toolbar.unpin") : t("toolbar.pin")}
                    >
                        {message.is_pinned ? (
                            <PinOff className="h-3 w-3 text-primary" />
                        ) : (
                            <Pin className="h-3 w-3" />
                        )}
                    </button>
                    {isMine && (
                        <>
                            <button
                                className="p-1 hover:bg-muted rounded"
                                onClick={() => setEditOpen(true)}
                                title={t("toolbar.edit")}
                                aria-label={t("toolbar.edit")}
                            >
                                <Pencil className="h-3 w-3" />
                            </button>
                            <button
                                className="p-1 hover:bg-muted rounded text-destructive"
                                onClick={() => setDelOpen(true)}
                                title={t("toolbar.delete")}
                                aria-label={t("toolbar.delete")}
                            >
                                <Trash2 className="h-3 w-3" />
                            </button>
                        </>
                    )}
                </div>
            </div>
            <MessageActionsSheet open={sheetOpen} onOpenChange={setSheetOpen} actions={actions} />
            <EditMessageDialog
                open={editOpen}
                onOpenChange={setEditOpen}
                messageId={message.id}
                initialContent={message.content}
                onSave={(args) => edit.mutate(args, { onSuccess: () => setEditOpen(false) })}
                isPending={edit.isPending}
            />
            <DeleteMessageDialog
                open={delOpen}
                onOpenChange={setDelOpen}
                messageId={message.id}
                onConfirm={(id) => del.mutate(id, { onSuccess: () => setDelOpen(false) })}
                isPending={del.isPending}
            />
        </>
    )
}
