import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import type { Picture, Point, Rect } from "./geometry"
import type { BoxSize, LineState, Tone, VpnState } from "./types"

/** What a part is, so a drawing that changes can tell what became of it. Without an id it just changes. */
interface Part {
    id?: string
    /** When both begin to work at once, this part waits for that one. */
    after?: string
}

/** Drawn as SVG, in order. */
export type Art = Part & (
    | { kind: "wire"; d: string; state: LineState }
    | { kind: "cable"; d: string; state: LineState; size: BoxSize; k: number; host?: Rect; cut?: Point; /** The part it takes the place of. */ clears?: string }
    | { kind: "stub"; d: string; top: Point; from: Point; size: BoxSize; k: number; host: Rect }
    | { kind: "arcs"; x: number; y: number; angle: number; from: number; to: number; state: LineState }
    | { kind: "shield"; x: number; y: number; r: number; state: VpnState }
    | { kind: "light"; x: number; y: number; r: number; state: "works" | "cable" }
    | { kind: "ring"; x: number; y: number; w: number; h: number; r: number; /** Its place among the ports that are being asked. */ asked?: number }
    | { kind: "band"; x: number; y: number; w: number; h: number; look: "firewall" | "taken" | "outline" }
    | { kind: "cut"; x: number; y: number; r: number }
)

/** Drawn as HTML on top of everything. */
export type Mark = Part & (
    | { kind: "node"; x: number; y: number; r: number; icon: LucideIcon; state: LineState }
    | {
        kind: "label"; x: number; y: number; max: number
        /** right: the text starts at x. left: it ends there. center: under or over it. */
        side: "right" | "left" | "center"
        name?: string; detail?: string; tone?: Tone
        /** Of the thing it names. A new detail without a new state changes silently. */
        state?: LineState | VpnState
        look?: "ink" | "server" | "machine" | "small"
        /** Goes over two lines instead of being cut. */
        wrap?: boolean | "detail"
        /** Latin and monospaced whatever the language: addresses, port names. */
        code?: boolean
        tight?: boolean
    }
    | { kind: "pill"; x: number; y: number; h: number; max: number; icon?: LucideIcon; text: string; state: LineState; code?: boolean }
    | { kind: "portName"; x: number; y: number; text: string; full: string; tight: boolean; size?: number; onPage?: boolean }
    | { kind: "sign"; x: number; y: number; r: number; state: LineState | "" }
    | { kind: "slot"; x: number; y: number; w: number; h: number; node: ReactNode }
)

export type Layer = { pictures: Picture[] } | { art: Art[] }

export interface Scene {
    w: number
    h: number
    /** Small print and thin lines, for the drawings that only remind. */
    brief?: boolean
    layers: Layer[]
    marks: Mark[]
}

export const toneOf = (state: LineState | VpnState, tone?: Tone): Tone =>
    tone ?? (state === "down" ? "bad" : state === "connecting" ? "wait" : "muted")
