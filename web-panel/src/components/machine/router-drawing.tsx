import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { describeRouter } from "./describe"
import type { Rect } from "./geometry"
import { routerScene, type RouterSceneInput } from "./router-scene"
import { Stage } from "./stage"
import type { BoxSize, LineState, MachineAway, MachineLine, MachinePath, MachinePort, MachineVpn, SetupKind } from "./types"

export interface RouterDrawingProps {
    ports: MachinePort[]
    wifi: boolean
    /** Follows the room there is when left out. */
    width?: BoxSize
    /** Internet lines. */
    up?: MachineLine[]
    /** What hangs on the home side. */
    down?: MachineLine[]
    paths?: { domestic?: MachinePath; foreign?: MachinePath }
    vpn?: MachineVpn
    /** People who come in from outside, over the home internet line. They take the place of the domestic sites. */
    away?: MachineAway
    /** What the drawing says as a whole. The first words of its text for screen readers. */
    title?: string
    /** Needed only while there are no lines yet that tell it. */
    setup?: SetupKind
    /** Written on the box, "This router" when left out. */
    name?: string
    /** Phones: a smaller box without port names. */
    dense?: boolean
    /** Phones: only a reminder, about 140 px high. */
    brief?: boolean
    /** In place of the circle on the Wi-Fi. */
    screen?: (at: Rect, brief: boolean) => ReactNode
    screenNote?: string
    /** Lights the Wi-Fi sign where `down` is left out. */
    wifiState?: LineState
    /** Turn it on once, when a setup is finished: one light runs through everything that works. */
    celebrate?: boolean
    className?: string
}

/** The user's own router with its real ports: the internet above it, the home below. */
export function RouterDrawing({ title, className, name, celebrate, away, ...rest }: RouterDrawingProps) {
    const { t } = useTranslation("machine")
    const input: RouterSceneInput = {
        ...rest,
        name: name ?? t("thisRouter"),
        away: away && {
            ...away,
            name: away.name ?? t("away.phones"),
            short: away.name ? undefined : t("away.phonesShort"),
            sub: away.sub ?? (away.count === undefined ? undefined : away.count ? t("away.connected", { count: away.count, n: String(away.count) }) : t("away.nobody")),
            viaName: away.viaName ?? t(away.via === "vps" ? "away.vps" : "away.modem"),
        },
        more: (n) => t("morePorts", { count: n, n: String(n) }),
    }
    return <Stage scene={(room) => routerScene(input, room)} text={describeRouter(input, t, title)} interactive={!!input.away?.code && !rest.brief} celebrate={celebrate} className={className} />
}
