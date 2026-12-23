import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { ServerList } from "../server-list"
import { copyToClipboard } from "@/lib/utils"
import type { SubPanelServer } from "@/lib/types/sub-panel"

vi.mock("@/lib/utils", async (original) => ({
    ...(await original<typeof import("@/lib/utils")>()),
    copyToClipboard: vi.fn(async () => true),
}))

const server = (name: string, protocol: string, link: string): SubPanelServer => ({
    name, protocol, link, country_code: "", flag: "", network: "tcp", security: "none", address: "203.0.113.24", port: 443,
    is_online: false, last_activity_at: null, account_email: "", data_used: 0, data_used_display: "0 B",
})

describe("ServerList", () => {
    // SOCKS and HTTP have no link an app can add.
    it("offers a link only where there is one", async () => {
        render(<ServerList uuid="u" label="Sara" subscriptionUrl="https://example.com/sub/u"
            servers={[server("One", "SHADOWSOCKS", "ss://a@203.0.113.24:443"), server("Two", "SOCKS", ""), server("Three", "VLESS", "vless://b@203.0.113.24:443")]} />)
        expect(screen.getByText("Two")).toBeInTheDocument()
        expect(screen.getAllByRole("button", { name: /copy link for/i })).toHaveLength(2)
        expect(screen.getAllByRole("button", { name: /show qr code for/i })).toHaveLength(2)
        fireEvent.click(screen.getByRole("button", { name: /copy all/i }))
        await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith("ss://a@203.0.113.24:443\nvless://b@203.0.113.24:443"))
    })
})
