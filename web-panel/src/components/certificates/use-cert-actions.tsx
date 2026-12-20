import { useTranslation } from "react-i18next"
import { toast } from "@/lib/toast"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { usePurgeCerts, useRevokeOrphans, useRotateExpiring, useSetStrictMode } from "@/lib/queries"
import type { CertOverview } from "@/lib/types"
import { blockerLabel, certErrorMessage } from "./cert-helpers"

async function withToast<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn()
    } catch (e) {
        toast.error(certErrorMessage(e))
        throw e
    }
}

/** Page-level certificate actions, each behind a confirm. */
export function useCertActions(overview?: CertOverview) {
    const { t } = useTranslation("certificates")
    const confirm = useConfirm()
    const rotateExpiring = useRotateExpiring()
    const revokeOrphans = useRevokeOrphans()
    const purge = usePurgeCerts()
    const setStrict = useSetStrictMode()
    const days = overview?.auto_rotate.days ?? 30
    const strict = overview?.strict_mode

    return {
        rotateExpiring: () => void confirm({
            title: t("certActions.rotateTitle"),
            description: t("certActions.rotateDescription", { days }),
            confirmLabel: t("shared.rotate"),
            onConfirm: () => withToast(async () => {
                const results = await rotateExpiring.mutateAsync()
                const ok = results.filter(r => r.ok).length
                const failed = results.filter(r => !r.ok)
                if (results.length === 0) toast.info(t("certActions.noneDue"))
                else if (failed.length === 0) toast.success(t("certActions.rotated", { count: ok }))
                else toast.warning(t("certActions.rotatedPartial", { ok, list: failed.map(f => `${f.node_name} (${f.error})`).join(t("shared.listSeparator")) }))
            }),
        }),
        revokeOrphans: () => void confirm({
            title: t("certActions.revokeOrphansTitle"),
            description: t("certActions.revokeOrphansDescription", { n: overview?.counts.orphans ?? 0 }),
            variant: "destructive",
            confirmLabel: t("shared.revoke"),
            onConfirm: () => withToast(async () => {
                const r = await revokeOrphans.mutateAsync()
                toast.success(t("certActions.revokedCount", { count: r.revoked }))
            }),
        }),
        purge: () => void confirm({
            title: t("certActions.purgeTitle"),
            description: t("certActions.purgeDescription"),
            variant: "destructive",
            confirmLabel: t("certActions.purge"),
            onConfirm: () => withToast(async () => {
                const r = await purge.mutateAsync()
                toast.success(t("certActions.purged", { count: r.purged }))
            }),
        }),
        toggleStrict: () => {
            if (!strict) return
            if (strict.enabled) {
                void confirm({
                    title: t("certActions.strictOffTitle"),
                    description: t("certActions.strictOffDescription"),
                    variant: "warning",
                    confirmLabel: t("shared.turnOff"),
                    onConfirm: () => withToast(async () => { await setStrict.mutateAsync(false); toast.success(t("certActions.strictIsOff")) }),
                })
                return
            }
            if (!strict.ready) {
                toast.error(t("shared.notReady", { list: strict.blockers.map(b => `${b.node_name} ${blockerLabel(b.reason)}`).join(t("shared.listSeparator")) }))
                return
            }
            void confirm({
                title: t("certActions.strictOnTitle"),
                description: t("certActions.strictOnDescription"),
                confirmLabel: t("shared.turnOn"),
                variant: "success",
                onConfirm: () => withToast(async () => { await setStrict.mutateAsync(true); toast.success(t("certActions.strictIsOn")) }),
            })
        },
    }
}
