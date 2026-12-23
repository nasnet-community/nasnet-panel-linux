import i18n from "@/i18n"
import { isDomesticSlot } from "@/lib/network-labels"
import type { NetworkState } from "@/lib/types/network"

/** Which lines sites of one kind leave over. Domestic lines stand in for each other, the others share. */
export function lineNames(state: NetworkState | undefined, want: "domestic" | "secondary"): string {
    const matches = (state?.uplinks ?? []).filter((u) => (want === "domestic") === isDomesticSlot(u.slot))
    // The API lists them by port name, but the slot is the order they are used in.
    matches.sort((a, b) => a.slot.localeCompare(b.slot))
    const first = matches[0]
    if (!first) return i18n.t(`router:lan.lines.${want}`)
    const name = first.label || first.if_name
    if (matches.length === 1) return name
    if (want === "secondary") return i18n.t("router:lan.lines.andMore", { name, count: matches.length - 1 })
    if (matches.length === 2) return i18n.t("router:lan.lines.orBackup", { name, backup: matches[1].label || matches[1].if_name })
    return i18n.t("router:lan.lines.orBackups", { name, count: matches.length - 1 })
}
