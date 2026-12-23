import type { ConnectionType } from "@/lib/types/setup"

// The apps people connect with, and where they get them.

export type Platform = "android" | "ios" | "desktop"
type DesktopOS = "windows" | "macos" | "linux" | "unknown"

export function detectDesktopOS(): DesktopOS {
    if (typeof navigator === "undefined") return "unknown"
    const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
    const src = uaData?.platform || navigator.userAgent || ""
    if (/Win/i.test(src)) return "windows"
    if (/Mac/i.test(src)) return "macos"
    if (/Linux|X11/i.test(src)) return "linux"
    return "unknown"
}

export function detectPlatform(): Platform {
    if (typeof navigator === "undefined") return "desktop"
    const ua = navigator.userAgent
    if (/Android/i.test(ua)) return "android"
    if (/iPhone|iPad|iPod/i.test(ua)) return "ios"
    // iPadOS 13+ reports itself as a Mac — touch points disambiguate.
    if (/Mac/i.test(ua) && navigator.maxTouchPoints > 1) return "ios"
    return "desktop"
}

const V2RAYN_DOWNLOADS: Record<DesktopOS, string> = {
    windows: "https://github.com/2dust/v2rayN/releases/download/7.19.5/v2rayN-windows-64-desktop.zip",
    macos: "https://github.com/2dust/v2rayN/releases/download/7.19.5/v2rayN-macos-arm64.dmg",
    linux: "https://github.com/2dust/v2rayN/releases/download/7.19.5/v2rayN-linux-64.deb",
    unknown: "https://github.com/2dust/v2rayN/releases/download/7.19.5/v2rayN-windows-64-desktop.zip",
}

export const APP_URLS = {
    v2rayng: () => "https://github.com/2dust/v2rayNG/releases/download/2.0.15/v2rayNG_2.0.15_arm64-v8a.apk",
    v2rayn: () => V2RAYN_DOWNLOADS[detectDesktopOS()],
    streisand: () => "https://apps.apple.com/app/streisand/id6450534064",
    v2box: () => "https://apps.apple.com/app/v2box-v2ray-client/id6446814690",
}

export interface ClientApp {
    name: string
    url: string
    /** Opens one connection right in the app. Missing when the app has no such address. */
    open?: (link: string) => string
}

// v2rayNG decodes the address twice, which would turn + into a space.
const openInV2rayNG = (link: string) => `v2rayng://install-config?url=${encodeURIComponent(link.replace(/\+/g, "%2B"))}`

/** The apps for one kind of connection, the best one first. */
export function appsFor(type: ConnectionType): Record<Platform, ClientApp[]> {
    if (type === "wireguard") {
        return {
            android: [{ name: "WireGuard", url: "https://play.google.com/store/apps/details?id=com.wireguard.android" }],
            ios: [{ name: "WireGuard", url: "https://apps.apple.com/app/wireguard/id1441195209" }],
            desktop: [{ name: "WireGuard", url: "https://www.wireguard.com/install/" }],
        }
    }
    return {
        android: [{ name: "v2rayNG", url: APP_URLS.v2rayng(), open: openInV2rayNG }],
        ios: [
            { name: "Streisand", url: APP_URLS.streisand(), open: (link) => `streisand://import/${link}` },
            { name: "V2Box", url: APP_URLS.v2box() },
        ],
        desktop: [{ name: "v2rayN", url: APP_URLS.v2rayn() }],
    }
}

/** The WireGuard app can't read a wireguard:// link, only the settings in it. */
export function wireguardSettings(link: string): string | null {
    let url: URL
    try {
        url = new URL(link)
    } catch {
        return null
    }
    const get = (key: string) => url.searchParams.get(key) ?? ""
    const privateKey = decodeURIComponent(url.username)
    if (url.protocol !== "wireguard:" || !privateKey || !get("publickey") || !get("address") || !url.host) return null
    return [
        "[Interface]",
        `PrivateKey = ${privateKey}`,
        `Address = ${get("address").split(",").join(", ")}`,
        "DNS = 1.1.1.1, 8.8.8.8",
        `MTU = ${get("mtu") || 1420}`,
        "",
        "[Peer]",
        `PublicKey = ${get("publickey")}`,
        ...(get("presharedkey") ? [`PresharedKey = ${get("presharedkey")}`] : []),
        `Endpoint = ${url.host}`,
        "AllowedIPs = 0.0.0.0/0, ::/0",
        `PersistentKeepalive = ${get("keepalive") || 25}`,
        "",
    ].join("\n")
}
