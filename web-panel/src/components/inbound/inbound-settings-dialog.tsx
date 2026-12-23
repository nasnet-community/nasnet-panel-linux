import { useCallback, useEffect, useState } from "react"
import { AlertCircle } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Form } from "@/components/ui/form"
import { ConnectionDialogShell } from "@/components/connection-dialog/connection-dialog-shell"
import { ErrorSummary, UnsavedIndicator } from "@/components/connection-dialog/error-summary"
import { realityDestReportOf, type RealityDestReport } from "@/lib/api/reality-dest"
import { useInboundForm, type TabId } from "./use-inbound-form"
import { GeneralTab } from "./tabs/general-tab"
import { ProtocolTab } from "./tabs/protocol-tab"
import { TransportTab } from "./tabs/transport-tab"
import { AdvancedTab } from "./tabs/advanced-tab"
import type { Inbound } from "@/lib/types"

interface InboundSettingsDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    inbound?: Inbound | null
    nodeId: number
    /** Rejects on failure; the dialog stays open with the user's edits. */
    onSave: (data: Partial<Inbound>) => Promise<void>
    mode: "create" | "edit"
}

// A dest check result pinned to the dest/server names it was run against, so
// editing either field retires it instead of showing a stale verdict.
interface DestReportState {
    key: string
    report: RealityDestReport
    /** The server refused a save because of this report. */
    blocking: boolean
}

