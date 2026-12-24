import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { ApiError } from "@/lib/api"
import { openRouterPage } from "@/test/router-page"
import { viewNoDomesticLine, viewNoRouterSetup, viewNotSetUp } from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => vi.unstubAllGlobals())

const open = (view: unknown) => openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view })

describe("a router without a VPN server", () => {
    it("leads into the wizard's step", async () => {
        await open(viewNotSetUp)
        expect(await screen.findByRole("heading", { name: "The VPN server isn't set up" })).toBeVisible()
        expect(screen.getByRole("link", { name: "Set up" })).toHaveAttribute("href", "/setup?step=vpnServer")
    })

    it("says what is missing when it can't have one", async () => {
        await open(viewNoDomesticLine)
        expect(await screen.findByText(/It needs a home internet line/)).toBeVisible()
        expect(screen.queryByRole("link")).not.toBeInTheDocument()
    })

    it("asks for the router's own setup first", async () => {
        await open(viewNoRouterSetup)
        expect(await screen.findByRole("link", { name: "Set up this router" })).toHaveAttribute("href", "/setup")
    })

    it("doesn't take silence for nothing there", async () => {
        await open(new ApiError("no answer", undefined, 500))
        expect(await screen.findByText("The VPN server can't be read")).toBeVisible()
        expect(screen.queryByText("The VPN server isn't set up")).not.toBeInTheDocument()
    })
})
