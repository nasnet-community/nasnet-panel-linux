import type { PoolStrategy } from "@/lib/types/network"
import i18n from "@/i18n"

/** Tells the two accepted forms apart, so nobody has to say which one they pasted. */
export function detectFormat(raw: string): "uri" | "conf" | "" {
    const t = raw.trim().toLowerCase()
    if (t.startsWith("wireguard://") || t.startsWith("wg://")) return "uri"
    if (t.includes("[interface]")) return "conf"
    return ""
}

export const strategyLabel = (s: PoolStrategy): string => i18n.t(`lib:vpn.strategy.${s}.label`, { defaultValue: s })
