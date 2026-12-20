import type { FieldErrors } from "react-hook-form"
import i18n from "@/i18n"

export interface FlatError {
    /** Dotted path, e.g. "reality_settings.privateKey" or "wireguard_settings.endpoint.0". */
    path: string
    message: string
}

// react-hook-form nests errors like the values; zod refine issues land at
// whatever path they name. Flatten to (path, message) pairs so tabs can count
// them and the footer can list them.
export function flattenErrors(errors: FieldErrors | undefined, prefix = ""): FlatError[] {
    if (!errors) return []
    const out: FlatError[] = []
    for (const [key, value] of Object.entries(errors)) {
        if (value === undefined || value === null || key === "ref") continue
        const path = prefix ? `${prefix}.${key}` : key
        if (typeof value === "object" && "message" in value && typeof (value as { message?: unknown }).message === "string") {
            out.push({ path, message: (value as { message: string }).message })
            // A field error can still carry nested errors (arrays of objects);
            // fall through to collect them too.
        }
        if (typeof value === "object") {
            const nested = Object.fromEntries(
                Object.entries(value as Record<string, unknown>).filter(([k]) => k !== "message" && k !== "type" && k !== "ref" && k !== "types"),
            )
            if (Object.keys(nested).length > 0) {
                out.push(...flattenErrors(nested as FieldErrors, path))
            }
        }
    }
    return out
}

// Human labels for the paths the schemas can produce. Anything unlisted falls
// back to the last path segment, title-cased.
const FIELD_LABELS = new Set([
    "tag",
    "port",
    "address",
    "network",
    "security",
    "tls_settings.certificates",
    "reality_settings.serverNames",
    "reality_settings.dest",
    "reality_settings.privateKey",
    "reality_settings.publicKey",
    "reality_settings.shortId",
    "vless_settings.flow",
    "vless_settings.uuid",
    "vmess_settings.uuid",
    "trojan_settings.password",
    "shadowsocks_settings.method",
    "shadowsocks_settings.password",
    "wireguard_settings.secretKey",
    "wireguard_settings.peers",
    "loopback_settings.inboundTag",
    "hysteria_settings.auth",
])

export function labelForPath(path: string): string {
    if (FIELD_LABELS.has(path)) return i18n.t(`lib:formErrors.field.${path.replace(/\./g, "_")}`)
    // wireguard_settings.endpoint.0 → "WireGuard address #1"
    const m = path.match(/^wireguard_settings\.endpoint\.(\d+)$/)
    if (m) return i18n.t("lib:formErrors.wgAddress", { n: Number(m[1]) + 1 })
    const fb = path.match(/^(vless|trojan)_settings\.fallbacks\.(\d+)\.(\w+)$/)
    if (fb) return i18n.t("lib:formErrors.fallback", { n: Number(fb[2]) + 1, field: fb[3] })
    const peer = path.match(/^wireguard_settings\.peers\.(\d+)\.publicKey$/)
    if (peer) return i18n.t("lib:formErrors.peerKey", { n: Number(peer[1]) + 1 })
    const last = path.split(".").pop() ?? path
    return last.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())
}
