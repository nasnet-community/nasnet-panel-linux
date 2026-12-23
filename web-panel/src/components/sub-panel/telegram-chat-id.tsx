import { useState, useRef } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Card, CardContent } from "@/components/ui/card"
import { BsTelegram } from "react-icons/bs"
import { Bell, Check, Pencil, X, Loader2, Trash2, ExternalLink } from "lucide-react"
import { motion } from "framer-motion"
import { toast } from "@/lib/toast"
import { getApiBaseUrl } from '@/lib/config'
import { useTranslation } from "react-i18next"

const API_BASE_URL = getApiBaseUrl()

interface TelegramChatIdProps {
    uuid: string
    currentChatId: number
    // True when notifications reach the subscription via the owner's linked
    // Telegram account, even if no explicit per-sub chat ID is set.
    connectedViaAccount?: boolean
    botUsername?: string
}

export function TelegramChatId({ uuid, currentChatId, connectedViaAccount, botUsername }: TelegramChatIdProps) {
    const { t } = useTranslation("customer")
    const [isEditing, setIsEditing] = useState(false)
    const [value, setValue] = useState("")
    const [connecting, setConnecting] = useState(false)
    const [showManual, setShowManual] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const queryClient = useQueryClient()

    const mutation = useMutation({
        mutationFn: async (chatId: number) => {
            const res = await fetch(
                `${API_BASE_URL}/api/v1/public/sub/${uuid}/telegram-chat-id`,
                {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ chat_id: chatId }),
                }
            )
            if (!res.ok) {
                const json = await res.json().catch(() => null)
                const raw = json?.error
                let msg: string
                if (typeof raw === "string") {
                    msg = raw
                } else if (raw && typeof raw === "object") {
                    msg = (raw as { message?: string }).message || t("telegram.updateFailed")
                } else {
                    msg = t("telegram.updateFailed")
                }
                throw new Error(msg)
            }
            return res.json()
        },
        onSuccess: (_data, chatId) => {
            queryClient.invalidateQueries({ queryKey: ["sub-panel", uuid] })
            setIsEditing(false)
            setShowManual(false)
            toast.success(chatId === 0 ? t("telegram.removed") : t("telegram.updated"))
        },
        onError: (err: Error) => {
            toast.error(err.message)
        },
    })

    const handleEdit = () => {
        setValue(currentChatId > 0 ? String(currentChatId) : "")
        setIsEditing(true)
        setTimeout(() => inputRef.current?.focus(), 0)
    }

    const handleCancel = () => {
        setIsEditing(false)
        setShowManual(false)
        setValue("")
    }

    const handleSave = () => {
        const parsed = parseInt(value, 10)
        if (!value || isNaN(parsed) || parsed <= 0) {
            toast.error(t("telegram.invalid"))
            return
        }
        mutation.mutate(parsed)
    }

    const handleClear = () => {
        mutation.mutate(0)
    }

    // Connect: mint a short-lived deep link and open it. The bot binds the real
    // sender's chat ID — no copy-paste, verified.
    const handleConnect = async () => {
        setConnecting(true)
        try {
            const res = await fetch(
                `${API_BASE_URL}/api/v1/public/sub/${uuid}/telegram-link-token`,
                { method: "POST" }
            )
            const json = await res.json().catch(() => null)
            if (!res.ok || !json?.success) {
                const raw = json?.error
                const msg =
                    typeof raw === "string"
                        ? raw
                        : (raw as { message?: string })?.message || t("telegram.connectFailed")
                throw new Error(msg)
            }
            const url = json?.data?.url
            if (!url) throw new Error(t("telegram.noLink"))
            window.open(url, "_blank", "noopener,noreferrer")
        } catch (e) {
            toast.error(e instanceof Error ? e.message : t("telegram.connectFailed"))
        } finally {
            setConnecting(false)
        }
    }

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Enter") handleSave()
        if (e.key === "Escape") handleCancel()
    }

    const isSet = currentChatId > 0
    const isOn = isSet || !!connectedViaAccount
    const manualOpen = isEditing || (!isSet && showManual)

    const botLink = botUsername && (
        <a
            href={`https://t.me/${botUsername}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 dark:text-sky-400 hover:text-sky-500 transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
        >
            <span dir="ltr">@{botUsername}</span>
            <ExternalLink className="w-3 h-3" />
        </a>
    )

    return (
        <Card className="border-border/50 bg-card py-0 gap-0">
            <CardContent className="p-3.5 sm:p-4 md:p-5 space-y-3">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <Bell className="w-4 h-4 text-sky-400" />
                        <h2 className="text-sm font-medium text-muted-foreground">{t("telegram.title")}</h2>
                    </div>
                    {isOn && !manualOpen && (
                        <motion.button
                            type="button"
                            whileTap={{ scale: 0.95 }}
                            className="flex items-center gap-1.5 min-h-11 px-2 -me-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                            onClick={() => {
                                if (isSet) {
                                    handleEdit()
                                } else {
                                    setValue("")
                                    setShowManual(true)
                                    setTimeout(() => inputRef.current?.focus(), 0)
                                }
                            }}
                        >
                            <Pencil className="w-3 h-3" />
                            {t("telegram.change")}
                        </motion.button>
                    )}
                </div>

                {/* Where alerts go. The chat ID itself only matters while changing it. */}
                <div className="flex items-center gap-2.5">
                    <span className="grid place-items-center size-8 shrink-0 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400">
                        <BsTelegram className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                        <p className="text-sm font-medium">
                            {isSet ? t("telegram.onInTelegram") : connectedViaAccount ? t("telegram.onViaAccount") : t("telegram.off")}
                        </p>
                        {isOn ? (
                            botLink || <p className="text-xs text-muted-foreground font-mono">{t("telegram.chatIdValue", { id: String(currentChatId) })}</p>
                        ) : (
                            <p className="text-xs text-muted-foreground">
                                {t("telegram.offDescription")}
                            </p>
                        )}
                    </div>
                </div>

                {!isOn && !manualOpen && (
                    <div className="space-y-1">
                        {botUsername ? (
                            <motion.button
                                type="button"
                                whileTap={{ scale: 0.97 }}
                                disabled={connecting}
                                onClick={handleConnect}
                                className="w-full flex items-center justify-center gap-2 h-11 px-3 text-sm font-medium rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-400 hover:bg-sky-500/25 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60"
                            >
                                {connecting ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                    <BsTelegram className="w-4 h-4" />
                                )}
                                {t("telegram.connect")}
                            </motion.button>
                        ) : (
                            <p className="text-xs text-muted-foreground">{t("telegram.botNotConfigured")}</p>
                        )}
                        <button
                            type="button"
                            onClick={() => {
                                setValue("")
                                setShowManual(true)
                                setTimeout(() => inputRef.current?.focus(), 0)
                            }}
                            className="-ms-2 min-h-11 px-2 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                        >
                            {t("telegram.enterManually")}
                        </button>
                    </div>
                )}

                {manualOpen && (
                    <div className="space-y-1.5">
                        <label htmlFor="sub-chat-id" className="text-xs text-muted-foreground">
                            {isSet ? t("telegram.chatIdLabel") : connectedViaAccount ? t("telegram.anotherChatId") : t("telegram.chatIdLabel")}
                        </label>
                        <div className="flex items-center gap-2">
                            <input
                                ref={inputRef}
                                id="sub-chat-id"
                                type="number"
                                placeholder={t("telegram.placeholder")}
                                dir="ltr"
                                value={value}
                                onChange={(e) => setValue(e.target.value)}
                                onKeyDown={handleKeyDown}
                                disabled={mutation.isPending}
                                className="flex-1 min-w-0 h-9 px-2.5 text-sm font-mono bg-surface-alt border border-border rounded-md outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <motion.button
                                type="button"
                                whileTap={{ scale: 0.9 }}
                                disabled={mutation.isPending}
                                onClick={handleSave}
                                aria-label={t("telegram.save")}
                                className="h-9 w-9 flex items-center justify-center rounded-md bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20 transition-colors disabled:opacity-50"
                            >
                                {mutation.isPending ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                    <Check className="w-3.5 h-3.5" />
                                )}
                            </motion.button>
                            <motion.button
                                type="button"
                                whileTap={{ scale: 0.9 }}
                                disabled={mutation.isPending}
                                onClick={handleCancel}
                                aria-label={t("telegram.cancel")}
                                className="h-9 w-9 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted/50 transition-colors disabled:opacity-50"
                            >
                                <X className="w-3.5 h-3.5" />
                            </motion.button>
                        </div>
                        {isSet && (
                            <button
                                type="button"
                                disabled={mutation.isPending}
                                onClick={handleClear}
                                className="-ms-2 inline-flex items-center gap-1.5 min-h-11 px-2 text-xs font-medium text-destructive hover:text-destructive/80 rounded-md hover:bg-destructive/10 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                            >
                                <Trash2 className="w-3 h-3" />
                                {t("telegram.remove")}
                            </button>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
