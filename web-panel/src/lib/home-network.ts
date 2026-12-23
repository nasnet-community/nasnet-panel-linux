import i18n from "@/i18n"
import { ipv4 } from "@/lib/wan-config"
import type { LANConfig } from "@/lib/types/network"

export type HomeDraft = Pick<LANConfig, "enabled" | "cidr" | "dhcp_range_low" | "dhcp_range_high" | "lease_hours" | "input_firewall">

export function homeDraft(lan: LANConfig): HomeDraft {
    const { enabled, cidr, dhcp_range_low, dhcp_range_high, lease_hours, input_firewall } = lan
    return { enabled, cidr, dhcp_range_low, dhcp_range_high, lease_hours, input_firewall }
}

export const sameHome = (a: HomeDraft, b: HomeDraft) =>
    (Object.keys(a) as (keyof HomeDraft)[]).every((key) => a[key] === b[key])

function network(cidr: string): { ip: number; from: number; to: number } | null {
    const [address, bitsText] = cidr.trim().split("/")
    const ip = ipv4(address)
    const bits = Number(bitsText)
    if (ip === null || !/^\d{1,2}$/.test(bitsText ?? "") || bits < 1 || bits > 30) return null
    const mask = (0xffffffff << (32 - bits)) >>> 0
    const from = (ip & mask) >>> 0
    return { ip, from, to: (from | ~mask) >>> 0 }
}

/** The range moves along when the router's own address does, as long as it still fits. */
export function moveHome(draft: HomeDraft, cidr: string): HomeDraft {
    const before = network(draft.cidr)
    const after = network(cidr)
    const next = { ...draft, cidr }
    if (!before || !after || before.from === after.from) return next
    const follow = (address: string) => {
        const ip = ipv4(address)
        if (ip === null || ip < before.from || ip > before.to) return address
        const moved = after.from + (ip - before.from)
        return moved < after.to ? text(moved) : address
    }
    return { ...next, dhcp_range_low: follow(draft.dhcp_range_low), dhcp_range_high: follow(draft.dhcp_range_high) }
}

const text = (ip: number) => [24, 16, 8, 0].map((shift) => (ip >>> shift) & 255).join(".")

export function homeErrors(draft: HomeDraft): Record<string, string> {
    if (!draft.enabled) return {}
    const errors: Record<string, string> = {}
    const say = (key: string) => i18n.t(`router:lan.error.${key}`)
    const home = network(draft.cidr)
    if (!home || home.ip === home.from || home.ip === home.to) errors.address = say("address")
    const low = ipv4(draft.dhcp_range_low.trim())
    const high = ipv4(draft.dhcp_range_high.trim())
    const outside = (ip: number | null) => ip === null || (!!home && (ip <= home.from || ip >= home.to))
    if (outside(low)) errors.low = say("range")
    if (outside(high)) errors.high = say("range")
    if (!errors.low && !errors.high && low! > high!) errors.high = say("order")
    if (!Number.isInteger(draft.lease_hours) || draft.lease_hours < 1) errors.lease = say("lease")
    return errors
}
