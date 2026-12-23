import type { Outbound } from "@/lib/types"
import { Shield, Globe, Zap, Lock, Eye, Wifi, Ban, Key, Server, Repeat, Network } from "lucide-react"
import type { LucideIcon } from "lucide-react"
import i18n from "@/i18n"

export type OutboundPresetGroup = "builtin" | "proxy"

export const OUTBOUND_PRESET_GROUPS: { id: OutboundPresetGroup; label: string }[] = [
    { id: "builtin", get label() { return i18n.t("lib:presets.groups.builtin") } },
    { id: "proxy", get label() { return i18n.t("lib:presets.groups.proxy") } },
]

export interface OutboundPreset {
    id: string
    name: string
    description: string
    /** Stack tokens shown on the card and matched by the template search. */
    tokens: string[]
    group: OutboundPresetGroup
    icon: LucideIcon
    defaults: Partial<Outbound>
}

// The original nine stay first in their original order; built-ins are the
// routing sinks xray ships (freedom, blackhole, dns, loopback), everything
// else dials a remote server.
export const OUTBOUND_PRESETS: OutboundPreset[] = [
    {
        id: "freedom-direct",
        get name() { return i18n.t("lib:presets.outbound.freedom-direct.name") },
        get description() { return i18n.t("lib:presets.outbound.freedom-direct.description") },
        tokens: ["direct"],
        group: "builtin",
        icon: Globe,
        defaults: {
            protocol: "freedom",
            network: "tcp",
            security: "none",
            freedom_settings: { domainStrategy: "AsIs" },
        },
    },
    {
        id: "blackhole-block",
        get name() { return i18n.t("lib:presets.outbound.blackhole-block.name") },
        get description() { return i18n.t("lib:presets.outbound.blackhole-block.description") },
        tokens: ["drop"],
        group: "builtin",
        icon: Ban,
        defaults: {
            protocol: "blackhole",
            network: "tcp",
            security: "none",
            blackhole_settings: { responseType: "none" },
        },
    },
    {
        id: "vless-xhttp-tls",
        name: "VLESS + XHTTP + TLS",
        get description() { return i18n.t("lib:presets.outbound.vless-xhttp-tls.description") },
        tokens: ["xhttp", "tls"],
        group: "proxy",
        icon: Zap,
        defaults: {
            protocol: "vless",
            port: 443,
            network: "xhttp",
            security: "tls",
            transport_settings: { path: "/", mode: "auto" },
        },
    },
    {
        id: "vless-reality",
        name: "VLESS + Reality",
        get description() { return i18n.t("lib:presets.outbound.vless-reality.description") },
        tokens: ["tcp", "reality", "vision"],
        group: "proxy",
        icon: Shield,
        defaults: {
            protocol: "vless",
            port: 443,
            network: "tcp",
            security: "reality",
            vless_settings: { flow: "xtls-rprx-vision" },
            reality_settings: { fingerprint: "chrome" },
        },
    },
    {
        id: "vmess-ws-tls",
        name: "VMess + WS + TLS",
        get description() { return i18n.t("lib:presets.outbound.vmess-ws-tls.description") },
        tokens: ["ws", "tls"],
        group: "proxy",
        icon: Lock,
        defaults: {
            protocol: "vmess",
            port: 443,
            network: "ws",
            security: "tls",
            transport_settings: { path: "/" },
        },
    },
    {
        id: "trojan-ws-tls",
        name: "Trojan + WS + TLS",
        get description() { return i18n.t("lib:presets.outbound.trojan-ws-tls.description") },
        tokens: ["ws", "tls"],
        group: "proxy",
        icon: Eye,
        defaults: {
            protocol: "trojan",
            port: 443,
            network: "ws",
            security: "tls",
            transport_settings: { path: "/" },
        },
    },
    {
        id: "shadowsocks",
        name: "Shadowsocks",
        get description() { return i18n.t("lib:presets.outbound.shadowsocks.description") },
        tokens: ["tcp", "2022-aes-128"],
        group: "proxy",
        icon: Wifi,
        defaults: {
            protocol: "shadowsocks",
            port: 8388,
            network: "tcp",
            security: "none",
            shadowsocks_settings: { method: "2022-blake3-aes-128-gcm", network: "tcp,udp" },
        },
    },
    {
        id: "wireguard-warp",
        name: "WireGuard · WARP",
        get description() { return i18n.t("lib:presets.outbound.wireguard-warp.description") },
        tokens: ["udp", "cloudflare"],
        group: "proxy",
        icon: Key,
        defaults: {
            protocol: "wireguard",
            network: "",
            security: "",
            wireguard_settings: {
                secretKey: "",
                mtu: 1280,
                endpoint: ["172.16.0.2/32", "2606:4700:110:8a36:df92:29f:fe04:8cf0/128"],
                reserved: [0, 0, 0],
                domainStrategy: "forceip",
                peers: [{
                    publicKey: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
                    endpoint: "engage.cloudflareclient.com:2408",
                    allowedIps: ["0.0.0.0/0", "::/0"],
                }],
            },
        },
    },
    {
        id: "hysteria2",
        name: "Hysteria2",
        get description() { return i18n.t("lib:presets.outbound.hysteria2.description") },
        tokens: ["quic", "tls"],
        group: "proxy",
        icon: Zap,
        defaults: {
            protocol: "hysteria2",
            port: 443,
            network: "",
            security: "tls",
            tls_settings: { serverName: "", allowInsecure: false },
            hysteria_settings: { auth: "" },
        },
    },

    // ---- Added ----
    {
        id: "dns",
        name: "DNS",
        get description() { return i18n.t("lib:presets.outbound.dns.description") },
        tokens: ["dns"],
        group: "builtin",
        icon: Server,
        defaults: {
            protocol: "dns",
            network: "tcp",
            security: "none",
            dns_settings: {},
        },
    },
    {
        id: "loopback",
        name: "Loopback",
        get description() { return i18n.t("lib:presets.outbound.loopback.description") },
        tokens: ["loop"],
        group: "builtin",
        icon: Repeat,
        defaults: {
            protocol: "loopback",
            network: "tcp",
            security: "none",
            loopback_settings: { inboundTag: "" },
        },
    },
    {
        id: "socks-http",
        get name() { return i18n.t("lib:presets.outbound.socks-http.name") },
        get description() { return i18n.t("lib:presets.outbound.socks-http.description") },
        tokens: ["tcp", "auth"],
        group: "proxy",
        icon: Network,
        defaults: {
            protocol: "socks",
            port: 1080,
            network: "tcp",
            security: "none",
            socks_settings: {},
        },
    },
]
