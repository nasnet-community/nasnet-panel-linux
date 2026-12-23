import { useTranslation } from "react-i18next"
import { known, knownVpn } from "./router-scene"
import { RouterDrawing } from "./router-drawing"
import { Stage } from "./stage"
import { useRoom } from "./use-room"
import { ROUTE_BELOW, routeScene, type RouteInput, type RouteVpn } from "./vpn-route-scene"

export interface VpnRouteProps extends Omit<RouteInput, "name"> {
    /** Written under the box, "This router" when left out. */
    name?: string
    className?: string
}

const inUse = (vpns: RouteVpn[]) => vpns.find((v) => v.state === "working") ?? vpns.find((v) => v.state === "connecting") ?? vpns[0]

/** The way to the foreign sites: this router, its line and the VPNs. */
export function VpnRoute({ name, className, ...rest }: VpnRouteProps) {
    const { t } = useTranslation("machine")
    const [ref, room] = useRoom()
    const input: RouteInput = { ...rest, name: name ?? t("thisRouter") }
    const { lines, vpns, sites } = input
    const item = (what: string, state: string) => t("say.item", { what, state })
    const named = (label: string, detail?: string) => (detail ? `${label}, ${detail}` : label)
    const text = [
        t("say.router", { name: input.name }),
        ...lines.map((l) => item(named(l.label, l.detail), t(`state.${known(l.state)}`))),
        ...vpns.map((v) => {
            const state = knownVpn(v.state)
            return item(named(v.label, v.detail), state === "none" ? t("vpn.outline") : t(`vpn.${state === "outline" ? "spare" : state}`))
        }),
        item(sites.label, t(`state.${known(sites.state)}`)),
    ].join(" ")

    if (room !== null && room < ROUTE_BELOW) {
        // too narrow to go along: the same way, upwards, with the VPN that is in use
        const vpn = inUse(vpns)
        const line = lines.find((l) => l.id === vpn?.over) ?? lines[0]
        return (
            <div ref={ref} className={className}>
                <RouterDrawing
                    ports={input.ports}
                    wifi={input.wifi}
                    setup="two_lines"
                    up={line ? [{ ...line, kind: "foreign" }] : []}
                    vpn={vpn ? { state: vpn.state, label: vpn.label, detail: vpn.detail, over: line?.port } : { state: "none", label: "" }}
                    paths={{ foreign: sites }}
                    name={input.name}
                />
            </div>
        )
    }
    return (
        <div ref={ref} className={className}>
            {room !== null && <Stage scene={(width) => routeScene(input, width)} text={text} />}
        </div>
    )
}
