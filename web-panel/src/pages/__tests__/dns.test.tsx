import { screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import { dnsStatus, dnsTest, dnsView, lineServer, server } from "@/test/fixtures/dns"
import { applied } from "@/test/fixtures/network"
import { routerAdvanced } from "@/test/fixtures/setup"
import { openRouterPage } from "@/test/router-page"

const open = (answers: Record<string, unknown> = {}) => openRouterPage("/dns", routerAdvanced, answers)
const box = (name: string) => screen.getByRole("region", { name })
const refused = (status: number, message: string, verdicts?: unknown[]) => new ApiError(message, undefined, status, verdicts ? { verdicts } : undefined)

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("the DNS page", () => {
    it("shows who answers now, and how fast", async () => {
        await open()
        const servers = await screen.findByRole("region", { name: "DNS servers" })
        expect(within(servers).getByText("Automatic. All are asked through the VPN, and the first answer counts.")).toBeInTheDocument()
        expect(within(servers).getByText("Cloudflare")).toBeInTheDocument()
        expect(within(servers).getAllByText(/over Home fiber/)).toHaveLength(2)
        await waitFor(() => expect(within(servers).getAllByText("In use")).toHaveLength(4))
        expect(within(servers).getByText("74 ms")).toBeInTheDocument()
    })

    it("shows the backup in use while the first server of Automatic is silent", async () => {
        await open({
            "GET /network/dns": dnsView({ auto_ordered: { foreign: true } }),
            "GET /network/dns/status": dnsStatus({ foreign: [server({ up: false, in_use: false, why: "silent" }), server({ id: "8.8.8.8" })], domestic: [] }),
        })
        const servers = await screen.findByRole("region", { name: "DNS servers" })
        expect(within(servers).getByText("Automatic. Asked through the VPN, in this order.")).toBeInTheDocument()
        await waitFor(() => expect(within(servers).getAllByRole("listitem").map((r) => r.textContent)).toEqual([
            expect.stringMatching(/Cloudflare.*No answer/), expect.stringMatching(/Google.*In use/),
        ]))
    })

    it("says why a server is out, and never that all is well before it knows", async () => {
        await open({
            "GET /network/dns": dnsView({ foreign: ["9.9.9.9", "vpn"] }),
            "GET /network/dns/status": dnsStatus({ foreign: [server({ id: "9.9.9.9", up: false, in_use: false, why: "refused" }), server({ id: "vpn" })] }),
        })
        expect(await screen.findByText("Refuses to answer")).toBeInTheDocument()
        expect(screen.getByText("The VPN's own server")).toBeInTheDocument()
    })

    it("says so when it can't see how DNS is doing", async () => {
        await open({ "GET /network/dns/status": new ApiError("no answer", undefined, 500) })
        expect(await screen.findByText(/can't see right now if DNS works/)).toBeVisible()
        expect(screen.getByRole("region", { name: "DNS servers" })).toBeInTheDocument()
    })

    it("says which of the services beside the home's own is down", async () => {
        await open({ "GET /network/dns/status": { ...dnsStatus(), guest_names_down: true } })
        expect(await screen.findByText(/names for guests isn't running/)).toBeVisible()
        expect(screen.queryByText(/names for one of the Wi-Fi networks/)).not.toBeInTheDocument()
    })

    it("says that foreign names wait for the VPN", async () => {
        await open({ "GET /network/dns": dnsView({ vpn: false, auto: { foreign: [], domestic: [lineServer] } }), "GET /network/dns/status": dnsStatus({ foreign: [] }) })
        expect(await screen.findByText(/never asked over the home internet line/)).toBeInTheDocument()
        expect(screen.getByText("Nobody is asked until a VPN is on.")).toBeInTheDocument()
    })

    it("has nothing to set while there is no home network", async () => {
        await open({ "GET /network/dns": dnsView({ home: false }) })
        expect(await screen.findByText(/The home network is off/)).toBeInTheDocument()
        expect(screen.queryByRole("region")).not.toBeInTheDocument()
    })
})

describe("choosing servers", () => {
    const start = async (user: Awaited<ReturnType<typeof open>>["user"]) => {
        await user.click(await screen.findByRole("button", { name: "Change the servers for Foreign sites" }))
        await user.click(screen.getByRole("radio", { name: "Choose servers" }))
    }

    it("sends them in order and asks to keep them", async () => {
        const done = vi.spyOn(toast, "success")
        const { user, sent } = await open({ "PUT /network/dns/servers": applied() })
        await start(user)
        await user.click(screen.getByRole("combobox", { name: "Known servers" }))
        await user.click(await screen.findByRole("option", { name: "Quad9" }))
        await user.type(screen.getByLabelText("Another server"), "8.8.8.8{Enter}")
        expect(await screen.findByText("Answered in 41 ms")).toBeInTheDocument()
        await user.click(screen.getByRole("button", { name: "Use 8.8.8.8 earlier" }))
        await user.click(screen.getByRole("button", { name: "Save" }))
        expect(await screen.findByText("Google, Quad9")).toBeInTheDocument()
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(await screen.findByRole("button", { name: "Keep it" }))
        await waitFor(() => expect(done).toHaveBeenCalledWith("The DNS servers are saved"))
        expect(sent("PUT /network/dns/servers")).toEqual([{ foreign: ["8.8.8.8", "https://dns.quad9.net/dns-query"], domestic: [], family: false, confirmed: false }])
    })

    it("keeps out what the router calls no server", async () => {
        const { user } = await open({ "POST /network/dns/servers/try": refused(400, "Enter an IP address, tls://name or https://name/path.") })
        await start(user)
        await user.type(screen.getByLabelText("Another server"), "dns.google{Enter}")
        expect(await screen.findByRole("alert")).toHaveTextContent("Enter an IP address")
        await user.click(screen.getByRole("button", { name: "Save" }))
        expect(screen.getByRole("alert")).toHaveTextContent("Add at least one server")
    })

    it("asks for CONFIRM when a server doesn't answer", async () => {
        const said = refused(409, "confirmation required", [{ rule: "DNS_CHECK", level: "confirm", message: "8.8.8.8 didn't answer." }])
        const { user, sent } = await open({ "PUT /network/dns/servers": (body: unknown) => ((body as { confirmed: boolean }).confirmed ? applied() : said) })
        await start(user)
        await user.type(screen.getByLabelText("Another server"), "8.8.8.8{Enter}")
        await screen.findByText("Answered in 41 ms")
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(await screen.findByRole("button", { name: "Save" }))
        expect(await screen.findByText("8.8.8.8 didn't answer.")).toBeInTheDocument()
        await user.type(screen.getByRole("textbox"), "CONFIRM")
        await user.click(screen.getByRole("button", { name: "Save" }))
        await screen.findByRole("button", { name: "Keep it" })
        expect(sent("PUT /network/dns/servers").map((b) => (b as { confirmed: boolean }).confirmed)).toEqual([false, true])
    })

    it("goes back to Automatic", async () => {
        const { user, sent } = await open({ "GET /network/dns": dnsView({ foreign: ["9.9.9.9"], domestic: ["178.22.122.100"] }), "PUT /network/dns/servers": applied() })
        await user.click(await screen.findByRole("button", { name: "Change the servers for Domestic sites" }))
        await user.click(screen.getByRole("radio", { name: "Automatic" }))
        await user.click(screen.getByRole("button", { name: "Save" }))
        await user.click(await screen.findByRole("button", { name: "Save" }))
        await screen.findByRole("button", { name: "Keep it" })
        expect(sent("PUT /network/dns/servers")).toEqual([{ foreign: ["9.9.9.9"], domestic: [], family: false, confirmed: false }])
    })
})

describe("the rest of the page", () => {
    it("tests a name the way a device asks", async () => {
        const { user, sent } = await open()
        await user.type(await screen.findByLabelText("Name to test"), "example.com{Enter}")
        const card = box("Test a name")
        expect(await within(card).findByText("Asked through the VPN")).toBeInTheDocument()
        expect(within(card).getByText("Answered in 78 ms")).toBeInTheDocument()
        expect(sent("POST /network/dns/test")).toEqual([{ name: "example.com" }])
    })

    it("tells a name that isn't there from a server that is silent", async () => {
        const nobody = { ok: false, addrs: [], ms: 0 }
        const { user } = await open({ "POST /network/dns/test": dnsTest({ home: { ...nobody, code: "no_name" }, servers: [{ ...server(), reply: { ...nobody, code: "silent" } }] }) })
        await user.type(await screen.findByLabelText("Name to test"), "nope.example{Enter}")
        expect(await screen.findByText("No such name")).toBeInTheDocument()
        expect(screen.getByText("No answer")).toBeInTheDocument()
    })

    it("adds, turns off and removes a name at home", async () => {
        const done = vi.spyOn(toast, "success")
        const nas = { id: 3, name: "nas.home", address: "10.77.0.20", enabled: true }
        const { user, sent } = await open({ "GET /network/dns": dnsView({ records: [nas] }), "PUT /network/dns/records/3": null, "DELETE /network/dns/records/3": null })
        await user.click(within(await screen.findByRole("region", { name: "Names at home" })).getByRole("button", { name: "Add" }))
        await user.type(screen.getByLabelText("Name"), "tv.home")
        await user.type(screen.getByLabelText("Address"), "10.77.0.30")
        await user.click(screen.getByRole("button", { name: "Save" }))
        await waitFor(() => expect(done).toHaveBeenCalledWith("tv.home is added"))
        expect(sent("POST /network/dns/records")).toEqual([{ name: "tv.home", address: "10.77.0.30", enabled: true }])

        await user.click(screen.getByRole("switch", { name: "nas.home" }))
        await waitFor(() => expect(done).toHaveBeenCalledWith("nas.home is off"))

        await user.click(screen.getByRole("button", { name: "Change nas.home" }))
        await user.click(screen.getByRole("button", { name: "Remove" }))
        expect(sent("DELETE /network/dns/records/3")).toEqual([])
        await user.click(within(await screen.findByRole("dialog", { name: "Remove nas.home?" })).getByRole("button", { name: "Remove" }))
        await waitFor(() => expect(done).toHaveBeenCalledWith("nas.home is removed"))
    })

    it("says so when the ad list couldn't be downloaded", async () => {
        const failed = vi.spyOn(toast, "error")
        const { user } = await open({ "PUT /network/dns/ad-block": refused(502, "The ad list couldn't be downloaded. Check the VPN and try again.") })
        await user.click(await screen.findByRole("switch", { name: "Block ads" }))
        await waitFor(() => expect(failed).toHaveBeenCalledWith("That didn't work", { description: "The ad list couldn't be downloaded. Check the VPN and try again." }))
    })

    it("turns Family DNS on as a change that comes back by itself", async () => {
        const { user, sent } = await open({ "PUT /network/dns/servers": applied() })
        await user.click(await screen.findByRole("switch", { name: "Family DNS" }))
        await user.click(await screen.findByRole("button", { name: "Turn on" }))
        await screen.findByRole("button", { name: "Keep it" })
        expect(sent("PUT /network/dns/servers")).toEqual([{ foreign: [], domestic: [], family: true, confirmed: false }])
    })

    it("clears the kept answers", async () => {
        const done = vi.spyOn(toast, "success")
        const { user } = await open()
        await user.click(await screen.findByRole("button", { name: "Clear" }))
        await waitFor(() => expect(done).toHaveBeenCalledWith("The kept answers are cleared"))
    })
})
