import type {
    InterfaceRole,
    LANDevice,
    NetworkInterfaceView,
    UplinkSlot,
    UplinkView,
} from "@/lib/types/network"
import i18n from "@/i18n"

/** netif.Source → what an operator would call the socket. */
const ATTACHMENT_SOURCES = new Set([
    "loopback",
    "eth_onboard",
    "eth_pci",
    "eth_usb",
    "eth_platform",
    "wifi_pci",
    "wifi_usb",
    "tether_android",
    "tether_iphone",
    "wwan_usb",
    "wwan_pcie",
    "virt_bridge",
    "virt_vlan",
    "virt_bond",
    "virt_other",
    "unknown",
])

export function attachmentLabel(source: string): string {
    return ATTACHMENT_SOURCES.has(source) ? i18n.t(`lib:network.attachment.${source}`) : source
}

export const ROLE_LABELS: Record<InterfaceRole, string> = {
    get unassigned() { return i18n.t("lib:network.role.unassigned") },
    get wan() { return i18n.t("lib:network.role.wan") },
    get lan() { return i18n.t("lib:network.role.lan") },
    get lan_member() { return i18n.t("lib:network.role.lan_member") },
    get mgmt() { return i18n.t("lib:network.role.mgmt") },
}

const SLOT_LABELS: Record<Exclude<UplinkSlot, "">, [kind: "domestic" | "secondary", n: number]> = {
    domestic: ["domestic", 1],
    domestic2: ["domestic", 2],
    domestic3: ["domestic", 3],
    domestic4: ["domestic", 4],
    secondary: ["secondary", 1],
    secondary2: ["secondary", 2],
    secondary3: ["secondary", 3],
    secondary4: ["secondary", 4],
}

export function roleLabel(role: InterfaceRole, slot: UplinkSlot): string {
    if (role === "wan" && slot) {
        const [kind, n] = SLOT_LABELS[slot]
        return i18n.t(`lib:network.slot.${kind}`, { n })
    }
    return ROLE_LABELS[role] ?? role
}

function addressRank(cidr: string): number {
    if (cidr.startsWith("169.254.")) return 3
    if (cidr.startsWith("fe80:")) return 4
    if (cidr.includes(".")) return 0
    if (cidr.startsWith("fec0:") || cidr.startsWith("fd") || cidr.startsWith("fc")) return 2
    return 1
}

export interface AddressGroups {
    /** The one address worth reading at a glance — routable IPv4 wins. */
    primary: string | null
    /** Everything else, most useful first. Collapsed in the UI. */
    extra: string[]
}

/** Every interface carries an fe80:: address and often a site-local one. Showing
 *  all three per row buried the address that actually identifies the box. */
export function groupAddresses(addrs: string[] | null | undefined): AddressGroups {
    const sorted = [...(addrs ?? [])].sort((a, b) => addressRank(a) - addressRank(b))
    return { primary: sorted[0] ?? null, extra: sorted.slice(1) }
}

export type LinkTone = "up" | "warn" | "down" | "absent"

// The verdict outranks the carrier bit: a green dot on a dead WAN is a lie.
export function linkTone(iface: NetworkInterfaceView, uplink?: UplinkView): LinkTone {
    if (!iface.present) return "absent"
    if (uplink?.verdict) {
        switch (uplink.verdict) {
            case "up":
                return "up"
            case "degraded":
            case "forced-up":
                return "warn"
            default:
                return "down"
        }
    }
    return iface.carrier ? "up" : "down"
}

export function linkLabel(iface: NetworkInterfaceView, uplink?: UplinkView): string {
    if (!iface.present) return i18n.t("lib:network.link.absent")
    if (uplink?.verdict)
        return i18n.t(`lib:network.link.${uplink.verdict}`, { defaultValue: uplink.verdict.replace("-", " ") })
    if (iface.carrier) return i18n.t("lib:network.link.up")
    return iface.oper_state && iface.oper_state !== "down" ? iface.oper_state : i18n.t("lib:network.link.down")
}

export function isDomesticSlot(slot: UplinkSlot): boolean {
    return slot.startsWith("domestic")
}

export function isSecondarySlot(slot: UplinkSlot): boolean {
    return slot.startsWith("secondary")
}

/** The one role a router is broken without. Management is optional, so it gets
 *  no nag — the role picker explains it where the choice is made. */
export function missingRoleHint(interfaces: NetworkInterfaceView[]): string | null {
    if (interfaces.some((i) => i.role === "lan")) return null
    // The bridge and its DHCP run whether or not a port holds the role; what is
    // missing is somewhere to plug in.
    return i18n.t("lib:network.missingLan")
}

/** Warnings the page already states from structured fields. The backend emits
 *  the takeover and uplink-count strings too, and rendering both showed the
 *  same sentence twice. Unrecognised warnings still pass through. */
const COVERED_WARNINGS = [/^network not managed by nasnet yet/i, /uplink\(s\) assigned/i]

export function uncoveredWarnings(warnings: string[] | null | undefined): string[] {
    return (warnings ?? []).filter((w) => !COVERED_WARNINGS.some((re) => re.test(w)))
}

/** Where a device's displayed name came from. The operator's question about any
 *  row is "is this what I think it is", and the answer is mostly provenance: a
 *  name you typed is worth more than one the device claims for itself. */
export type NameProvenance = "named" | "claimed" | "vendor" | "unknown"

export const NAME_PROVENANCE_NOTES: Record<NameProvenance, string> = {
    get named() { return i18n.t("lib:network.provenance.named") },
    get claimed() { return i18n.t("lib:network.provenance.claimed") },
    get vendor() { return i18n.t("lib:network.provenance.vendor") },
    get unknown() { return i18n.t("lib:network.provenance.unknown") },
}

export function deviceName(d: LANDevice): { name: string; from: NameProvenance } {
    if (d.label) return { name: d.label, from: "named" }
    if (d.hostname) return { name: d.hostname, from: "claimed" }
    if (d.vendor) return { name: d.vendor, from: "vendor" }
    return { name: d.mac, from: "unknown" }
}

/** Plain-language age. Precision past a minute is noise: the bridge only ages
 *  entries every few minutes anyway. */
export function lastSeenLabel(seconds: number | undefined): string {
    if (seconds === undefined) return i18n.t("lib:network.lastSeen.never")
    if (seconds < 60) return i18n.t("lib:network.lastSeen.seconds")
    const mins = Math.floor(seconds / 60)
    if (mins < 60) return i18n.t("lib:network.lastSeen.minutes", { count: mins })
    const hours = Math.floor(mins / 60)
    return i18n.t("lib:network.lastSeen.hours", { count: hours })
}
