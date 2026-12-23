import { Trans, useTranslation } from "react-i18next"
import { Lock, Plus, RefreshCw, Trash2, TriangleAlert, XCircle } from "lucide-react"
import { Link } from "react-router"
import { useQueryClient } from "@tanstack/react-query"
import { Alert, Switch } from "@nasnet-community/ui"
import { useSaveSettings } from "@/lib/queries/use-settings"
import { queryKeys } from "@/lib/queries/keys"
import { toast } from "@/lib/toast"
import { Button } from "@/components/ui/button"
import { useInitializeCA } from "@/lib/queries"
import type { CertOverview } from "@/lib/types"
import { cn } from "@/lib/utils"
import { blockerLabel, certErrorMessage } from "./cert-helpers"
import { useCertActions } from "./use-cert-actions"

/** Strict mode as one toggle button: green when on, red when it is blocking a node. */
export function CertStrictButton({ overview }: { overview: CertOverview }) {
    const { t } = useTranslation("certificates")
    const actions = useCertActions(overview)
    const strict = overview.strict_mode
    const nodeCount = overview.nodes.length
    const blocked = strict.enabled && strict.blockers.length > 0
    // The status sentence the card used to show, now the button's tooltip.
    const line = strict.enabled
        ? blocked
            ? t("ca.refusing", { names: strict.blockers.map(b => b.node_name).join(t("shared.listSeparator")) })
            : t("ca.strictOnLine")
        : strict.ready
            ? t("ca.nodesReady", { ready: nodeCount, total: nodeCount })
            : t("shared.notReady", { list: strict.blockers.map(b => `${b.node_name} ${blockerLabel(b.reason)}`).join(t("shared.listSeparator")) })

    return (
        <Button
            variant="outline"
            size="sm"
            aria-pressed={strict.enabled}
            title={line}
            disabled={!overview.ca || (!strict.enabled && !strict.ready)}
            onClick={actions.toggleStrict}
            className={cn(
                strict.enabled && !blocked && "border-success bg-success/10 text-success hover:bg-success/15 hover:text-success",
                blocked && "border-destructive text-destructive-text hover:text-destructive-text",
            )}
        >
            <Lock className="h-4 w-4 sm:me-1.5" />
            <span className="hidden sm:inline">{t("ca.strictMode")}:</span>
            <span className="ms-1 font-semibold">{strict.enabled ? t("ca.on") : t("ca.off")}</span>
        </Button>
    )
}

/** Shown only before a CA exists: nodes can't get certificates until it is set up. */
export function CertCAMissing() {
    const { t } = useTranslation("certificates")
    const initCA = useInitializeCA()
    return (
        // A standing state, not a sudden error: status, so it is not announced as an alert.
        <Alert variant="warning" role="status">
            <TriangleAlert />
            <div className="flex flex-1 flex-wrap items-center gap-3">
                <span className="flex-1">
                    <strong>{t("ca.agentCa")}: {t("ca.notInitialized")}.</strong> {t("ca.initHint")}
                </span>
                <Button variant="success" size="sm" disabled={initCA.isPending} onClick={() => initCA.mutate(undefined, { onError: (e) => toast.error(certErrorMessage(e)) })}>
                    {initCA.isPending ? <RefreshCw className="me-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="me-1.5 h-3.5 w-3.5" />}
                    {t("ca.initialize")}
                </Button>
            </div>
        </Alert>
    )
}

/**
 * Auto-rotate as a switch, with its rule as a link to the setting where the
 * number of days is changed.
 */
export function CertAutoRotate({ overview }: { overview: CertOverview }) {
    const { t } = useTranslation("certificates")
    const save = useSaveSettings()
    const qc = useQueryClient()
    const { enabled, days } = overview.auto_rotate
    const toggle = (on: boolean) => save.mutate({ agent_cert_auto_rotate: String(on) }, {
        onSuccess: () => {
            toast.success(on ? t("autoRotate.turnedOn") : t("autoRotate.turnedOff"))
            void qc.invalidateQueries({ queryKey: queryKeys.certificates })
        },
        onError: (e) => toast.error(certErrorMessage(e)),
    })
    return (
        <div className="flex items-center gap-2">
            <Switch
                aria-label={t("autoRotate.label")}
                checked={enabled}
                disabled={save.isPending}
                onCheckedChange={toggle}
            />
            <Link
                to="/settings/nodes#agent-certificates"
                title={t("autoRotate.open")}
                className={cn("text-sm underline-offset-4 hover:underline", enabled ? "text-foreground" : "text-muted-foreground")}
            >
                {enabled
                    ? <Trans t={t} i18nKey="autoRotate.on" count={days} components={{ b: <strong className="font-semibold" /> }} />
                    : t("autoRotate.off")}
            </Link>
        </div>
    )
}

/** Deletes revoked and expired certificates, after a confirmation. */
export function CertPurgeButton({ overview }: { overview: CertOverview }) {
    const { t } = useTranslation("certificates")
    const actions = useCertActions(overview)
    return (
        <Button variant="destructive" size="sm" onClick={actions.purge}>
            <Trash2 className="h-4 w-4 sm:me-1.5" />
            <span className="hidden sm:inline">{t("page.purge")}</span>
        </Button>
    )
}

/**
 * Rotate expiring and Revoke orphans for the certificate list header. Each is
 * greyed out while there is nothing to do, and says why on hover.
 */
export function CertLedgerActions({ overview }: { overview: CertOverview }) {
    const { t } = useTranslation("certificates")
    const actions = useCertActions(overview)
    const expiring = overview.attention.some(a => a.kind === "expiring")
    const orphans = overview.counts.orphans > 0
    return (
        <>
            {/* A span carries the hint: disabled buttons don't show their own. */}
            <span title={expiring ? undefined : t("ledgerActions.noneExpiring", { count: overview.auto_rotate.days })}>
                <Button variant="default" size="sm" disabled={!expiring} onClick={actions.rotateExpiring}
                    className="bg-warning text-warning-foreground hover:bg-warning-hover">
                    <RefreshCw className="h-3.5 w-3.5 sm:me-1.5" />
                    <span className="hidden sm:inline">{t("ledgerActions.rotateExpiring")}</span>
                </Button>
            </span>
            <span title={orphans ? undefined : t("ledgerActions.noOrphans")}>
                <Button variant="destructive" size="sm" disabled={!orphans} onClick={actions.revokeOrphans}>
                    <XCircle className="h-3.5 w-3.5 sm:me-1.5" />
                    <span className="hidden sm:inline">{t("ledgerActions.revokeOrphans")}</span>
                </Button>
            </span>
        </>
    )
}
