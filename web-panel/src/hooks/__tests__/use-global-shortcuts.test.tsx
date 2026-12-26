import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useLocation } from "react-router"
import type { PanelRole } from "@/lib/types/setup"
import { useGlobalShortcuts } from "../use-global-shortcuts"

function Page({ role }: { role: PanelRole }) {
    useGlobalShortcuts(role)
    const { pathname, hash } = useLocation()
    return <output>{pathname + hash}</output>
}

async function press(role: PanelRole, keys: string) {
    render(<MemoryRouter initialEntries={["/settings"]}><Page role={role} /></MemoryRouter>)
    await userEvent.keyboard(keys)
    return screen.getByRole("status").textContent
}

describe("g and a letter", () => {
    it.each([["gd", "/dashboard"], ["gw", "/wan"], ["gl", "/lan"], ["gi", "/wifi"], ["gv", "/wan#vpn"], ["gs", "/subscriptions"], ["gn", "/nodes"], ["gu", "/users"]])(
        "%s opens %s on a router", async (keys, page) => expect(await press("router", keys)).toBe(page))

    it("opens no router page on a VPN server", async () => {
        expect(await press("server", "gw")).toBe("/settings")
    })
})