export function InboundSettingsDialog({
    open,
    onOpenChange,
    inbound,
    nodeId,
    onSave,
    mode,
}: InboundSettingsDialogProps) {
    const { t } = useTranslation("nodeNet")
    const [loading, setLoading] = useState(false)
    // True once the user pressed Save with a failing form; keeps the error
    // summary in the footer until the errors are gone.
    const [submitted, setSubmitted] = useState(false)
    const [destReport, setDestReport] = useState<DestReportState | null>(null)
    const confirm = useConfirm()
    const {
        form,
        activeTab,
        setActiveTab,
        rail,
        stack,
        errorList,
        sectionVisibility,
        applyPreset,
        appliedPresetId,
        navigateToFirstError,
    } = useInboundForm(mode, inbound, open)

    useEffect(() => {
        if (open) {
            setSubmitted(false)
            setDestReport(null)
        }
    }, [open])

    const isDirty = form.formState.isDirty
    const hasChanges = isDirty || (mode === "create" && appliedPresetId !== null)

    const security = form.watch("security")
    const realitySettings = form.watch("reality_settings")
    const destKey = JSON.stringify({
        dest: realitySettings?.dest ?? "",
        xver: realitySettings?.xver ?? 0,
        serverNames: realitySettings?.serverNames ?? [],
    })
    const currentDestReport = security === "reality" && destReport?.key === destKey ? destReport : null

    // Guard every close path (overlay/Escape, close button, Cancel, mobile
    // back arrow) so a dirty form isn't discarded silently. A successful
    // save calls onOpenChange directly, bypassing this guard.
    const handleOpenChange = useCallback(async (next: boolean) => {
        if (!next && hasChanges) {
            const ok = await confirm({
                title: t("inboundDialog.discard.title"),
                description: mode === "create"
                    ? t("inboundDialog.discard.createDescription")
                    : t("inboundDialog.discard.editDescription"),
                confirmLabel: t("inboundDialog.discard.confirm"),
                cancelLabel: t("inboundDialog.discard.cancel"),
                variant: "warning",
            })
            if (!ok) return
        }
        onOpenChange(next)
    }, [hasChanges, confirm, mode, onOpenChange, t])

    // Applying a template resets every tab. Ask first when the user has
    // already changed something beyond tag/remark, which the reset keeps.
    const handleApplyPreset = useCallback(async (presetId: string) => {
        const dirtyKeys = Object.keys(form.formState.dirtyFields).filter((k) => k !== "tag" && k !== "remark")
        if (dirtyKeys.length > 0) {
            const ok = await confirm({
                title: t("inboundDialog.replace.title"),
                description: t("inboundDialog.replace.description"),
                confirmLabel: t("inboundDialog.replace.confirm"),
                cancelLabel: t("inboundDialog.replace.cancel"),
                variant: "warning",
            })
            if (!ok) return
        }
        applyPreset(presetId)
    }, [form, confirm, applyPreset, t])

    const handleSave = async (skipDestCheck = false) => {
        const valid = await form.trigger()
        if (!valid) {
            setSubmitted(true)
            navigateToFirstError()
            return
        }

        try {
            setLoading(true)
            const values = form.getValues()
            // Only forward fields this form edits; bare "" on
            // address/link_format would wipe server-managed values.
            const payload: Partial<Inbound> = {
                ...values,
                id: inbound?.id,
                node_id: nodeId,
                ...(skipDestCheck ? { skip_dest_check: true } : {}),
            }
            await onSave(payload)
            onOpenChange(false)
        } catch (err) {
            const report = realityDestReportOf(err)
            if (report) {
                // Show the verdict where the dest is edited and offer to save
                // anyway; the server already declined once.
                setDestReport({ key: destKey, report, blocking: true })
                setActiveTab("transport")
                return
            }
            // Other failures were toasted by the caller's mutation.
        } finally {
            setLoading(false)
        }
    }

    const title = mode === "create"
        ? t("inboundDialog.newTitle")
        : <>{t("inboundDialog.editTitle")}{inbound?.tag && <span className="font-normal text-text-tertiary"> · <span dir="ltr">{inbound.tag}</span></span>}</>
    const primaryLabel = mode === "create" ? t("inboundDialog.create") : t("inboundDialog.saveChanges")

    const statusSlot = submitted && errorList.length > 0
        ? <ErrorSummary errors={errorList} onJump={(tab) => setActiveTab(tab as TabId)} />
        : currentDestReport?.blocking
            ? <DestBlockedNotice onJump={() => setActiveTab("transport")} />
            : hasChanges ? <UnsavedIndicator /> : null

    const secondaryAction = currentDestReport?.blocking
        ? { label: t("inboundDialog.saveAnyway"), onClick: () => { void handleSave(true) } }
        : undefined

    const renderTab = () => {
        switch (activeTab) {
            case "general":
                return <GeneralTab form={form} mode={mode} appliedPresetId={appliedPresetId} onApplyPreset={handleApplyPreset} />
            case "protocol":
                return <ProtocolTab form={form} />
            case "transport":
                return (
                    <TransportTab
                        form={form}
                        sectionVisibility={sectionVisibility}
                        nodeId={nodeId}
                        destReport={currentDestReport?.report ?? null}
                        destBlocking={currentDestReport?.blocking}
                        onDestReport={(report) => setDestReport(report ? { key: destKey, report, blocking: false } : null)}
                    />
                )
            case "advanced":
                return <AdvancedTab form={form} />
            default:
                return null
        }
    }

    return (
        <ConnectionDialogShell
            open={open}
            onOpenChange={(next) => { void handleOpenChange(next) }}
            title={title}
            description={t("inboundDialog.description")}
            stack={stack}
            rail={rail}
            activeTab={activeTab}
            onTabChange={(id) => setActiveTab(id as TabId)}
            statusSlot={statusSlot}
            primaryLabel={primaryLabel}
            onPrimary={() => { void handleSave() }}
            loading={loading}
            secondaryAction={secondaryAction}
        >
            <Form {...form}>{renderTab()}</Form>
        </ConnectionDialogShell>
    )
}

// Footer line while a save is held back by the Reality dest check. The full
// report sits in the Transport tab next to the field that needs changing.
function DestBlockedNotice({ onJump }: { onJump: () => void }) {
    const { t } = useTranslation("nodeNet")
    return (
        <div className="flex items-center gap-2 text-status-danger">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="truncate">
                {t("inboundDialog.destFailed")}{" "}
                <button
                    type="button"
                    onClick={onJump}
                    className="underline underline-offset-[3px] hover:text-foreground"
                >
                    {t("inboundDialog.review")}
                </button>
            </span>
        </div>
    )
}
