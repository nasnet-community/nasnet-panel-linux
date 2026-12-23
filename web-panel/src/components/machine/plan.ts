import type { Picture } from "./geometry"
import type { Art, Mark, Scene } from "./scene"

/*
 * What happens to each part when a drawing changes, and when. Only the plan: play.ts does the moving.
 * Nothing is announced ahead: a cable is green, a label says "works", only once the line in front of it is there.
 */

export type Item = Art | Mark | (Picture & { kind: "picture" })

/** What one part does. The first four turn it on. */
export type Act =
    | "draw" // a line runs from its start to its end
    | "open" // Wi-Fi, one arc after the other
    | "fill" // the shield
    | "back" // it was cut and is whole again
    | "stop" // the flow halts, then the color goes, then the cross comes
    | "fade" | "enter" | "leave" | "stay"

export interface Change {
    id: string
    act: Act
    /** In ms from now. */
    start: number
    was?: Item
    now?: Item
    /** It has another place or shape. */
    moved: boolean
}

/** Lines that are found together follow each other. */
const STAGGER = 80
/** After this long whoever waits for the part may begin. */
export const TIME = { cable: 450, wire: 240, open: 300, fill: 260, stop: 180, move: 220 } as const

export const ON: Act[] = ["draw", "open", "fill", "back"]
const LINES = ["wire", "cable", "arcs", "shield"]
const works = (state: unknown) => state === "live" || state === "working"

export function itemsOf(scene: Scene): Map<string, Item> {
    const all: Item[] = scene.layers.flatMap((l): Item[] => ("pictures" in l ? l.pictures.map((p) => ({ ...p, kind: "picture" as const })) : l.art))
    return new Map([...all, ...scene.marks].filter((i) => i.id).map((i) => [i.id!, i]))
}

const stateOf = (i: Item) => ("state" in i ? i.state : undefined)

/** Everything that makes it look different where it is. */
function look(i: Item): string {
    switch (i.kind) {
        case "picture": return i.name
        case "node": return `${i.state} ${i.icon.displayName}`
        case "label": return [i.name, i.state, i.tone, i.side, i.look, i.wrap].join("|")
        case "pill": return `${i.state}|${i.text}`
        case "portName": return i.text
        case "ring": return String(i.asked !== undefined)
        case "band": return i.look
        case "cable": return `${i.state} ${!!i.cut}`
        default: return String(stateOf(i))
    }
}

function place(i: Item): string {
    if (i.kind === "wire" || i.kind === "cable" || i.kind === "stub") return i.d
    return [i.x, i.y, "r" in i ? i.r : "w" in i ? i.w : 0].map(Math.round).join()
}

function actOf(was: Item | undefined, now: Item | undefined): Act {
    if (!now) return "leave"
    const line = LINES.includes(now.kind)
    if (line && works(stateOf(now)) && !(was && works(stateOf(was)))) {
        if (was && stateOf(was) === "down") return "back"
        // a loose cable that is plugged in is whole already: it moves there and lights up
        if (was?.kind === "cable" && stateOf(was) !== "idle" && place(was) !== place(now)) return "back"
        return now.kind === "arcs" ? "open" : now.kind === "shield" ? "fill" : "draw"
    }
    if (!was) return "enter"
    if (look(was) === look(now)) return "stay"
    return line && works(stateOf(was)) ? "stop" : "fade"
}

function lead(c: Change): number {
    switch (c.act) {
        case "draw": return c.now?.kind === "cable" ? TIME.cable : TIME.wire
        case "open": return TIME.open
        case "fill": return TIME.fill
        case "back": case "stop": return TIME.stop
        default: return 0
    }
}

/** Only the parts something happens to, in the order they are drawn. */
export function plan(before: Scene, after: Scene): Change[] {
    const old = itemsOf(before)
    const next = itemsOf(after)
    const changes = new Map<string, Change>()
    for (const id of new Set([...next.keys(), ...old.keys()])) {
        const was = old.get(id)
        const now = next.get(id)
        const act = actOf(was, now)
        const moved = !!was && !!now && place(was) !== place(now)
        if (act !== "stay" || moved) changes.set(id, { id, act, was, now, moved, start: 0 })
    }
    // the plug of a loose cable end is the plug of the line that claims it
    const twin = (c: Change) => [...changes.values()].find((o) => o.act === "leave" && o.was?.kind === "picture" && look(o.was) === look(c.now!) && place(o.was) === place(c.now!))
    for (const c of [...changes.values()]) {
        const same = c.act === "enter" && c.now?.kind === "picture" ? twin(c) : undefined
        if (same) for (const id of [same.id, c.id]) changes.delete(id)
    }
    const isOn = (c?: Change) => !!c && ON.includes(c.act)
    const waitsFor = (c: Change) => changes.get(c.now?.after || "")
    // while the machine itself moves, nothing begins, and a line needs its circle first
    const settled = [...changes.values()].some((c) => c.moved && (c.now?.kind === "node" || c.now?.kind === "shield" || c.id === "box" || c.id.startsWith("rack:"))) ? TIME.move : 0
    const swaps = [...changes.values()].some((c) => c.act === "leave" && c.was?.kind === "node")
    const comes = [...changes.values()].some((c) => c.act === "enter" && c.now?.kind === "node")
    const first = [...changes.values()].filter((c) => isOn(c) && !isOn(waitsFor(c)))
    const known = new Map<string, number>()
    const startOf = (c: Change): number => {
        const seen = known.get(c.id)
        if (seen !== undefined) return seen
        known.set(c.id, 0) // two parts that wait for each other both begin
        // a circle and its name don't wait to be there, only to say that something works
        const w = c.act === "enter" && "kind" in c.now! && ["node", "label", "pill"].includes(c.now.kind) ? undefined : waitsFor(c)
        const start = w && (isOn(w) || (w.act === "stop" && c.act !== "stop")) ? startOf(w) + lead(w) : isOn(c) ? (settled || (comes ? 100 : 0)) + Math.min(first.indexOf(c), 5) * STAGGER
            : c.act === "enter" ? settled || (swaps ? 100 : 0) : 0
        // a plug has to be in before anything runs
        const late = c.act === "back" && c.moved && !settled ? start + TIME.move : start
        known.set(c.id, late)
        return late
    }
    for (const c of changes.values()) c.start = startOf(c)
    // the loose end of a cable goes when the new one has reached its port
    for (const c of changes.values()) {
        const gone = c.now?.kind === "cable" && c.act === "draw" && c.now.clears ? changes.get(c.now.clears) : undefined
        if (gone?.act === "leave") gone.start = c.start + lead(c) - 120
    }
    return [...changes.values()]
}
