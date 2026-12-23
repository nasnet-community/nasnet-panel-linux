import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "@/lib/toast"
import { Wrench, Loader2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { intlLocale, isFarsi } from "@/i18n/format"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Switch as UISwitch } from "@nasnet-community/ui"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { setNodeMaintenance, setSubscriptionMaintenance } from "@/lib/api/maintenance"

type EntityType = "node" | "subscription"

interface EntityMaintenanceCardProps {
  type: EntityType
  id: number
  initialEnabled: boolean
  initialMessage: string
  initialSince?: string | null
  /** Tanstack Query key prefix to invalidate after a successful save. */
  invalidateKey: readonly unknown[]
  /** "card" (default) renders the full card; "compact" an inline admin row; "inline" a switch for a title line. */
  variant?: "card" | "compact" | "inline"
}

export function EntityMaintenanceCard({
  type,
  id,
  initialEnabled,
  initialMessage,
  initialSince,
  invalidateKey,
  variant = "card",
}: EntityMaintenanceCardProps) {
  const { t } = useTranslation("settings")
  const qc = useQueryClient()
  const [enabled, setEnabled] = useState(initialEnabled)
  const [message, setMessage] = useState(initialMessage)
  const [messageOpen, setMessageOpen] = useState(false)

  useEffect(() => {
    setEnabled(initialEnabled)
    setMessage(initialMessage)
  }, [initialEnabled, initialMessage])

  const mut = useMutation({
    // The inline switch saves its own values right away; the others save the form state.
    mutationFn: (override?: { enabled: boolean; message: string }) => {
      const payload = override ?? { enabled, message }
      return type === "node"
        ? setNodeMaintenance(id, payload)
        : setSubscriptionMaintenance(id, payload)
    },
    onSuccess: (r, override) => {
      if (!r.success) {
        toast.error(r.error || t("entityMaintenance.updateFailed"))
        return
      }
      toast.success((override?.enabled ?? enabled) ? t("entityMaintenance.enabled") : t("entityMaintenance.cleared"))
      qc.invalidateQueries({ queryKey: invalidateKey })
      qc.invalidateQueries({ queryKey: ["maintenance"] })
    },
    onError: (e) => toast.error(t("entityMaintenance.failed", { error: (e as Error).message })),
  })

  const k = (key: string) => t(`entityMaintenance.${type}.${key}`)
  const sinceText = (iso: string) => new Date(iso).toLocaleString(isFarsi() ? intlLocale() : undefined)
  const dirty = enabled !== initialEnabled || message !== initialMessage

  if (variant === "inline") {
    // Turning it on opens a small box for the optional message; turning it off saves at once.
    const toggle = (on: boolean) => {
      setEnabled(on)
      if (on) setMessageOpen(true)
      else mut.mutate({ enabled: false, message })
    }
    return (
      <Popover open={messageOpen} onOpenChange={(o) => { setMessageOpen(o); if (!o && !initialEnabled) setEnabled(false) }}>
        <TooltipProvider delayDuration={200}>
          {/* What maintenance does, on hover or focus. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverAnchor asChild>
                <div className="flex shrink-0 items-center gap-1.5">
                  <PopoverTrigger asChild disabled={!initialEnabled}>
                    <button
                      type="button"
                      className={cn("inline-flex items-center gap-1 rounded-sm text-xs", initialEnabled ? "text-warning-text hover:underline" : "cursor-default text-muted-foreground")}
                      tabIndex={initialEnabled ? 0 : -1}
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      {t("entityMaintenance.title")}
                    </button>
                  </PopoverTrigger>
                  <UISwitch
                    checked={enabled}
                    onCheckedChange={toggle}
                    disabled={mut.isPending}
                    aria-label={k("toggle")}
                    // Warning colour when on: maintenance blocks the customer's actions.
                    className="focus-visible:ring-warning/30 data-[state=checked]:border-warning data-[state=checked]:bg-warning"
                  />
                </div>
              </PopoverAnchor>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-64">
              <p className="font-medium">{t("entityMaintenance.title")}</p>
              <p className="opacity-80">{k("hint")}</p>
              {initialEnabled && initialSince && (
                <p className="mt-1 opacity-80">{t("entityMaintenance.since", { at: sinceText(initialSince) })}</p>
              )}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <PopoverContent align="end" className="w-72 space-y-2 p-3">
          <p className="text-sm font-medium">{k("putThis")}</p>
          <textarea
            dir="auto"
            className="w-full resize-none rounded-md border border-border bg-surface-alt px-2.5 py-1.5 text-xs placeholder:text-muted-foreground/60 focus:border-border focus:outline-none"
            rows={3}
            placeholder={t("entityMaintenance.compactPlaceholder")}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              className="h-7 text-xs"
              disabled={mut.isPending}
              onClick={() => mut.mutate({ enabled: true, message }, { onSuccess: () => setMessageOpen(false) })}
            >
              {mut.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : t("entityMaintenance.save")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    )
  }

  if (variant === "compact") {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("entityMaintenance.title")}
          </h3>
          {dirty && (
            <Button
              size="sm"
              className="h-6 text-xs px-2.5"
              onClick={() => mut.mutate(undefined)}
              disabled={mut.isPending}
            >
              {mut.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : t("entityMaintenance.save")}
            </Button>
          )}
        </div>

        <label
          className={cn(
            "flex items-center justify-between gap-3 rounded-md border px-3 py-2 cursor-pointer transition-colors",
            enabled
              ? "border-amber-500/40 bg-amber-500/5 hover:bg-amber-500/10 dark:border-amber-500/30 dark:bg-amber-950/20 dark:hover:bg-amber-950/30"
              : "border-border/50 hover:border-border",
          )}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Wrench
              className={cn(
                "h-4 w-4 shrink-0",
                enabled ? "text-amber-500" : "text-muted-foreground/60",
              )}
            />
            <div className="min-w-0 leading-tight">
              <p className="text-sm">
                {enabled ? k("inMaintenance") : k("put")}
              </p>
              {initialEnabled && initialSince && (
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {t("entityMaintenance.since", { at: sinceText(initialSince) })}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {initialEnabled && !dirty && (
              <Badge variant="warning" className="text-[11px] px-1.5 py-0">
                {t("entityMaintenance.active")}
              </Badge>
            )}
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={k("toggle")} />
          </div>
        </label>

        {enabled && (
          <textarea
            dir="auto"
            className="w-full rounded-md border border-border bg-surface-alt px-2.5 py-1.5 text-xs placeholder:text-muted-foreground/60 focus:outline-none focus:border-border resize-none"
            rows={2}
            placeholder={t("entityMaintenance.compactPlaceholder")}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        )}

        {!dirty && (
          <p className="text-[11px] text-muted-foreground">
            {t("entityMaintenance.compactHint")}
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-border/50 p-4 space-y-4">
      <div className="flex items-start gap-3">
        <Wrench className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
        <div className="flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium">{t("entityMaintenance.mode")}</p>
            {initialEnabled && <Badge variant="warning">{t("entityMaintenance.active")}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {k("description")}
          </p>
          {initialSince && initialEnabled && (
            <p className="text-xs text-muted-foreground/80">
              {t("entityMaintenance.activeSince", { at: sinceText(initialSince) })}
            </p>
          )}
        </div>
      </div>

      <label className="flex items-center gap-3 cursor-pointer">
        <input
          type="checkbox"
          className="h-4 w-4"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span className="text-sm font-medium">{k("putThis")}</span>
      </label>

      <div className="space-y-2">
        <label className="block text-sm font-medium">{t("entityMaintenance.message")}</label>
        <textarea
          dir="auto"
          className="w-full rounded-md border border-border bg-surface-alt px-3 py-2 text-sm"
          rows={3}
          placeholder={t("entityMaintenance.placeholder")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </div>

      <Button onClick={() => mut.mutate(undefined)} disabled={mut.isPending}>
        {mut.isPending ? t("entityMaintenance.saving") : t("entityMaintenance.save")}
      </Button>
    </div>
  )
}
