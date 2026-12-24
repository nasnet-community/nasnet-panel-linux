import i18n from "@/i18n"
import { isFarsi } from "@/i18n/format"
import { vpnServerWords } from "@/components/dashboard/vpn-server-words"
import type { FlowEdgeStatus, FlowNodeStatus, FlowView } from "@/lib/types/flow"
import type { HomeVPNView } from "@/lib/types/home-vpn"

export const PEOPLE_AWAY = "people-away"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`routing:flow.away.${key}`, values)

// the map runs from left to right in every language
const onMap = (text: string) => (isFarsi() ? `\u2067${text}\u2069` : text)

const EDGE: Record<FlowNodeStatus, FlowEdgeStatus> = { ok: "ok", warn: "ok", down: "down", ghost: "ghost", off: "ghost" }

function statusOf(view: HomeVPNView): FlowNodeStatus {
    if (view.state === "switched_off") return "off"
    switch (view.health) {
        case "working": return "ok"
        case "line_down":
        case "vps_down":
        case "port_closed": return "down"
        default: return "warn"
    }
}

// raw, like everything else in the details: it gets pasted somewhere else
function wayLines({ host, port, line, modem, vps, site }: HomeVPNView): string[] {
    return [
        `${host}:${port}`,
        line && `line ${line.if_name}`,
        modem && `modem ${modem.opened_by}, outside ${modem.outside}`,
        vps && `vps ${vps.address}, node ${vps.node_id}, ${vps.tunnel}${vps.since ? ` since ${vps.since}` : ""}`,
        site && `site ${site.name}`,
    ].filter((l) => !!l) as string[]
}

/** The network map knows Xray, but not who comes in from outside before it. */
export function withPeopleAway(flow: FlowView, view: HomeVPNView | undefined): FlowView {
    const running = view?.state === "on" || view?.state === "switched_off"
    if (!view || !running || !flow.nodes.some((n) => n.id === "src-xray")) return flow
    const status = statusOf(view)
    return {
        ...flow,
        nodes: [...flow.nodes, {
            id: PEOPLE_AWAY, kind: "source", label: onMap(t("label")), status,
            sublabel: onMap(status === "off" ? t("off") : t("connected", { on: view.connected, count: view.people.length })),
            hint: status === "ok" ? undefined : vpnServerWords(view).sub,
            detail: [{ title: t("wayIn"), lines: wayLines(view) }],
        }],
        edges: [...flow.edges, { id: "e-away-xray", from: PEOPLE_AWAY, to: "src-xray", kind: "transport", status: EDGE[status], label: onMap(t(view.way === "vps" ? "vps" : "publicIP")) }],
    }
}
