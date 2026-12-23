import type { HealthSample } from "@/lib/types/health"

const W = 106
const H = 30
const POINTS = 36

/** The answer time over the last hour. Where nothing answered the line has a hole. */
export function Spark({ history, label }: { history: HealthSample[] | undefined; label: string }) {
    const good = (history ?? []).filter((s) => s.ok_ratio > 0 && s.rtt_ms > 0)
    if (good.length < 2) return <span className="text-muted-foreground">{label}</span>
    const first = history![0].unix, last = history!.at(-1)!.unix
    const step = Math.max(1, (last - first) / POINTS)
    const slots = new Map<number, number[]>()
    for (const s of good) {
        const i = Math.min(POINTS - 1, Math.floor((s.unix - first) / step))
        slots.set(i, [...(slots.get(i) ?? []), s.rtt_ms])
    }
    const points = [...slots].sort((a, b) => a[0] - b[0]).map(([i, v]) => [i, v.reduce((x, y) => x + y, 0) / v.length] as const)
    const low = Math.min(...points.map((p) => p[1])), high = Math.max(...points.map((p) => p[1]))
    // A line that moves by a millisecond shouldn't look like a storm.
    const room = Math.max(high - low, high * 0.35, 1)
    const xy = ([i, v]: readonly [number, number]) => [3 + (i / (POINTS - 1)) * (W - 6), H - 5 - ((v - low) / room) * (H - 10)]
    const d = points.map((p, n) => {
        const [x, y] = xy(p)
        return `${n && p[0] - points[n - 1][0] <= 2 ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`
    }).join("")
    const [cx, cy] = xy(points.at(-1)!)
    return (
        <span className="flex flex-wrap items-center gap-x-2.5 whitespace-nowrap">
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className="shrink-0 text-text-secondary">
                <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx={cx} cy={cy} r="2.5" fill="currentColor" />
            </svg>
            <span className="text-xs text-muted-foreground">{label}</span>
        </span>
    )
}
