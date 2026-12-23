import type { NetworkInterfaceView, UplinkSlot, WANConfig } from "@/lib/types/network"
import i18n from "@/i18n"

export function defaultWAN(slot: UplinkSlot): WANConfig {
    return {
        method: "dhcp4",
        static_address: "",
        static_gateway: "",
        gateway_on_link: false,
        dns_mode: slot.startsWith("secondary") ? "vpn" : "default",
        dns_servers: [],
        mtu: 0,
        mac: "",
    }
}

export function savedWAN(iface: NetworkInterfaceView, slot: UplinkSlot): WANConfig {
    const config = { ...defaultWAN(slot), ...iface.wan }
    if (slot.startsWith("secondary")) {
        config.dns_mode = "vpn"
        config.dns_servers = []
    } else if (config.dns_mode === "vpn") config.dns_mode = "default"
    return normalizeWAN(config)
}

export function normalizeWAN(config: WANConfig): WANConfig {
    return {
        ...config,
        static_address: config.method === "static" ? config.static_address.trim() : "",
        static_gateway: config.method === "static" ? config.static_gateway.trim() : "",
        gateway_on_link: config.method === "static" && config.gateway_on_link,
        dns_servers:
            config.dns_mode === "custom"
                ? config.dns_servers.map((s) => s.trim()).filter(Boolean)
                : [],
        mtu: config.mtu || 0,
        mac: config.mac?.trim() ?? "",
    }
}

/** The address as a number, null when it can't be one a device has. */
export function ipv4(value: string): number | null {
    if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(value)) return null
    const a = value.split(".").map(Number)
    if (
        a.some((n) => n > 255) ||
        a[0] === 0 ||
        a[0] === 127 ||
        a[0] >= 224 ||
        (a[0] === 169 && a[1] === 254)
    )
        return null
    return ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0
}

// Below 1280 some sites stop working; above 9000 most cards refuse. Same limits as the backend.
export const MIN_MTU = 1280
export const MAX_MTU = 9000

export function validateWAN(config: WANConfig): Record<string, string> {
    const errors: Record<string, string> = {}
    if (config.method === "static") {
        const [address, bitsText] = config.static_address.split("/")
        const ip = ipv4(address)
        const bits = Number(bitsText)
        const validPrefix = /^\d{1,2}$/.test(bitsText ?? "") && bits >= 1 && bits <= 32
        const mask = (0xffffffff << (32 - bits)) >>> 0
        const network = ip === null ? 0 : (ip & mask) >>> 0
        const broadcast = (network | ~mask) >>> 0
        if (ip === null) errors.address = i18n.t("lib:wan.error.unicastAddress")
        else if (validPrefix && bits < 31 && (ip === network || ip === broadcast))
            errors.address = i18n.t("lib:wan.error.hostAddress")
        if (!validPrefix) errors.prefix = i18n.t("lib:wan.error.prefix")
        const gw = ipv4(config.static_gateway.trim())
        if (gw === null) errors.gateway = i18n.t("lib:wan.error.unicastGateway")
        else if (gw === ip) errors.gateway = i18n.t("lib:wan.error.gatewayDiffers")
        else if (ip !== null && validPrefix) {
            const within = (gw & mask) >>> 0 === network
            if (within && bits < 31 && (gw === network || gw === broadcast))
                errors.gateway = i18n.t("lib:wan.error.gatewayNetwork")
            else if (!within && !config.gateway_on_link)
                errors.gateway = i18n.t("lib:wan.error.gatewayOnLink")
        }
    }
    if (config.dns_mode === "custom") {
        if (ipv4(config.dns_servers[0]?.trim() ?? "") === null)
            errors.dns1 = i18n.t("lib:wan.error.unicastDns")
        if (config.dns_servers[1]?.trim() && ipv4(config.dns_servers[1].trim()) === null)
            errors.dns2 = i18n.t("lib:wan.error.unicastDns")
        if (
            config.dns_servers[0]?.trim() &&
            config.dns_servers[0].trim() === config.dns_servers[1]?.trim()
        )
            errors.dns2 = i18n.t("lib:wan.error.differentDns")
    }
    if (config.mtu && !(Number.isInteger(config.mtu) && config.mtu >= MIN_MTU && config.mtu <= MAX_MTU))
        errors.mtu = i18n.t("lib:wan.error.mtu", { min: MIN_MTU, max: MAX_MTU })
    const mac = config.mac?.trim()
    if (mac) {
        if (!/^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(mac)) errors.mac = i18n.t("lib:wan.error.mac")
        // an odd first byte, or all zeros, can't belong to one card
        else if (parseInt(mac.slice(0, 2), 16) & 1 || /^[0:-]+$/.test(mac)) errors.mac = i18n.t("lib:wan.error.macGroup")
    }
    return errors
}

export function describeWAN(config: WANConfig): Record<string, string> {
    const t = (key: string) => i18n.t(`lib:wan.describe.${key}`)
    return {
        [t("connection")]:
            config.method === "static"
                ? t("static")
                : config.method === "rawip"
                  ? t("cellular")
                  : t("dhcp"),
        [t("address")]: config.method === "static" ? config.static_address : t("automatic"),
        [t("gateway")]: config.method === "static" ? config.static_gateway : t("automatic"),
        [t("gatewayOutside")]: config.gateway_on_link ? t("onLinkEnabled") : t("off"),
        [t("dns")]:
            config.dns_mode === "vpn"
                ? t("dnsVpn")
                : config.dns_mode === "custom"
                  ? config.dns_servers.join(", ")
                  : t("dnsDefault"),
        [t("mtu")]: config.mtu ? String(config.mtu) : t("automatic"),
        [t("mac")]: config.mac || t("ownMac"),
    }
}

export function recoveryURL(config: WANConfig, location: string): string | null {
    const address = config.static_address.split("/")[0]
    if (config.method !== "static" || ipv4(address) === null) return null
    const url = new URL(location)
    if (url.hostname === address) return null
    url.hostname = address
    return url.toString()
}
