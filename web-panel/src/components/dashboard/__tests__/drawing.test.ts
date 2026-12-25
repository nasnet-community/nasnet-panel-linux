import { Laptop, MonitorSmartphone, Tv } from "lucide-react"
import { describe, expect, it } from "vitest"
import type { NetworkInterfaceView, WifiLive } from "@/lib/types/network"
import type { OverviewServer } from "@/lib/types/setup"
import {
    overviewLineDown, overviewNotSetUp, overviewVPNDown, overviewWorking, serverOverviewEmpty, serverOverviewGood, serverOverviewThree,
} from "@/test/fixtures/setup"
import { deviceIcon, routerDrawing, serverDrawing } from "../drawing"
import { condition } from "../names"

const port = (n: number, over: Partial<NetworkInterfaceView> = {}) => ({
    id: n, if_name: `enp${n}s0`, phy: "", source: "eth_pci", carrier: true, usb_speed_mbit: 0, role: "unassigned", present: true, healthy: true, addrs: [], ...over,
}) as unknown as NetworkInterfaceView
const HOME = [port(10, { carrier: false }), port(2, { role: "wan" }), port(1, { role: "wan" }), port(3, { role: "lan" }), port(5, { if_name: "wlp4s0", phy: "phy0", source: "wifi_pci", role: "lan" })]
const states = (o: typeof overviewWorking, interfaces = HOME) => Object.fromEntries(routerDrawing(o, interfaces).ports.map((p) => [p.name, p.state]))

describe("routerDrawing", () => {
    it("shows the wired ports in order, the radio not among them", () => {
        const { ports, wifi } = routerDrawing(overviewWorking, HOME)
        expect(ports.map((p) => p.name)).toEqual(["enp1s0", "enp2s0", "enp3s0", "enp10s0"])
        expect(wifi).toBe(true)
    })

    it("lights a port only when it works", () => {
        expect(states(overviewWorking)).toEqual({ enp1s0: "works", enp2s0: "works", enp3s0: "works", enp10s0: "dark" })
        expect(states(overviewLineDown).enp1s0).toBe("cable")
        expect(states(overviewWorking, [port(4, { carrier: true })]).enp4s0).toBe("cable")
    })

    it("still has the ports in use when the list of ports is missing", () => {
        expect(states(overviewWorking, [])).toEqual({ enp1s0: "works", enp2s0: "works", enp3s0: "works" })
    })

    it("draws a line over Wi-Fi from the antenna", () => {
        const o = { ...overviewWorking, lines: [{ ...overviewWorking.lines[1], if_name: "wlp4s0" }] }
        expect(routerDrawing(o, HOME).up![0].port).toBe("wifi")
        // The card is unplugged, so it has no radio any more. It doesn't become a cable port.
        const gone = [...HOME.slice(0, 4), port(5, { if_name: "wlp4s0", source: "wifi_usb", role: "wan", present: false })]
        expect(routerDrawing(o, gone).up![0].port).toBe("wifi")
        expect(routerDrawing(o, gone).ports.map((p) => p.name)).not.toContain("wlp4s0")
    })

    it.each<[WifiLive["state"], number, string, string]>([
        ["on", 6, "live", "6 devices, 7.8 Mb/s now"],
        ["on", 0, "plain", "nobody yet"],
        ["starting", 0, "checking", "starting"],
        ["failed", 0, "down", "not working"],
        ["unknown", 0, "plain", "not known right now"],
        ["off", 0, "idle", "off"],
    ])("draws the home Wi-Fi as it is: %s with %i devices", (state, wifi, line, detail) => {
        const o = { ...overviewWorking, home: { ...overviewWorking.home, wifi, wifi_live: { state, reason: "" as const, network: "" } } }
        expect(routerDrawing(o, HOME).down!.find((l) => l.id === "wifi")).toMatchObject({ state: line, detail })
    })

    it("tells a VPN that doesn't answer apart from its line", () => {
        const d = routerDrawing(overviewVPNDown, HOME)
        expect(d.vpn).toMatchObject({ state: "down", over: "enp2s0", detail: "not answering" })
        expect(d.up![1]).toMatchObject({ state: "live", detail: "this line works" })
        expect(d.paths!.foreign).toEqual({ label: "Foreign sites, blocked", state: "down" })
        expect(routerDrawing(overviewVPNDown, HOME, true).paths!.foreign!.label).toBe("Foreign, blocked")
    })

    it("draws nothing as working before the setup", () => {
        const d = routerDrawing(overviewNotSetUp, HOME)
        expect([...d.up!, ...d.down!, d.paths!.domestic!, d.paths!.foreign!].every((x) => x.state === "idle")).toBe(true)
        expect(d.ports.some((p) => p.state === "works")).toBe(false)
    })
})

describe("serverDrawing", () => {
    it("shows people on one server and servers when there are several", () => {
        expect(serverDrawing(serverOverviewGood).people).toHaveLength(12)
        const d = serverDrawing(serverOverviewThree)
        expect(d.people).toBeUndefined()
        expect(d.servers!.map((s) => s.people!.label)).toEqual(["5 people", "4 people", "3 people"])
    })

    it("claims no working internet while nobody is on", () => {
        expect(serverDrawing(serverOverviewEmpty).internet).toEqual({ state: "plain" })
    })

    it("shows every state a server can be in", () => {
        const states = ["working", "down", "maintenance", "off", "something new"]
        const servers = states.map((state, i) => ({ ...serverOverviewThree.servers[0], node_id: i, state: state as OverviewServer["state"] }))
        expect(serverDrawing({ ...serverOverviewThree, servers }).servers!.map((s) => s.state)).toEqual(["live", "down", "idle", "idle", "plain"])
    })

    it("tells a busy server from its numbers", () => {
        const [server] = serverOverviewThree.servers
        expect(condition({ ...server, cpu_pct: 84.9, memory_pct: 10, disk_pct: 10 })).toBe("good")
        expect(condition({ ...server, cpu_pct: 99, memory_pct: 10, disk_pct: 10 })).toBe("busy")
        expect(condition({ ...server, cpu_pct: 10, memory_pct: 10, disk_pct: 95 })).toBe("problem")
        expect(condition({ ...server, state: "down", cpu_pct: 99 })).toBe("offline")
    })

    it("calls the built-in server by a name people know", () => {
        const o = { ...serverOverviewGood, servers: [{ ...serverOverviewGood.servers[0], name: "Local" }] }
        expect(serverDrawing(o).name).toBe("This server")
        expect(serverDrawing(o, "router").name).toBe("This router")
    })
})

describe("deviceIcon", () => {
    it("guesses from the name and stays plain when it can't", () => {
        expect(deviceIcon({ name: "Living room TV" })).toBe(Tv)
        expect(deviceIcon({ name: "لپ تاپ سارا" })).toBe(Laptop)
        expect(deviceIcon({ name: "ESP_1A2B" })).toBe(MonitorSmartphone)
    })
})
