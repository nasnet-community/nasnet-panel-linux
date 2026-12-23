import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { answerApi } from "@/test/answers"
import { serverAdvanced, serverEasy } from "@/test/fixtures/setup"
import { BasicDashboard } from "../basic-dashboard"
import { show } from "./render"

const nodes = [
    { id: 7, name: "Local", connect_mode: "local", is_active: true, is_online: true, ip: "203.0.113.10" },
    { id: 4, name: "Berlin", connect_mode: "direct", is_active: true, is_online: true, ip: "198.51.100.9" },
]

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

it.each([["the Server page in Easy", serverEasy, "/server"], ["its node in Advanced", serverAdvanced, "/nodes/7"]])("links this server to %s", async (_, view, to) => {
    answerApi(view, { "GET /nodes": nodes })
    localStorage.setItem("nasnet-panel.mode", JSON.stringify(view))
    show(<BasicDashboard role="server" />)
    expect(await screen.findByRole("link", { name: /This server/ })).toHaveAttribute("href", to)
    expect(screen.getByRole("link", { name: /Berlin/ })).toHaveAttribute("href", "/nodes/4")
})
