import type { CSSProperties, ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@nasnet-community/ui"
import { Cable } from "@/components/machine"
import { BOXES, FRONT, INK, MAX_PORTS, PLUGS, placeBox, plugIn } from "@/components/machine/geometry"
import { pictureUrl } from "@/components/machine/pictures"
import { useDark } from "@/components/machine/use-dark"
import { useIsMobile } from "@/hooks/use-is-mobile"
import "@/components/machine/machine.css"

export interface StripPort {
    id: number
    /** Which way its cable goes: up to a line, down to the home. */
    plug?: "up" | "down"
    works?: boolean
    marked?: boolean
    words: ReactNode
}

/** Width of one port in the drawing's own pixels. */
const COLUMN = 127

function Front({ ports }: { ports: StripPort[] }) {
    const theme = useDark() ? "dark" : "light"
    const n = ports.length
    const box = BOXES.wide[n]
    const first = box.ports[0]
    const k = n > 1 ? COLUMN / (box.ports[1].x - first.x) : COLUMN / 68
    const top = first.y + PLUGS.wide.up.oy - 9
    const width = COLUMN * n
    const height = (first.y + first.h + 13 - top) * k
    const placed = placeBox({
        size: "wide", count: n, radio: false, k,
        x: COLUMN / 2 - (first.x - box.body.x) * k, y: (box.body.y - top) * k,
    })
    const plugs = ports.map((p, i) => (p.plug ? plugIn("wide", k, placed.sockets[i], p.plug) : null))
    const cable = (way: "up" | "down") => ports.map((p, i) => {
        const end = plugs[i]?.end
        return p.plug === way && end ? <Cable key={p.id} d={`M${end.x} ${end.y}V${way === "up" ? -4 : height + 4}`} state="plain" k={k} /> : null
    })
    return (
        <svg viewBox={`0 0 ${width} ${height}`} className="mc block w-full" aria-hidden style={{ "--mc-ink": INK[theme], "--mc-front": FRONT[theme] } as CSSProperties}>
            {placed.pictures.map((p) => <image key={p.name} href={pictureUrl(p.name, theme)} x={p.x} y={p.y} width={p.w} height={p.h} />)}
            {ports.map((p, i) => {
                const s = placed.sockets[i]
                return (
                    <g key={p.id}>
                        {p.marked && <rect className="mc-ring" x={s.x - s.w / 2 - 7 * k} y={s.y - 7 * k} width={s.w + 14 * k} height={s.h + 14 * k} rx={7 * k} />}
                        {p.plug && <circle className="mc-led" data-state={p.works ? "works" : "cable"} cx={s.led.x} cy={s.led.y} r={2.4 * k} />}
                    </g>
                )
            })}
            {cable("down")}
            {plugs.map((p, i) => p && <image key={ports[i].id} href={pictureUrl(p.picture.name, theme)} x={p.picture.x} y={p.picture.y} width={p.picture.w} height={p.picture.h} />)}
            {cable("up")}
        </svg>
    )
}

/** The router's front, close up, with words under each port. A plain list when there are too many to draw. */
export function PortStrip({ ports, label }: { ports: StripPort[]; label: string }) {
    const phone = useIsMobile()
    const { i18n } = useTranslation()
    const drawn = ports.length > 0 && ports.length <= (phone ? 4 : MAX_PORTS)
    return (
        <div role="group" aria-label={label} className="overflow-hidden rounded-lg border-[1.5px] border-border-strong bg-surface">
            <div className="mx-auto" style={drawn ? { maxWidth: ports.length * COLUMN * 1.1 } : undefined}>
                {drawn && <Front ports={ports} />}
            </div>
            <div className={cn(drawn && "border-t border-border")}>
                {/* In the order of the sockets above, also in Persian. */}
                <div
                    dir={drawn ? "ltr" : undefined} className={cn("mx-auto", drawn ? "grid pt-3 pb-3.5" : "flex flex-col divide-y divide-border-subtle px-4")}
                    style={drawn ? { maxWidth: ports.length * COLUMN * 1.1, gridTemplateColumns: `repeat(${ports.length}, minmax(0, 1fr))` } : undefined}
                >
                    {ports.map((p) => <div key={p.id} dir={i18n.dir()} className={cn("min-w-0", drawn ? "px-1 text-center" : "py-2.5")}>{p.words}</div>)}
                </div>
            </div>
        </div>
    )
}
