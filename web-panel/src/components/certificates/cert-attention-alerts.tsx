import { useTranslation } from "react-i18next"
import { AlertTriangle, Info, ShieldAlert } from "lucide-react"
import { Alert } from "@nasnet-community/ui"
import { Button } from "@/components/ui/button"
import type { AttentionItem, AttentionKind } from "@/lib/types"

const ORDER: AttentionKind[] = ["strict_blocked", "mismatch", "cannot_rotate", "expiring", "orphans", "legacy"]
const VARIANT: Record<AttentionKind, "destructive" | "warning" | "info"> = {
    strict_blocked: "destructive",
    mismatch: "warning",
    cannot_rotate: "destructive",
    expiring: "warning",
    orphans: "warning",
    legacy: "info",
}

// Which section each problem shows in.
// cannot_rotate shows as an icon on each node row instead.
export const NODE_KINDS: AttentionKind[] = ["strict_blocked", "mismatch", "expiring"]

interface CertAttentionAlertsProps {
    items: AttentionItem[]
    kinds: AttentionKind[]
    onRotateExpiring?: () => void
}

/** A warning per certificate problem, shown inside the section it is about. Nothing when all is well. */
export function CertAttentionAlerts({ items, kinds, onRotateExpiring }: CertAttentionAlertsProps) {
    const { t } = useTranslation("certificates")
    const shown = items.filter(i => kinds.includes(i.kind)).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    if (shown.length === 0) return null

    const action = (kind: AttentionKind) => {
        switch (kind) {
            case "expiring": return onRotateExpiring && { label: t("attention.rotateNow"), run: onRotateExpiring }
            default: return null
        }
    }

    return (
        <div className="flex flex-col gap-2">
            {shown.map(item => {
                const variant = VARIANT[item.kind]
                const Icon = variant === "destructive" ? ShieldAlert : variant === "warning" ? AlertTriangle : Info
                const act = action(item.kind)
                return (
                    <Alert key={item.kind} variant={variant} role={variant === "destructive" ? "alert" : "status"}>
                        <Icon />
                        <div className="flex flex-1 flex-wrap items-center gap-3">
                            <span className="min-w-0 flex-1">{item.message}</span>
                            {act && <Button size="sm" variant="outline" className="shrink-0" onClick={act.run}>{act.label}</Button>}
                        </div>
                    </Alert>
                )
            })}
        </div>
    )
}
