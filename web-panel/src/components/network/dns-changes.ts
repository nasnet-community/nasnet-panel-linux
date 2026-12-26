import type { Change } from "@/components/router/use-armed-change"
import i18n from "@/i18n"
import { setDNSServers } from "@/lib/api/dns"
import { VPN_SERVER, providerOf } from "@/lib/dns-servers"
import type { DNSGroup, DNSServersRequest, DNSView } from "@/lib/types/home-dns"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`dns:${key}`, values)

/** Other servers for the home. The router asks every new one before it changes anything. */
export function serversChange(view: DNSView, next: Partial<DNSServersRequest>): Change {
    const now = { foreign: view.foreign, domestic: view.domestic, family: view.family }
    const after = { ...now, ...next }
    const names = (group: DNSGroup, list: string[]) => list.length === 0 ? t("automatic")
        : list.map((spec) => (spec === VPN_SERVER ? t("vpnOwn") : providerOf(spec, group, view.providers)?.name ?? spec)).join(t("comma"))
    const row = (label: string, from: string, to: string) => (from === to ? [] : [{ label, from, to }])
    const turns = now.family !== after.family
    return {
        title: t(!turns ? "apply.title" : after.family ? "family.onTitle" : "family.offTitle"),
        what: t(!turns ? "apply.what" : after.family ? "family.onWhat" : "family.offWhat"),
        back: t("apply.back"),
        changes: [
            ...row(t("group.foreign"), names("foreign", now.foreign), names("foreign", after.foreign)),
            ...row(t("group.domestic"), names("domestic", now.domestic), names("domestic", after.domestic)),
        ],
        go: t(!turns ? "apply.go" : after.family ? "turnOn" : "turnOff"),
        steps: [async ({ confirmed }) => {
            const res = await setDNSServers({ ...after, confirmed })
            if (!res.success || !res.data) throw new Error(res.error || t("noAnswer"))
            return { ...res.data, verdicts: res.verdicts }
        }],
        done: t(!turns ? "apply.done" : after.family ? "family.on" : "family.off"),
    }
}
