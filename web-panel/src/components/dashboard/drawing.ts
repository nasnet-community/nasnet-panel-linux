import { Laptop, Monitor, MonitorSmartphone, Printer, Server, Smartphone, Speaker, Tablet, Tv, type LucideIcon } from "lucide-react"
import i18n from "@/i18n"
import type { LineState, MachineLine, MachinePort, MachineVpn, PortId, RouterDrawingProps, ServerDrawingProps } from "@/components/machine"
import { isRadio } from "@/lib/router-ports"
import type { NetworkInterfaceView } from "@/lib/types/network"
import type { NetworkOverview, OverviewDevice, OverviewLine, OverviewPath, OverviewVPN, ServerOverview } from "@/lib/types/setup"
import { rate } from "./format"
import { condition, isRunning, serverName } from "./names"

const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`dashboard:drawing.${key}`, options)
const people = (key: string, n: number) => i18n.t(`dashboard:${key}`, { count: n, n: String(n) })

const KINDS: [RegExp, LucideIcon][] = [
    [/\btv\b|television|chromecast|roku|تلویزیون/i, Tv],
    [/laptop|macbook|notebook|لپ/i, Laptop],
    [/tablet|ipad|تبلت/i, Tablet],
    [/phone|pixel|galaxy|redmi|android|گوشی|موبایل/i, Smartphone],
    [/print|چاپگر|پرینتر/i, Printer],
    [/speaker|sonos|homepod|بلندگو|اسپیکر/i, Speaker],
    [/\bnas\b|server|synology|سرور/i, Server],
    [/desktop|\bpc\b|imac|کامپیوتر/i, Monitor],
]

/** A guess from the name, and a plain device when it says nothing. */
export const deviceIcon = (d: Pick<OverviewDevice, "name">): LucideIcon => KINDS.find(([re]) => re.test(d.name))?.[1] ?? MonitorSmartphone

/** The VPN foreign sites use, or would use. */
export function mainVPN(o: NetworkOverview): OverviewVPN | undefined {
    const foreign = o.paths.find((p) => p.id === "foreign")
    return o.vpns.find((v) => v.name === foreign?.vpn) ?? o.vpns.find((v) => v.state === "in_use") ?? o.vpns.find((v) => v.state !== "off") ?? o.vpns[0]
}

export const pathState = (p: OverviewPath | undefined): LineState => {
    switch (p?.state) {
        case "working": return "live"
        case "blocked":
        case "down": return "down"
        case "waiting": return "checking"
        default: return "idle"
    }
}

