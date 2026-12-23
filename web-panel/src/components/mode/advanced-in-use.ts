import type { TFunction } from "i18next"
import { getNetworkInterfaces, getVPNProfiles, getVPNStatus } from "@/lib/api/network"
import { settingsApi } from "@/lib/api/settings"
import { slotLossKey, slotRttKey, slotTargetsKey } from "@/lib/router-checks"
import { strategyLabel } from "@/lib/vpn-labels"
import type { NetworkInterfaceView, PoolStrategy, VPNProfile } from "@/lib/types/network"

export const FAILOVER_KEY = "router_failover_domestic_to_vpn"

export interface AdvancedState {
    interfaces: NetworkInterfaceView[]
    vpns: VPNProfile[]
    /** Undefined when it couldn't be read. */
    strategy?: PoolStrategy
    settings: Record<string, string>
    /** Pages whose settings couldn't be read, as keys of nav. */
    unread?: ("wan" | "vpn" | "settings")[]
}

export interface InUse {
    id: string
    title: string
    detail: string
    /** The page it is changed on. */
    where: string
}

const lineName = (i: NetworkInterfaceView) => i.label || i.if_name

/** The settings Easy doesn't show that still change how this router works. */
export function advancedInUse({ interfaces, vpns, strategy, settings }: AdvancedState, t: TFunction<"layout">): InUse[] {
    const out: InUse[] = []
    const wan = t("nav.wan")
    const vpn = t("nav.vpn")

    for (const i of interfaces.filter((x) => x.role === "wan")) {
        const line = lineName(i)
        if (i.wan?.mtu) out.push({ id: `mtu-${i.id}`, title: t("mode.inUse.mtu", { line }), detail: `MTU ${i.wan.mtu}`, where: wan })
        if (i.wan?.mac) out.push({ id: `mac-${i.id}`, title: t("mode.inUse.mac", { line }), detail: i.wan.mac, where: wan })
        if ([slotTargetsKey(i.slot), slotRttKey(i.slot), slotLossKey(i.slot)].some((key) => settings[key])) {
            out.push({ id: `checks-${i.id}`, title: t("mode.inUse.checks", { line }), detail: t("mode.inUse.checksDetail"), where: wan })
        }
    }

    const on = vpns.filter((v) => v.enabled).sort((a, b) => a.priority - b.priority)
    if (on.length > 1) {
        if (strategy === "order") {
            for (const v of on.slice(1)) {
                out.push({ id: `spare-${v.id}`, title: t("mode.inUse.spare", { vpn: v.name }), detail: t("mode.inUse.spareDetail", { vpn: on[0].name }), where: vpn })
            }
        } else if (strategy) {
            out.push({ id: "strategy", title: t("mode.inUse.together", { count: on.length }), detail: strategyLabel(strategy), where: vpn })
        }
    }
    for (const v of on.filter((x) => x.transport_uplink)) {
        const via = interfaces.find((i) => i.key === v.transport_uplink)
        out.push({
            id: `pinned-${v.id}`,
            title: t("mode.inUse.pinned", { vpn: v.name }),
            detail: t("mode.inUse.pinnedDetail", { line: via ? lineName(via) : v.transport_uplink }),
            where: vpn,
        })
    }

    if (settings[FAILOVER_KEY] === "false") {
        out.push({ id: "failover", title: t("mode.inUse.failover"), detail: t("mode.inUse.failoverDetail"), where: t("nav.settings") })
    }
    return out
}

/** Reads what advancedInUse needs, and says which part couldn't be read. */
export async function readAdvancedState(): Promise<AdvancedState> {
    const [interfaces, vpns, status, settings] = await Promise.allSettled([
        getNetworkInterfaces(), getVPNProfiles(), getVPNStatus(), settingsApi.getAll(),
    ])
    const data = <T>(r: PromiseSettledResult<{ data?: T | null }>) => (r.status === "fulfilled" ? r.value.data : undefined)
    const lost = (...parts: PromiseSettledResult<unknown>[]) => parts.some((r) => r.status === "rejected")
    const unread: AdvancedState["unread"] = []
    // the checks of a line are kept with the settings
    if (lost(interfaces, settings)) unread.push("wan")
    if (lost(vpns, status)) unread.push("vpn")
    if (lost(settings)) unread.push("settings")
    return {
        unread,
        interfaces: data(interfaces) ?? [],
        vpns: data(vpns) ?? [],
        strategy: status.status === "fulfilled" ? data(status)?.strategy ?? "order" : undefined,
        settings: settings.status === "fulfilled"
            ? Object.fromEntries(Object.values(settings.value).flat().map((s) => [s.key, s.value]))
            : {},
    }
}
