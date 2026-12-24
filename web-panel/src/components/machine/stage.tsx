import { useRef, type CSSProperties } from "react"
import { useTranslation } from "react-i18next"
import { Wifi } from "lucide-react"
import { cn } from "@nasnet-community/ui"
import { Around } from "@/components/motion/around"
import { useAsleep } from "@/components/motion/hooks"
import { play } from "@/components/motion/motion"
import "@/components/motion/motion.css"
import { Cable, CableStub, CutMark } from "./cable"
import { FRONT, INK, SERVER_INK, type Picture } from "./geometry"
import { PhoneArcs } from "./phone-arcs"
import { pictureUrl, type Theme } from "./pictures"
import { moment } from "./moment"
import { plan } from "./plan"
import { change } from "./play"
import type { Art, Mark, Scene } from "./scene"
import { ShieldMark } from "./shield"
import { useDark } from "./use-dark"
import { useRoom } from "./use-room"
import "./machine.css"

const px = (v: number) => Math.round(v * 100) / 100

function PictureView({ picture: p, theme }: { picture: Picture; theme: Theme }) {
    return <img className="mc-pic" data-id={p.id} src={pictureUrl(p.name, theme)} alt="" draggable={false} style={{ left: px(p.x), top: px(p.y), width: px(p.w), height: px(p.h) }} />
}

function ArtView({ art: a }: { art: Art }) {
    switch (a.kind) {
        case "wire":
            return (
                <>
                    <path className="mc-wire" data-state={a.state} d={a.d} />
                    {a.state === "live" && <path className="mc-flow" d={a.d} />}
                </>
            )
        case "cable":
            return <Cable {...a} />
        case "stub":
            return <CableStub {...a} />
        case "arcs":
            return <PhoneArcs {...a} />
        case "shield":
            return <ShieldMark {...a} />
        case "light":
            return <circle className="mc-led" data-state={a.state} cx={a.x} cy={a.y} r={a.r} />
        case "ring":
            return <rect className="mc-ring" data-asked={a.asked !== undefined || undefined} style={{ "--i": a.asked } as CSSProperties} x={a.x} y={a.y} width={a.w} height={a.h} rx={a.r} />
        case "band":
            return <rect className="mc-band" data-look={a.look} x={a.x} y={a.y} width={a.w} height={a.h} rx={10} />
        case "cut":
            return <CutMark x={a.x} y={a.y} r={a.r} />
    }
}

function MarkView({ mark: m, w, dir }: { mark: Mark; w: number; dir: "ltr" | "rtl" }) {
    // the drawing is told as a whole, see describe.ts
    const own = { "data-id": m.id, "aria-hidden": m.kind !== "slot" || undefined }
    switch (m.kind) {
        case "node":
            return (
                <div {...own} className="mc-node" data-state={m.state} style={{ left: px(m.x), top: px(m.y), width: m.r * 2, height: m.r * 2 }}>
                    <m.icon size={m.r < 20 ? 18 : 20} aria-hidden />
                </div>
            )
        case "label":
            return (
                <div
                    {...own} className="mc-label" data-side={m.side} data-look={m.look} data-tone={m.tone} data-wrap={m.wrap || undefined} data-tight={m.tight || undefined}
                    style={{ top: px(m.y), maxWidth: Math.max(24, px(m.max)), ...(m.side === "left" ? { right: px(w - m.x) } : { left: px(m.x) }) }}
                >
                    {m.name && <b dir="auto" title={m.name}>{m.name}</b>}
                    {m.detail && <span className={cn(m.code && "mc-code")} dir={m.code ? "ltr" : "auto"} title={m.detail}>{m.detail}</span>}
                </div>
            )
        case "pill":
            return (
                <div {...own} className="mc-pill" data-state={m.state} dir={dir} style={{ left: px(m.x), top: px(m.y), height: m.h, maxWidth: px(m.max) }}>
                    {m.icon && <m.icon size={16} aria-hidden />}
                    <span className={cn(m.code && "mc-code")} dir={m.code ? "ltr" : "auto"} title={m.text}>{m.text}</span>
                </div>
            )
        case "portName":
            return <div {...own} className="mc-port" data-tight={m.tight || undefined} data-page={m.onPage || undefined} title={m.full} style={{ left: px(m.x), top: px(m.y) }}>{m.text}</div>
        case "sign":
            return (
                <div {...own} className="mc-sign" data-state={m.state || undefined} style={{ left: px(m.x), top: px(m.y), width: m.r * 2, height: m.r * 2 }}>
                    <Wifi size={Math.round(m.r * 1.15)} aria-hidden />
                </div>
            )
        case "slot":
            return <div {...own} className="mc-slot" dir={dir} style={{ left: px(m.x), top: px(m.y), width: m.w, height: m.h }}>{m.node}</div>
    }
}

