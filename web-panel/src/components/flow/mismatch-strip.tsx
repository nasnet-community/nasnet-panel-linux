import { useState } from "react"
import { TriangleAlert } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import { panelSays } from "@/lib/panel-says"
import type { FlowMismatch } from "@/lib/types/flow"

const VISIBLE = 8

interface MismatchStripProps {
    mismatches: FlowMismatch[]
    onPick: (nodeId: string) => void
}

/** Rules, routes or firewall sets the router lost since the setup was saved. */
export function MismatchStrip({ mismatches, onPick }: MismatchStripProps) {
    const { t } = useTranslation("routing")
    const [expanded, setExpanded] = useState(false)

    // Nothing to say when the router matches its saved setup.
    if (mismatches.length === 0) return null

    const shown = expanded ? mismatches : mismatches.slice(0, VISIBLE)
    const hidden = mismatches.length - shown.length

    return (
        <div className="flex flex-wrap items-center gap-2">
            {shown.map((m) => (
                <Badge
                    key={m.rule + m.message}
                    variant={m.severity === "error" ? "danger" : "warning"}
                    className="cursor-pointer gap-1.5"
                    onClick={() => onPick(m.node_id)}
                    title={m.expected ? t("flow.mismatch.expectedFound", { expected: m.expected, actual: m.actual }) : panelSays(m.message)}
                >
                    <TriangleAlert className="h-3 w-3" />
                    {panelSays(m.message)}
                </Badge>
            ))}
            {hidden > 0 && (
                <Badge
                    variant="outline"
                    className="cursor-pointer"
                    onClick={() => setExpanded(true)}
                >
                    {t("flow.mismatch.more", { count: hidden })}
                </Badge>
            )}
        </div>
    )
}
