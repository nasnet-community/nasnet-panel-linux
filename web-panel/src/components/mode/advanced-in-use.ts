import type { TFunction } from "i18next"
import { getDNS } from "@/lib/api/dns"
import { getNetworkInterfaces, getVPNProfiles, getVPNStatus } from "@/lib/api/network"
import { settingsApi } from "@/lib/api/settings"
import { slotLossKey, slotRttKey, slotTargetsKey } from "@/lib/router-checks"
import { strategyLabel } from "@/lib/vpn-labels"
import type { DNSView } from "@/lib/types/home-dns"
import type { NetworkInterfaceView, PoolStrategy, VPNProfile } from "@/lib/types/network"

export const FAILOVER_KEY = "router_failover_domestic_to_vpn"

export interface AdvancedState {
    interfaces: NetworkInterfaceView[]
    vpns: VPNProfile[]
    /** Undefined when it couldn't be read. */
    strategy?: PoolStrategy
    settings: Record<string, string>
    dns?: Pick<DNSView, "foreign" | "domestic" | "family" | "ad_block" | "records">
    /** Pages whose settings couldn't be read, as keys of nav. */
    unread?: ("wan" | "dns" | "settings")[]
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
export function advancedInUse({ interfaces, vpns, strategy, settings, dns }: AdvancedState, t: TFunction<"layout">): InUse[] {
    const out: InUse[] = []
    const wan = t("nav.wan")

    for (const i of interfaces.filter((x) => x.role === "wan")) {
        const line = lineName(i)
        if (i.wan?.mtu) out.push({ id: `mtu-${i.id}`, title: t("mode.inUse.mtu", { line }), detail: `MTU ${i.wan.mtu}`, where: wan })
        if (i.wan?.mac) out.push({ id: `mac-${i.id}`, title: t("mode.inUse.mac", { line }), detail: i.wan.mac, where: wan })
        if ([slotTargetsKey(i.slot), slotRttKey(i.slot), slotLossKey(i.slot)].some((key) => settings[key])) {
            out.push({ id: `checks-${i.id}`, title: t("mode.inUse.checks", { line }), detail: t("mode.inUse.checksDetail"), where: wan })
        }
    }

    if (dns) {
        const at = t("nav.dns")
        if (dns.foreign.length + dns.domestic.length > 0) out.push({ id: "dns-servers", title: t("mode.inUse.dnsServers"), detail: [...dns.foreign, ...dns.domestic].join(t("mode.inUse.comma")), where: at })
        if (dns.family) out.push({ id: "dns-family", title: t("mode.inUse.dnsFamily"), detail: t("mode.inUse.dnsFamilyDetail"), where: at })
        if (dns.ad_block) out.push({ id: "dns-ads", title: t("mode.inUse.dnsAds"), detail: t("mode.inUse.dnsAdsDetail"), where: at })
        const names = dns.records.filter((r) => r.enabled)
        if (names.length > 0) out.push({ id: "dns-names", title: t("mode.inUse.dnsNames", { count: names.length }), detail: names.slice(0, 3).map((r) => r.name).join(t("mode.inUse.comma")), where: at })
    }

    const on = vpns.filter((v) => v.enabled).sort((a, b) => a.priority - b.priority)
    // Easy shows the roles too, so failover is no surprise there
    if (on.length > 1 && strategy && strategy !== "order") {
        out.push({ id: "strategy", title: t("mode.inUse.together", { count: on.length }), detail: strategyLabel(strategy), where: wan })
    }
    for (const v of on.filter((x) => x.transport_uplink)) {
        const via = interfaces.find((i) => i.key === v.transport_uplink)
        out.push({
            id: `pinned-${v.id}`,
            title: t("mode.inUse.pinned", { vpn: v.name }),
            detail: t("mode.inUse.pinnedDetail", { line: via ? lineName(via) : v.transport_uplink }),
            where: wan,
        })
    }

    if (settings[FAILOVER_KEY] === "false") {
        out.push({ id: "failover", title: t("mode.inUse.failover"), detail: t("mode.inUse.failoverDetail"), where: t("nav.settings") })
    }
    return out
}

/** Reads what advancedInUse needs, and says which part couldn't be read. */
export async function readAdvancedState(): Promise<AdvancedState> {
    const [interfaces, vpns, status, settings, dns] = await Promise.allSettled([
        getNetworkInterfaces(), getVPNProfiles(), getVPNStatus(), settingsApi.getAll(), getDNS(),
    ])
    const data = <T>(r: PromiseSettledResult<{ data?: T | null }>) => (r.status === "fulfilled" ? r.value.data : undefined)
    const lost = (...parts: PromiseSettledResult<unknown>[]) => parts.some((r) => r.status === "rejected")
    const unread: AdvancedState["unread"] = []
    // the checks of a line are kept with the settings
    if (lost(interfaces, vpns, status, settings)) unread.push("wan")
    if (lost(dns)) unread.push("dns")
    if (lost(settings)) unread.push("settings")
    return {
        unread,
        interfaces: data(interfaces) ?? [],
        vpns: data(vpns) ?? [],
        dns: data(dns) ?? undefined,
        strategy: status.status === "fulfilled" ? data(status)?.strategy ?? "order" : undefined,
        settings: settings.status === "fulfilled"
            ? Object.fromEntries(Object.values(settings.value).flat().map((s) => [s.key, s.value]))
            : {},
    }
}
