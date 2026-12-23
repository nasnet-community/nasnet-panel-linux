import { afterEach, describe, expect, it, vi } from "vitest"
import { appsFor, detectPlatform, wireguardSettings } from "../client-apps"

const agent = (text: string, touch = 0) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(text)
    Object.defineProperty(navigator, "maxTouchPoints", { value: touch, configurable: true })
}
afterEach(() => vi.restoreAllMocks())

it.each([
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8)", 5, "android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5, "ios"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5, "ios"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0, "desktop"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 0, "desktop"],
])("%s with %i touch points is %s", (text, touch, platform) => {
    agent(text, touch)
    expect(detectPlatform()).toBe(platform)
})

describe("opening a link in the app", () => {
    // v2rayNG decodes the address twice, Streisand not at all.
    it("keeps a + for v2rayNG", () => {
        const link = "ss://YWJj+x==@203.0.113.24:8388#Sara"
        const url = appsFor("shadowsocks").android[0].open!(link)
        const once = new URLSearchParams(url.slice(url.indexOf("?"))).get("url")!
        expect(decodeURIComponent(once)).toBe(link)
    })
    it("hands Streisand the link as it is", () => {
        expect(appsFor("vless_reality").ios[0].open!("vless://a@203.0.113.24:443#Sara")).toBe("streisand://import/vless://a@203.0.113.24:443#Sara")
    })
    it("has none for WireGuard, which takes a file", () => {
        const apps = appsFor("wireguard")
        expect([...apps.android, ...apps.ios, ...apps.desktop].every((app) => app.name === "WireGuard" && !app.open)).toBe(true)
    })
})

describe("wireguardSettings", () => {
    const link = "wireguard://cHJpdmF0ZQ%3D%3D@203.0.113.24:51820?publickey=cHVibGlj%2BYQ%3D%3D&address=10.8.0.2%2F32&mtu=1380#Sara"

    it("writes the file the app reads", () => {
        const text = wireguardSettings(link)!
        expect(text).toContain("PrivateKey = cHJpdmF0ZQ==\n")
        expect(text).toContain("Address = 10.8.0.2/32\n")
        expect(text).toContain("MTU = 1380\n")
        expect(text).toContain("PublicKey = cHVibGlj+YQ==\n")
        expect(text).toContain("Endpoint = 203.0.113.24:51820\n")
        expect(text).not.toContain("PresharedKey")
    })
    it.each(["", "vless://a@203.0.113.24:443", "wireguard://203.0.113.24:51820", link.replace("publickey", "nokey")])("has nothing for %s", (text) => {
        expect(wireguardSettings(text)).toBeNull()
    })
})
