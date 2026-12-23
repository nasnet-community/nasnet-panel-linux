import { Shield as ShieldIcon, ShieldCheck, ShieldX } from "lucide-react"
import type { VpnState } from "./types"

const ICONS = { working: ShieldCheck, down: ShieldX, connecting: ShieldIcon, outline: ShieldIcon, none: ShieldIcon }

/** The shield inside a drawing, its middle at x,y. */
export function ShieldMark({ x, y, r, state }: { x: number; y: number; r: number; state: VpnState }) {
    if (state === "none") return null
    const Icon = ICONS[state] ?? ShieldIcon
    const s = r * (r < 16 ? 1.12 : 0.98)
    return (
        <g className="mc-shield" data-state={state}>
            <circle cx={x} cy={y} r={r - 0.75} />
            <Icon x={x - s / 2} y={y - s / 2} width={s} height={s} strokeWidth={r < 16 ? 2.3 : 2} aria-hidden />
        </g>
    )
}

/** The VPN on its own, for rows and headings: filled only once it works or has failed. */
export function Shield({ state, size = 44, label }: { state: VpnState; size?: number; label?: string }) {
    if (state === "none") return null
    return (
        <span className="mc inline-flex! w-auto! flex-none" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                <ShieldMark x={size / 2} y={size / 2} r={size / 2} state={state} />
            </svg>
        </span>
    )
}