function portsOf(o: NetworkOverview, interfaces: NetworkInterfaceView[]): MachinePort[] {
    const wired = interfaces.filter((i) => !isRadio(i) && i.present)
    const ports = new Map<string, MachinePort>()
    for (const i of wired) {
        const works = i.carrier && i.healthy && i.role !== "unassigned"
        ports.set(i.if_name, { id: i.if_name, name: i.if_name, state: works ? "works" : i.carrier ? "cable" : "dark", usb: i.usb_speed_mbit > 0 })
    }
    // The ports in use are known from the overview too, should the list be missing.
    const radio = new Set(interfaces.filter(isRadio).map((i) => i.if_name))
    for (const l of o.lines) {
        if (radio.has(l.if_name)) continue
        const known = ports.get(l.if_name)
        ports.set(l.if_name, { ...(known ?? { id: l.if_name, name: l.if_name }), state: l.state === "down" ? (known?.state === "works" ? "cable" : known?.state ?? "cable") : "works" })
    }
    for (const d of o.home.devices) {
        if (d.by === "cable" && d.port && !ports.has(d.port)) ports.set(d.port, { id: d.port, name: d.port, state: "works" })
    }
    return [...ports.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
}

function lineOf(l: OverviewLine, portOf: (name: string) => PortId | "wifi", vpnDown: boolean): MachineLine {
    const now = l.state === "down" ? t("lineDown") : l.state === "slow" ? t("lineSlow") : vpnDown ? t("lineWorks") : t("now", { rate: rate(l.rx_bps + l.tx_bps) })
    return {
        id: l.if_name,
        port: portOf(l.if_name),
        label: l.label || l.if_name,
        detail: now,
        state: l.state === "down" ? "down" : "live",
        kind: l.slot.startsWith("domestic") ? "domestic" : "foreign",
        tone: l.state === "slow" ? "wait" : l.state === "down" ? "bad" : "muted",
    }
}

function vpnOf(o: NetworkOverview, foreign: OverviewPath | undefined, portOf: (name: string) => PortId | "wifi"): MachineVpn | undefined {
    const v = mainVPN(o)
    if (!v) return undefined
    const over = foreign?.line_if || o.lines.find((l) => l.label === v.line)?.if_name
    const state = foreign?.state === "blocked" || v.state === "down" ? "down"
        : v.state === "in_use" || v.state === "spare" ? "working"
            : v.state === "connecting" ? "connecting" : "outline"
    return { state, over: over ? portOf(over) : undefined, label: v.name, detail: t(`vpn.${state}`) }
}

/** This router as it is now, for the drawing. */
export function routerDrawing(o: NetworkOverview, interfaces: NetworkInterfaceView[], phone = false): RouterDrawingProps {
    const ports = portsOf(o, interfaces)
    const radio = interfaces.some((i) => isRadio(i) && i.present)
    const setUp = o.state !== "not_set_up"
    if (!setUp) {
        const idle = { state: "idle" as const, detail: t("notSet") }
        return {
            ports: ports.map((p) => ({ ...p, state: p.state === "works" ? "cable" : p.state })),
            wifi: radio, setup: "two_lines",
            up: [{ id: "domestic", label: t("domesticLine"), kind: "domestic", ...idle }, { id: "foreign", label: "Starlink", kind: "foreign", ...idle }],
            down: [{ id: "wired", label: t("wired"), ...idle }, ...(radio ? [{ id: "wifi", port: "wifi" as const, label: t("wifi"), ...idle }] : [])],
            paths: { domestic: { label: i18n.t("dashboard:path.domestic"), state: "idle" }, foreign: { label: i18n.t("dashboard:path.foreign"), state: "idle" } },
            vpn: { state: "outline", label: "NasNet VPN", detail: t("notSet") },
        }
    }
    const air = new Set(interfaces.filter(isRadio).map((i) => i.if_name))
    const portOf = (name: string): PortId | "wifi" => (air.has(name) ? "wifi" : name)
    const domestic = o.paths.find((p) => p.id === "domestic")
    const foreign = o.paths.find((p) => p.id === "foreign")
    const blocked = foreign?.state === "blocked"
    const { home } = o

    const lines = new Set(o.lines.map((l) => l.if_name))
    const homePorts = [...new Set([
        ...home.devices.filter((d) => d.by === "cable" && d.port).map((d) => d.port),
        ...interfaces.filter((i) => !isRadio(i) && i.carrier && (i.role === "lan" || i.role === "lan_member") && !lines.has(i.if_name)).map((i) => i.if_name),
    ])]
    const down: MachineLine[] = [{
        id: "wired",
        port: homePorts[0],
        morePorts: homePorts.slice(1),
        label: home.wired ? people("wiredDevices", home.wired) : t("wired"),
        detail: home.wired ? t("now", { rate: rate(home.wired_bps) }) : t("nobody"),
        state: home.wired ? "live" : homePorts.length ? "plain" : "idle",
        tone: "muted",
    }]
    if (radio || home.wifi_name) {
        const live = home.wifi_live.state
        down.push({
            id: "wifi",
            port: "wifi",
            label: home.wifi_name || t("wifi"),
            detail: live === "off" ? t("off") : live === "failed" ? t("lineDown") : live === "starting" ? t("wifiStarting")
                : home.wifi ? t("wifiNow", { devices: people("devices", home.wifi), rate: rate(home.wifi_bps) }) : t(live === "on" ? "nobody" : "wifiUnknown"),
            state: live === "off" ? "idle" : live === "failed" ? "down" : live === "starting" ? "checking" : home.wifi ? "live" : "plain",
            tone: "muted",
        })
    }
    return {
        ports,
        wifi: radio || !!home.wifi_name,
        up: o.lines.map((l) => lineOf(l, portOf, blocked && l.if_name === foreign?.line_if)),
        down,
        paths: {
            domestic: { label: i18n.t("dashboard:path.domestic"), state: pathState(domestic) },
            foreign: { label: blocked ? t(phone ? "foreignBlockedShort" : "foreignBlocked") : i18n.t("dashboard:path.foreign"), state: pathState(foreign) },
        },
        vpn: vpnOf(o, foreign, portOf),
    }
}

/** The server with its people, or each server when there are more. */
export function serverDrawing(o: ServerOverview, role: "router" | "server" = "server"): ServerDrawingProps {
    const live = (running: boolean, n: number): LineState => (!running ? "down" : n ? "live" : "plain")
    const internet = { state: (o.people.connected ? "live" : "plain") as LineState }
    if (o.servers.length > 1) {
        return {
            internet,
            servers: o.servers.map((s) => {
                const c = condition(s), up = isRunning(c)
                return {
                    id: String(s.node_id),
                    name: serverName(s.name, role),
                    address: s.address,
                    state: up ? "live" : c === "maintenance" || c === "off" ? "idle" : c ? "down" : "plain",
                    busy: c === "busy",
                    people: { label: people("peopleCount", s.people), detail: people("devices", s.devices), state: live(up || !c, s.people) },
                }
            }),
        }
    }
    const [one] = o.servers
    const c = one && condition(one)
    return {
        internet,
        name: one ? serverName(one.name, role) : undefined,
        address: one?.address,
        busy: c === "busy" || o.health.state === "busy",
        running: !c || isRunning(c),
        people: o.now.map((p) => ({ id: String(p.subscription_id), name: p.name, detail: people("devices", p.devices), devices: p.devices, state: "live" as const })),
    }
}
