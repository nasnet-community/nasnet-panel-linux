import { z } from "zod"
import type { TOptions } from "i18next"
import i18n from "@/i18n"

const msg = (key: string, vars?: TOptions) => i18n.t(`lib:validation.${key}`, vars ?? {}) as string
const err = (key: string) => ({ error: () => msg(key) })

export const outboundSchema = z
    .object({
        // allow any non-empty tag (≥2 chars); import/API tags can have dots/colons/spaces
        tag: z.string().trim().min(2, err("tagMin2")),
        remark: z.string().optional().or(z.literal("")),
        protocol: z.string().min(1, err("protocolRequired")),
        address: z.string().optional().or(z.literal("")),
        port: z.number().int().min(0).max(65535).optional(),
        network: z.string().optional(),
        security: z.string().optional(),

        // Sub-settings
        tls_settings: z.any().optional(),
        reality_settings: z.any().optional(),
        transport_settings: z.any().optional(),
        sockopt_settings: z.any().optional(),
        freedom_settings: z.any().optional(),
        blackhole_settings: z.any().optional(),
        vmess_settings: z.any().optional(),
        vless_settings: z.any().optional(),
        trojan_settings: z.any().optional(),
        shadowsocks_settings: z.any().optional(),
        wireguard_settings: z.any().optional(),
        http_settings: z.any().optional(),
        socks_settings: z.any().optional(),
        // nullish, not optional: backend sends dns_settings: null for non-DNS
        // outbounds, and .optional() alone would reject that null.
        dns_settings: z.object({
            network: z.enum(["tcp", "udp", ""]).optional(),
            address: z.string().optional().or(z.literal("")),
            port: z.number().int().min(0).max(65535).optional(),
            userLevel: z.number().int().min(0).optional(),
            nonIPQuery: z.enum(["drop", "skip", "reject", ""]).optional(),
            blockTypes: z.array(z.number().int()).optional(),
        }).nullish(),
        loopback_settings: z.any().optional(),
        hysteria_settings: z.any().optional(),
        mux_settings: z.any().optional(),
        proxy_settings: z.any().optional(),
        send_through: z.string().optional().or(z.literal("")),
        finalmask: z.any().optional(),
    })
    .superRefine((data, ctx) => {
        // Protocols that require address + port
        const needsAddress = ["vmess", "vless", "trojan", "shadowsocks", "socks", "http", "hysteria2"]
        if (needsAddress.includes(data.protocol)) {
            if (!data.address) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("addressRequired"),
                    path: ["address"],
                })
            }
            if (!data.port || data.port <= 0) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("portRequired"),
                    path: ["port"],
                })
            }
        }

        // VLESS requires UUID
        if (data.protocol === "vless") {
            if (!data.vless_settings?.uuid) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("vlessUuid"),
                    path: ["vless_settings", "uuid"],
                })
            }
        }

        // VMess requires UUID
        if (data.protocol === "vmess") {
            if (!data.vmess_settings?.uuid) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("vmessUuid"),
                    path: ["vmess_settings", "uuid"],
                })
            }
        }

        // Trojan requires password
        if (data.protocol === "trojan") {
            if (!data.trojan_settings?.password) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("trojanPassword"),
                    path: ["trojan_settings", "password"],
                })
            }
        }

        // Shadowsocks requires method and password
        if (data.protocol === "shadowsocks") {
            if (!data.shadowsocks_settings?.method) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("ssMethodOutbound"),
                    path: ["shadowsocks_settings", "method"],
                })
            }
            if (!data.shadowsocks_settings?.password) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("ssPassword"),
                    path: ["shadowsocks_settings", "password"],
                })
            }
        }

        // Reality needs publicKey. serverName optional; xray falls back to dest.
        if (data.security === "reality") {
            const reality = data.reality_settings
            if (!reality?.publicKey) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("realityPublicKey"),
                    path: ["reality_settings", "publicKey"],
                })
            }
        }

        // Loopback requires inboundTag
        if (data.protocol === "loopback") {
            if (!data.loopback_settings?.inboundTag) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("loopbackTag"),
                    path: ["loopback_settings", "inboundTag"],
                })
            }
        }

        // Hysteria2 requires auth
        if (data.protocol === "hysteria2") {
            if (!data.hysteria_settings?.auth) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("hysteriaAuth"),
                    path: ["hysteria_settings", "auth"],
                })
            }
        }

        // WireGuard requires secretKey and peers
        if (data.protocol === "wireguard") {
            if (!data.wireguard_settings?.secretKey) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("wgSecretKeyOutbound"),
                    path: ["wireguard_settings", "secretKey"],
                })
            }
            const peers = data.wireguard_settings?.peers
            if (!peers || peers.length === 0) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: msg("wgPeers"),
                    path: ["wireguard_settings", "peers"],
                })
            } else {
                peers.forEach((p: { publicKey?: string }, i: number) => {
                    if (!p.publicKey) {
                        ctx.addIssue({
                            code: z.ZodIssueCode.custom,
                            message: msg("wgPeerKey", { n: i + 1 }),
                            path: ["wireguard_settings", "peers", i, "publicKey"],
                        })
                    }
                })
            }
        }
    })

export type OutboundFormData = z.infer<typeof outboundSchema>
