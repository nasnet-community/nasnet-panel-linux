import { describe, expect, it } from "vitest"
import { activeNavHref, advancedPage, navFor, navItemWords, palettePages } from "../nav-config"

const labels = (items: { label: string }[]) => items.map((i) => i.label)

describe("the tabs", () => {
    it("are five in Easy on a router, and ten in Advanced", () => {
        expect(labels(navFor("router", "easy"))).toEqual(["Dashboard", "WAN", "LAN", "WIFI", "VPN"])
        expect(labels(navFor("router", "advanced"))).toEqual([
            "Dashboard", "WAN", "LAN", "WIFI", "VPN", "Subscriptions", "Nodes", "Hosts", "Certificates", "Logs",
        ])
    })

    it("are three in Easy on a VPN server, and six in Advanced", () => {
        expect(labels(navFor("server", "easy"))).toEqual(["Dashboard", "Subscriptions", "Server"])
        expect(labels(navFor("server", "advanced"))).toEqual(["Dashboard", "Subscriptions", "Nodes", "Hosts", "Certificates", "Logs"])
    })

    it("have the VPN server behind VPN once it is set up, on a router only", () => {
        expect(labels(navFor("router", "easy", true))).toEqual(["Dashboard", "WAN", "LAN", "WIFI", "VPN", "VPN server"])
        expect(labels(navFor("router", "advanced", true)).slice(4, 7)).toEqual(["VPN", "VPN server", "Subscriptions"])
        expect(navFor("server", "easy", true)).toEqual(navFor("server", "easy"))
        expect(activeNavHref(navFor("router", "easy", true), "/vpn-server")).toBe("/vpn-server")
    })

    it("mark the tab a page belongs to", () => {
        const tabs = navFor("router", "advanced")
        expect(activeNavHref(tabs, "/nodes/3")).toBe("/nodes")
        expect(activeNavHref(tabs, "/audit")).toBe("/access-logs")
        expect(activeNavHref(tabs, "/router/flow")).toBeUndefined()
    })
})

describe("the Advanced pages", () => {
    it.each([
        ["/subscriptions", "Subscriptions"], ["/nodes/3", "Nodes"], ["/hosts", "Hosts"], ["/certificates", "Certificates"],
        ["/access-history", "Logs"], ["/audit", "Logs"], ["/router/flow", "Traffic flow"], ["/settings/router", "Settings"],
        ["/server", "Nodes"],
    ])("on a router include %s", (href, label) => {
        expect(advancedPage("router", href)?.label).toBe(label)
    })

    it.each(["/dashboard", "/wan", "/lan", "/wifi", "/vpn", "/vpn-server", "/users", "/users/4", "/backup", "/alerts", "/settings"])("never include %s", (href) => {
        expect(advancedPage("router", href)).toBeUndefined()
    })

    it("leave a VPN server its subscriptions and its Server page", () => {
        expect(advancedPage("server", "/subscriptions")).toBeUndefined()
        expect(advancedPage("server", "/server")).toBeUndefined()
        expect(advancedPage("server", "/server?tab=network")?.label).toBe("Nodes")
        expect(advancedPage("server", "/nodes")?.label).toBe("Nodes")
    })
})

describe("the search", () => {
    const find = (role: "router" | "server", mode: "easy" | "advanced", q: string) =>
        palettePages(role, mode).filter((p) => navItemWords(p, role).includes(q)).map((p) => p.href)

    it("finds Traffic flow by flow, in both modes", () => {
        expect(find("router", "easy", "flow")).toEqual(["/router/flow"])
        expect(find("router", "advanced", "flow")).toEqual(["/router/flow"])
    })

    it("finds every tab, Easy or not", () => {
        for (const role of ["router", "server"] as const) {
            const hrefs = palettePages(role, "easy").map((p) => p.href)
            for (const tab of [...navFor(role, "easy", true), ...navFor(role, "advanced", true)]) expect(hrefs).toContain(tab.href)
        }
    })

    it("has no router pages on a VPN server", () => {
        const hrefs = palettePages("server", "advanced").map((p) => p.href)
        for (const href of ["/wan", "/lan", "/wifi", "/vpn", "/vpn-server", "/router/flow"]) expect(hrefs).not.toContain(href)
    })
})
