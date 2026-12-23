import { useId } from "react"
import { cableWidth, type Point, type Rect } from "./geometry"
import type { BoxSize, LineState } from "./types"

const mix = (v: number) => `color-mix(in oklab,var(--mc-c) ${Math.round(100 - Math.abs(v))}%,${v < 0 ? "#000" : "#fff"})`
// round: from the dark side in to the light one
const BODY = Array.from({ length: 7 }, (_, i) => {
    const t = i / 6
    return { width: 1 - 0.88 * t, x: -0.21 * t, y: -0.15 * t, color: mix(-30 + 60 * Math.sin((t * Math.PI) / 2) ** 1.25) }
})
const SHADE = Array.from({ length: 5 }, (_, i) => {
    const t = i / 4
    return { width: 1.95 - 0.95 * t, x: 0.42 - 0.08 * t, y: 0.5 - 0.1 * t }
})

export interface CableProps {
    d: string
    state: LineState
    size?: BoxSize
    k?: number
    /** The box it lies on: that is where its shadow falls. */
    host?: Rect
    /** Where a dead cable gets its cross. */
    cut?: Point
}

/** A network cable inside an SVG, as thick as the hole in its plug. idle is no cable yet, only the plan of one. */
export function Cable({ d, state, size = "wide", k = 1, host, cut }: CableProps) {
    const clip = useId()
    const w = cableWidth(size, k)
    const at = (f: number) => +(w * f).toFixed(2)
    const box = host && <clipPath id={clip}><rect x={host.x} y={host.y} width={host.w} height={host.h} /></clipPath>
    if (state === "idle") {
        return (
            <>
                <path className="mc-wire" data-state="idle" d={d} />
                {box}
                {host && <g clipPath={`url(#${clip})`}><path className="mc-wire mc-on-box" data-state="idle" d={d} /></g>}
            </>
        )
    }
    return (
        <g className="mc-cable" data-state={state}>
            {box}
            {host && (
                <g className="mc-shade" strokeOpacity={0.06} clipPath={`url(#${clip})`}>
                    {SHADE.map((s, i) => <path key={i} d={d} strokeWidth={at(s.width)} transform={`translate(${at(s.x)} ${at(s.y)})`} />)}
                </g>
            )}
            <path d={d} strokeWidth={at(1.18)} style={{ stroke: mix(-52) }} />
            {BODY.map((s, i) => <path key={i} d={d} strokeWidth={at(s.width)} transform={`translate(${at(s.x)} ${at(s.y)})`} style={{ stroke: s.color }} />)}
            {state === "live" && <path className="mc-light" d={d} strokeWidth={at(0.4)} />}
            {state === "checking" && <path className="mc-dash" d={d} strokeWidth={at(0.34)} />}
            {cut && <CutMark x={cut.x} y={cut.y} r={8} />}
        </g>
    )
}

/** Its end goes over the lid and down behind the box, darker where it bends away. */
export function CableStub({ d, top, from, size, k, host }: { d: string; top: Point; from: Point; size: BoxSize; k: number; host: Rect }) {
    const clip = useId()
    const over = (y: number) => `M${top.x} ${top.y - 3}V${(top.y + y * k).toFixed(1)}`
    return (
        <>
            <clipPath id={clip}><rect x={top.x - 40} y={top.y - 1.3 * k} width={80} height={from.y - top.y + 9} /></clipPath>
            <g clipPath={`url(#${clip})`}>
                <Cable d={d} state="plain" size={size} k={k} host={host} />
                <g fill="none" stroke="#000" strokeOpacity={0.13} strokeWidth={cableWidth(size, k) * 1.2}>
                    {[2, 4, 6.5, 9.5].map((y) => <path key={y} d={over(y)} />)}
                </g>
            </g>
        </>
    )
}

/** Nothing gets past here. */
export function CutMark({ x, y, r = 11 }: { x: number; y: number; r?: number }) {
    const a = r * 0.36
    return (
        <g className="mc-cut">
            <circle cx={x} cy={y} r={r} />
            <path d={`M${x - a} ${y - a}L${x + a} ${y + a}M${x + a} ${y - a}L${x - a} ${y + a}`} />
        </g>
    )
}
