import { CutMark } from "./cable"
import { arcPath } from "./geometry"
import type { LineState } from "./types"

export interface PhoneArcsProps {
    x: number
    y: number
    /** Where they go: 0 right, 90 down. */
    angle?: number
    /** Distance of the first and the last arc. */
    from: number
    to: number
    state: LineState
}

/** Wi-Fi inside an SVG: radio, so three arcs and never a cable. */
export function PhoneArcs({ x, y, angle = 90, from, to, state }: PhoneArcsProps) {
    const mid = (from + to) / 2
    const t = (angle * Math.PI) / 180
    return (
        <>
            <g className="mc-arcs">
                {[from, mid, to].map((r, i) => <path key={i} className="mc-wire" data-state={state} d={arcPath(x, y, angle, r)} />)}
            </g>
            {state === "down" && <CutMark x={x + mid * Math.cos(t)} y={y + mid * Math.sin(t)} r={9} />}
        </>
    )
}
