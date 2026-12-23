import i18n from "@/i18n"
import type {
    AssignRoleRequest,
    InterfaceRole,
    NetworkInterfaceView,
    UplinkSlot,
} from "@/lib/types/network"

/** A role and its slot as one choice. */
export interface RoleChoice {
    value: string
    label: string
    role: InterfaceRole
    slot: UplinkSlot
    /** Shown under the label, for roles whose name does not explain them. */
    note?: string
}

/** Label and note read the current language each time they are shown. */
function roleChoice(
    value: string,
    labelKey: string,
    role: InterfaceRole,
    slot: UplinkSlot,
    noteKey?: string,
): RoleChoice {
    const n = /(\d)$/.exec(slot)?.[1] ?? "1"
    return {
        value,
        role,
        slot,
        get label() {
            return i18n.t(`router:roles.${labelKey}`, { n })
        },
        get note() {
            return noteKey ? i18n.t(`router:roles.${noteKey}`) : undefined
        },
    }
}

export const ROLE_CHOICES: RoleChoice[] = [
    roleChoice("unassigned", "unassigned", "unassigned", ""),
    roleChoice("wan:domestic", "domestic", "wan", "domestic"),
    roleChoice("wan:domestic2", "domestic", "wan", "domestic2", "backupDomesticNote"),
    roleChoice("wan:domestic3", "domestic", "wan", "domestic3", "backupDomesticNote"),
    roleChoice("wan:domestic4", "domestic", "wan", "domestic4", "backupDomesticNote"),
    roleChoice("wan:secondary", "secondary", "wan", "secondary"),
    roleChoice("wan:secondary2", "secondary", "wan", "secondary2"),
    roleChoice("wan:secondary3", "secondary", "wan", "secondary3"),
    roleChoice("wan:secondary4", "secondary", "wan", "secondary4"),
    roleChoice("lan", "lan", "lan", "", "lanNote"),
    roleChoice("lan_member", "lanMember", "lan_member", "", "lanMemberNote"),
    roleChoice("mgmt", "mgmt", "mgmt", "", "mgmtNote"),
]

export type LineKind = "domestic" | "foreign"

const SLOTS: Record<LineKind, UplinkSlot[]> = {
    domestic: ["domestic", "domestic2", "domestic3", "domestic4"],
    foreign: ["secondary", "secondary2", "secondary3", "secondary4"],
}

export const slotsOf = (kind: LineKind): UplinkSlot[] => SLOTS[kind]

export function choiceValue(iface: NetworkInterfaceView): string {
    if (iface.role === "wan" && iface.slot) return `wan:${iface.slot}`
    return iface.role
}

/** One interface per slot. Showing who holds it beats a server-side reject. */
export function slotHolder(
    interfaces: NetworkInterfaceView[],
    slot: UplinkSlot,
    exceptKey: string,
): string | null {
    const held = interfaces.find((i) => i.role === "wan" && i.slot === slot && i.key !== exceptKey)
    return held ? portTitle(held) : null
}

/** The slot a new line of this kind gets: the last place, so nothing in use moves. */
export function freeSlot(interfaces: NetworkInterfaceView[], kind: LineKind): UplinkSlot | null {
    const slots = slotsOf(kind)
    const last = Math.max(-1, ...interfaces.filter((i) => i.role === "wan").map((i) => slots.indexOf(i.slot)))
    const open = slots.filter((s) => !slotHolder(interfaces, s, ""))
    return open.find((s) => slots.indexOf(s) > last) ?? open[0] ?? null
}

/** The request a role pick turns into. Neither id is inferred server side:
 *  V8 wants the evictee named, V10 the bridge the member joins. */
export function buildAssignRequest(
    interfaces: NetworkInterfaceView[],
    iface: NetworkInterfaceView,
    choice: Pick<RoleChoice, "role" | "slot">,
): AssignRoleRequest {
    const req: AssignRoleRequest = {
        interface_id: iface.id,
        role: choice.role,
        slot: choice.slot,
    }
    const holder = interfaces.find(
        (i) =>
            i.id !== iface.id &&
            i.role === choice.role &&
            (choice.slot === "" || i.slot === choice.slot),
    )
    if (holder) req.evict_id = holder.id
    if (choice.role === "lan_member") {
        const lan = interfaces.find((i) => i.role === "lan")
        if (lan) req.master_id = lan.id
    }
    return req
}

/** Everything about a port that changes how you'd use it. */
export function caveats(iface: NetworkInterfaceView, all: NetworkInterfaceView[] = []): string[] {
    const out: string[] = []
    // One radio is a station or an access point, never both
    const sibling = iface.phy
        ? all.find((o) => o.phy === iface.phy && o.key !== iface.key && o.role !== "unassigned")
        : undefined
    if (sibling) {
        out.push(i18n.t("router:ports.caveat.sharesRadio", { phy: iface.phy, sibling: sibling.if_name }))
    }
    if (iface.key_kind !== "permaddr") {
        out.push(i18n.t("router:ports.caveat.noPermMac"))
    }
    if (iface.confidence > 0 && iface.confidence < 100) {
        out.push(i18n.t("router:ports.caveat.confidence", { pct: iface.confidence }))
    }
    if (iface.usb_speed_mbit === 480) {
        out.push(i18n.t("router:ports.caveat.usb2"))
    }
    return out
}

export const portTitle = (iface: NetworkInterfaceView): string => iface.label || iface.if_name

export const isRadio = (iface: NetworkInterfaceView): boolean => iface.source.startsWith("wifi_")

/** A SIM line gets its address from the modem, so there is nothing to set by hand. */
export const isCellular = (iface: NetworkInterfaceView): boolean =>
    iface.source.startsWith("wwan_") || iface.wan?.method === "rawip"

/** Hangs next to the router: a USB adapter, a phone or a modem. */
export const isBeside = (iface: NetworkInterfaceView): boolean =>
    iface.source === "eth_usb" || iface.source.startsWith("tether_") || isCellular(iface)

/** Ports nobody uses that are there right now. */
export function unusedPorts(interfaces: NetworkInterfaceView[]): NetworkInterfaceView[] {
    return interfaces.filter((i) => i.assignable && i.present && i.role === "unassigned")
}

/** The lines of one kind, the one used first in front. */
export function linesOf(interfaces: NetworkInterfaceView[], kind: LineKind): NetworkInterfaceView[] {
    const slots = slotsOf(kind)
    return interfaces
        .filter((i) => i.role === "wan" && slots.includes(i.slot))
        .sort((a, b) => slots.indexOf(a.slot) - slots.indexOf(b.slot))
}

export const kindOf = (slot: UplinkSlot): LineKind => (slot.startsWith("domestic") ? "domestic" : "foreign")