export interface StageProps {
    /** Places everything for the room there is. */
    scene: (room: number) => Scene
    /** The whole drawing in words. */
    text: string
    /** Set when something in it can be used, such as a link. */
    interactive?: boolean
    /** Turning it on lets one light run through everything that works. On from the start it does nothing, so a reload stays calm. */
    celebrate?: boolean
    className?: string
}

interface View {
    scene: Scene | null
    as: string
    celebrate: boolean
}

/** Draws a scene as large as its container allows, and smaller as one piece when even that is too much. */
export function Stage({ scene, text, interactive, celebrate = false, className }: StageProps) {
    const { i18n } = useTranslation("machine")
    const [ref, room] = useRoom()
    const theme: Theme = useDark() ? "dark" : "light"
    const stage = useRef<HTMLDivElement>(null)
    // the word that it's finished may come a moment after the drawing has begun to change
    const last = useRef<Parameters<typeof moment>[2]>({ changes: [], at: 0 })
    const asleep = useAsleep<HTMLDivElement>()
    // nothing before the first measure, so a phone never fetches the wide picture
    const s = room === null ? null : scene(room)
    const scale = s && room ? Math.min(1, room / s.w) : 1
    const colors = {
        "--mc-ink": INK[theme], "--mc-front": FRONT[theme],
        "--mc-server-name": SERVER_INK.name[theme], "--mc-server-address": SERVER_INK.address[theme],
    } as CSSProperties
    // another width, theme or language is not something that happened to the machine
    const view: View = { scene: s, as: [room, theme, i18n.language].join(), celebrate }
    const before = (was: View) => {
        const el = stage.current
        if (!el || !was.scene || !s || was.as !== view.as) return
        const changes = plan(was.scene, s)
        const { w, h } = was.scene
        const parts = changes.length ? change(el, changes) : undefined
        if (parts) last.current = { changes, at: performance.now() }
        const party = celebrate && !was.celebrate
        if (!parts && !party && w === s.w && h === s.h) return
        return () => {
            if ((w !== s.w || h !== s.h) && el.parentElement) {
                // clipped, or its lower end lies over the words below while the room for it still opens
                const size = (w: number, h: number) => ({ width: `${px(w * scale)}px`, height: `${px(h * scale)}px`, overflowX: "visible", overflowY: "clip" })
                play(el.parentElement, [size(w, h), size(s.w, s.h)], { pace: "slow", ease: "in-out" })
            }
            parts?.()
            if (party) moment(el, s, last.current)
        }
    }
    return (
        <Around on={view} before={before}>
        <div ref={ref} className={cn("mc", className)} role={interactive ? "group" : "img"} aria-label={text}>
            {s && (
                <div ref={asleep} className="mc-fit" style={{ width: px(s.w * scale), height: px(s.h * scale) }}>
                    <div ref={stage} className={cn("mc-stage", s.brief && "mc-brief")} dir="ltr" style={{ ...colors, width: s.w, height: s.h, transform: scale < 1 ? `scale(${scale})` : undefined }}>
                        {s.layers.map((layer, i) => "pictures" in layer
                            ? <div key={i}>{layer.pictures.map((p, n) => <PictureView key={p.id ?? n} picture={p} theme={theme} />)}</div>
                            : (
                                <svg key={i} width={s.w} height={s.h} viewBox={`0 0 ${s.w} ${s.h}`} aria-hidden>
                                    {layer.art.map((a, n) => <g key={a.id ?? n} data-id={a.id}><ArtView art={a} /></g>)}
                                </svg>
                            ))}
                        {s.marks.map((m, i) => <MarkView key={m.id ?? i} mark={m} w={s.w} dir={i18n.dir()} />)}
                    </div>
                </div>
            )}
        </div>
        </Around>
    )
}
