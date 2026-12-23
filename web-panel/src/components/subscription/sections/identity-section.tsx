import { useState, useMemo, type ReactNode } from "react"
import { Trans, useTranslation } from "react-i18next"
import { QRCodeSVG } from "qrcode.react"
import { Check, Copy, Pencil, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { EditableField } from "@/components/ui/editable-field"
import { cn, copyToClipboard, generateUUID } from "@/lib/utils"
import { toast } from "@/lib/toast"
import type { Subscription } from "@/lib/types"
import type { Account } from "@/lib/api/accounts"
import { SectionHeader } from "./section-header"
import { SubscriptionStatusStrip } from "./overview-section"

interface IdentitySectionProps {
    /** Tiles shown in one row after the copy-link tile (pause, history, reset, revoke, delete). */
    actions?: ReactNode
    subscription: Subscription
    accounts: Account[]
    accountsLoading: boolean
    onRegenerateKey: (key: string) => Promise<void>
    onSetUUID: (uuid: string) => Promise<void>
}

function buildSharedUUID(accounts: Account[]): { uuid: string; mixed: boolean } {
    if (accounts.length === 0) return { uuid: "", mixed: false }
    const first = accounts[0].uuid
    const mixed = accounts.some((a) => a.uuid !== first)
    return { uuid: first, mixed }
}

export function IdentitySection({
    actions,
    subscription,
    accounts,
    accountsLoading,
    onRegenerateKey,
    onSetUUID,
}: IdentitySectionProps) {
    const { t } = useTranslation("subscriptions")
    const [uuidEditEnabled, setUuidEditEnabled] = useState(false)
    const [linkCopied, setLinkCopied] = useState(false)

    const { uuid: sharedUUID, mixed: uuidsDiffer } = useMemo(() => buildSharedUUID(accounts), [accounts])
    const keyValue = subscription.link_key || subscription.config_id || ""
    const subscriptionURL = subscription.subscription_url || ""

    const handleLinkCopy = async () => {
        if (!subscriptionURL) return
        if (!(await copyToClipboard(subscriptionURL))) return void toast.error(t("common:copy.failed"))
        setLinkCopied(true)
        toast.success(t("toast.linkCopied"))
        setTimeout(() => setLinkCopied(false), 1500)
    }

    return (
        <div className="space-y-4">
            {/* QR on the left; Subscription Key and Account UUID on the right, one under the other. Stacked on phones. */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <div className="flex shrink-0 flex-col items-center gap-2 self-center sm:self-start">
                    <div className="rounded-lg border bg-white p-2">
                        {subscriptionURL ? (
                            <QRCodeSVG value={subscriptionURL} size={160} level="M" aria-label={t("identity.scanQr")} />
                        ) : (
                            <div className="size-40 animate-pulse rounded bg-muted" />
                        )}
                    </div>
                </div>
                <div className="min-w-0 flex-1 space-y-4">
                    {/* Subscription Key */}
                    <div className="min-w-0 space-y-1.5">
                        <SectionHeader>{t("identity.subscriptionKey")}</SectionHeader>
                        <EditableField
                            value={keyValue}
                            onApply={onRegenerateKey}
                            mono
                            copyable
                            regenerate={generateUUID}
                            placeholder={t("identity.subscriptionKeyPlaceholder")}
                            ariaLabel={t("identity.subscriptionKeyPlaceholder")}
                        />
                        <p className="text-[11px] text-muted-foreground">
                            {t("identity.keyHint")}
                        </p>
                    </div>

                    {/* UUID — shown as read-only summary with optional unlock; handles mixed state */}
                    <div className="min-w-0 space-y-1.5">
                        <SectionHeader
                            right={
                                uuidsDiffer && (
                                    <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-500">
                                        {t("identity.mixed")}
                                    </span>
                                )
                            }
                        >
                            {t("identity.accountUuid")}
                        </SectionHeader>
                        {accountsLoading ? (
                            <div className="h-7 bg-muted/20 animate-pulse rounded-md" />
                        ) : accounts.length === 0 ? (
                            <p className="text-xs text-muted-foreground">{t("identity.noAccounts")}</p>
                        ) : uuidsDiffer && !uuidEditEnabled ? (
                            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 dark:bg-amber-500/10 p-2.5 space-y-1.5">
                                <p className="text-xs">
                                    <Trans
                                        t={t}
                                        i18nKey="identity.mixedWarning"
                                        components={{ strong: <span className="font-semibold text-amber-600 dark:text-amber-400" /> }}
                                    />
                                </p>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-6 text-[12px]"
                                    onClick={() => setUuidEditEnabled(true)}
                                >
                                    {t("identity.overrideAll")}
                                </Button>
                            </div>
                        ) : (
                            <EditableField
                                value={sharedUUID}
                                onApply={onSetUUID}
                                mono
                                copyable
                                regenerate={generateUUID}
                                placeholder={t("identity.accountUuid")}
                                ariaLabel={t("identity.sharedUuidAria")}
                            />
                        )}
                        <p className={cn("text-[11px] text-muted-foreground", uuidsDiffer && "text-amber-600 dark:text-amber-400")}>
                            {uuidsDiffer
                                ? t("identity.divergent", { count: accounts.length })
                                : t("identity.appliedAtomically")}
                        </p>
                    </div>
                </div>
            </div>

            {/* Copy subscription link, then the subscription actions, all in one row. */}
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                <Button
                    variant="outline"
                    size="sm"
                    className="h-20 w-full min-w-0 flex-col gap-1.5 whitespace-normal p-2 text-xs leading-tight"
                    onClick={handleLinkCopy}
                    disabled={!subscriptionURL}
                >
                    {linkCopied ? <Check className="size-5 text-success" /> : <Copy className="size-5" />}
                    {linkCopied ? t("identity.copied") : t("identity.copyLinkShort")}
                </Button>
                {actions}
            </div>
        </div>
    )
}

/**
 * The subscription's label as the pane's main line, with Edit on the right.
 * Without a label it shows "Subscription #id".
 */
export function SubscriptionLabelLine({ subscription, onRename, trailing }: {
    subscription: Subscription
    onRename: (label: string) => Promise<void>
    /** Shown at the end of the line, after a divider (the maintenance switch). */
    trailing?: ReactNode
}) {
    const { t } = useTranslation("subscriptions")
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState(subscription.label || "")
    const [saving, setSaving] = useState(false)
    const current = subscription.label || ""

    const cancel = () => { setDraft(current); setEditing(false) }
    const save = async () => {
        if (draft === current) { setEditing(false); return }
        setSaving(true)
        try {
            await onRename(draft)
            setEditing(false)
        } finally {
            setSaving(false)
        }
    }

    if (editing) {
        return (
            <div className="flex items-center gap-1.5">
                <Input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={t("identity.addLabel")}
                    className="h-8 flex-1 text-sm"
                    autoFocus
                    onKeyDown={(e) => {
                        if (e.key === "Enter") void save()
                        if (e.key === "Escape") cancel()
                    }}
                    aria-label={t("identity.labelAria")}
                />
                <Button size="sm" className="h-7 text-xs" onClick={() => void save()} disabled={saving || draft === current}>
                    {t("actions.save")}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={cancel} aria-label={t("identity.cancelLabelEdit")}>
                    <X className="h-3.5 w-3.5" />
                </Button>
            </div>
        )
    }
    return (
        <div className="flex items-center gap-1.5">
            {/* Label (#ID) then the status badges */}
            <h3 className="min-w-0 truncate text-lg font-semibold leading-tight">
                {current || <span className="font-normal italic text-muted-foreground">{t("identity.noLabel")}</span>}
            </h3>
            <span className="shrink-0 font-mono text-sm text-muted-foreground">(#{subscription.id})</span>
            <SubscriptionStatusStrip subscription={subscription} />
            <TooltipProvider delayDuration={200}>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button variant="outline" size="icon" className="ms-auto h-7 w-7 shrink-0" onClick={() => { setDraft(current); setEditing(true) }}
                            aria-label={current ? t("identity.editLabel") : t("identity.addLabelButton")}>
                            <Pencil className="h-3.5 w-3.5" />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-56">
                        <p className="font-medium">{current ? t("identity.editLabel") : t("identity.addLabelButton")}</p>
                        <p className="opacity-80">{t("identity.labelHint")}</p>
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
            {trailing && (
                <>
                    <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
                    {trailing}
                </>
            )}
        </div>
    )
}
