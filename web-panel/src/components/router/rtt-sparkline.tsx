import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import type { HealthSample } from "@/lib/types/health"

/** Probe RTT over the window: shape, not the reading beside it. Not the
 *  recharts one in ui/ — several of these render per page. */
export function RttSparkline({
    history,
    className,
    label,
}: {
    history: HealthSample[] | undefined
    className?: string
    label?: string
}) {
    const { t } = useTranslation("router")
    const samples = (history ?? []).slice(-180)
    if (samples.length < 2) return null
    const max = Math.max(...samples.map((s) => s.rtt_ms), 1)
    const w = 106
    const h = 30
    // room for the dot at the end
    const end = w - 4
    const step = end / (samples.length - 1)
    const pts = samples.map(
        (s, i) => [(i * step).toFixed(1), (h - 4 - (s.rtt_ms / max) * (h - 8)).toFixed(1)] as const,
    )
    const [x, y] = pts[pts.length - 1]
    return (
        <svg
            viewBox={`0 0 ${w} ${h}`}
            className={cn("h-[30px] w-[106px] shrink-0 text-muted-foreground", className)}
            role="img"
            aria-label={label ?? t("details.last15")}
        >
            <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <circle cx={x} cy={y} r="2.5" className="fill-foreground" />
        </svg>
    )
}
