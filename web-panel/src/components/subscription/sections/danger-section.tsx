import { useState, useRef, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { Ban, History, Pause, Play, RefreshCw, Trash2, Eye, EyeOff, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import type { Subscription } from "@/lib/types"
import type { SubscriptionDerived } from "@/lib/subscription-derived"
import { SectionHeader } from "./section-header"

type PanelPwMode = "default" | "custom" | "disabled"

interface DangerSectionProps {
    /** security: only the panel password setting (shown as a tab). actions: only the action tiles. Both when unset. */
    part?: "security" | "actions"
    subscription: Subscription
    derived: SubscriptionDerived
    onPauseResume: () => void
    /** Opens the access history; its tile sits next to Pause. */
    onAccessHistory: () => void
    onReset: () => void
    onRevoke: () => void
    onDelete: () => void
    onSetPanelPassword: (mode: PanelPwMode, password?: string) => void
    mutationsPending: {
        pauseResume: boolean
        reset: boolean
        revoke: boolean
        delete: boolean
        panelPassword: boolean
    }
}

export function DangerSection({
    part,
    subscription,
    derived,
    onPauseResume,
    onAccessHistory,
    onReset,
    onRevoke,
    onDelete,
    onSetPanelPassword,
    mutationsPending,
}: DangerSectionProps) {
    const { t } = useTranslation("subscriptions")
    const initialMode: PanelPwMode = subscription.panel_password_mode || "default"
    const [panelPwMode, setPanelPwMode] = useState<PanelPwMode>(initialMode)
    const [panelPwValue, setPanelPwValue] = useState("")
    const [showPanelPw, setShowPanelPw] = useState(false)
    const radioRefs = useRef<Array<HTMLButtonElement | null>>([])

    useEffect(() => {
        setPanelPwMode(subscription.panel_password_mode || "default")
        setPanelPwValue("")
        setShowPanelPw(false)
    }, [subscription.id, subscription.panel_password_mode])

    const modes: { value: PanelPwMode; label: string; hint: string }[] = [
        { value: "default", label: t("danger.modeDefault"), hint: t("danger.modeDefaultHint") },
        { value: "custom", label: t("danger.modeCustom"), hint: t("danger.modeCustomHint") },
        { value: "disabled", label: t("danger.modeDisabled"), hint: t("danger.modeDisabledHint") },
    ]

    const handleModeChange = (mode: PanelPwMode) => {
        setPanelPwMode(mode)
        if (mode !== "custom") {
            setPanelPwValue("")
            onSetPanelPassword(mode)
        }
    }

    const handleRadioKeyDown = (e: React.KeyboardEvent, idx: number) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault()
            const next = (idx + 1) % modes.length
            radioRefs.current[next]?.focus()
            handleModeChange(modes[next].value)
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
            e.preventDefault()
            const prev = (idx - 1 + modes.length) % modes.length
            radioRefs.current[prev]?.focus()
            handleModeChange(modes[prev].value)
        }
    }

    return (
        // With part="actions" the tiles join the parent's row (the copy-link row), so no wrappers of their own.
        <div className={part === "actions" ? "contents" : "space-y-4"}>
        {part !== "actions" && (
        <>
        {/* Panel Security */}
        <div className="space-y-1.5">
            {part !== "security" && <SectionHeader>{t("danger.panelSecurity")}</SectionHeader>}
            <div
                className="flex gap-1 p-0.5 rounded-md bg-muted/50 border"
                role="radiogroup"
                aria-label={t("danger.panelPasswordMode")}
            >
                {modes.map((mode, idx) => (
                    <button
                        key={mode.value}
                        ref={(el) => { radioRefs.current[idx] = el }}
                        type="button"
                        role="radio"
                        aria-checked={panelPwMode === mode.value}
                        tabIndex={panelPwMode === mode.value ? 0 : -1}
                        className={cn(
                            "flex-1 px-2 py-1 rounded text-xs font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            panelPwMode === mode.value
                                ? "bg-background shadow-sm text-foreground"
                                : "text-muted-foreground hover:text-foreground",
                        )}
                        onClick={() => handleModeChange(mode.value)}
                        onKeyDown={(e) => handleRadioKeyDown(e, idx)}
                    >
                        {mode.label}
                    </button>
                ))}
            </div>
            {panelPwMode === "custom" && (
                <div className="flex gap-1.5 items-center mt-1.5">
                    <div className="relative flex-1">
                        <Input
                            type={showPanelPw ? "text" : "password"}
                            value={panelPwValue}
                            onChange={(e) => setPanelPwValue(e.target.value)}
                            placeholder={t("danger.enterPassword")}
                            className="h-7 text-sm pe-8"
                            aria-label={t("danger.customPanelPassword")}
                        />
                        <button
                            type="button"
                            className="absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                            onClick={() => setShowPanelPw(!showPanelPw)}
                            tabIndex={-1}
                            aria-label={showPanelPw ? t("danger.hidePassword") : t("danger.showPassword")}
                        >
                            {showPanelPw ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                        </button>
                    </div>
                    <Button
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => {
                            if (panelPwValue.trim()) {
                                onSetPanelPassword("custom", panelPwValue.trim())
                                setPanelPwValue("")
                            }
                        }}
                        disabled={mutationsPending.panelPassword || !panelPwValue.trim()}
                    >
                        {mutationsPending.panelPassword ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                            t("actions.save")
                        )}
                    </Button>
                </div>
            )}
            <p className="text-[11px] text-muted-foreground">
                {modes.find((m) => m.value === panelPwMode)?.hint}
            </p>
        </div>
        </>
        )}

            {part !== "security" && (
            <>
            {/* Pause/Resume, Access history, Reset data, Revoke and Delete as tiles with big icons. */}
            <div className={part === "actions" ? "contents" : "grid grid-cols-3 gap-2 sm:grid-cols-5"}>
                <Button
                    variant={derived.isActive ? "outline" : "default"}
                    size="sm"
                    className="h-20 w-full min-w-0 flex-col gap-1.5 whitespace-normal p-2 text-xs leading-tight"
                    onClick={onPauseResume}
                    disabled={
                        mutationsPending.pauseResume ||
                        (subscription.status !== "active" && subscription.status !== "paused")
                    }
                >
                    {derived.isActive ? (
                        <><Pause className="size-5" />{t("actions.pause")}</>
                    ) : (
                        <><Play className="size-5" />{t("actions.resume")}</>
                    )}
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    className="h-20 w-full min-w-0 flex-col gap-1.5 whitespace-normal p-2 text-xs leading-tight"
                    onClick={onAccessHistory}
                >
                    <History className="size-5" />
                    {t("details.historyShort")}
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    className="h-20 w-full min-w-0 flex-col gap-1.5 whitespace-normal p-2 text-xs leading-tight"
                    onClick={onReset}
                    disabled={mutationsPending.reset}
                >
                    <RefreshCw className="size-5" />
                    {t("danger.resetData")}
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                        "h-20 w-full min-w-0 flex-col gap-1.5 whitespace-normal p-2 text-xs leading-tight",
                        "text-amber-600 border-amber-500/40 hover:bg-amber-500/10",
                        "dark:text-amber-400 dark:border-amber-500/30 dark:hover:bg-amber-950/30",
                    )}
                    onClick={onRevoke}
                    disabled={mutationsPending.revoke}
                >
                    <Ban className="size-5" />
                    {t("danger.revokeAccess")}
                </Button>
                <Button
                    variant="destructive"
                    size="sm"
                    className="h-20 w-full min-w-0 flex-col gap-1.5 whitespace-normal p-2 text-xs leading-tight"
                    onClick={onDelete}
                    disabled={mutationsPending.delete}
                >
                    <Trash2 className="size-5" />
                    {t("actions.delete")}
                </Button>
            </div>
            </>
            )}
        </div>
    )
}
