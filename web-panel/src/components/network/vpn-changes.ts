import i18n from "@/i18n"
import type { ApiResponse } from "@/lib/api"
import { disableVPNProfile, enableVPNProfile, swapVPNProfile } from "@/lib/api/network"
import { isNasNet } from "@/lib/vpn-rows"
import type { NetworkApply, PoolStrategy, VPNProfile } from "@/lib/types/network"
import type { Change } from "@/components/router/use-armed-change"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:vpn.${key}`, values)

function sent(res: ApiResponse<NetworkApply>) {
    if (!res.success) throw new Error(res.error || i18n.t("router:change.noAnswer"))
    // a yes without a change: it already was that way
    return res.data ? { ...res.data, verdicts: res.verdicts ?? [] } : null
}

const flip = (p: VPNProfile, on: boolean) => async () => sent(await (on ? enableVPNProfile : disableVPNProfile)(p.id))
const swapTo = (p: VPNProfile): Change["steps"][number] => async ({ confirmed }) => sent(await swapVPNProfile(p.id, confirmed))

export function namesOf(vpns: VPNProfile[]): string {
    const names = vpns.map((p) => p.name)
    if (names.length < 2) return names[0] ?? ""
    return t("and", { rest: names.slice(0, -1).join(i18n.t("router:lines.comma")), last: names.at(-1) })
}

interface Pool {
    profiles: VPNProfile[]
    strategy: PoolStrategy
    /** Easy uses one at a time, so one goes on in place of another. */
    swap: boolean
}

export function turnOnVPN(p: VPNProfile, { profiles, strategy, swap }: Pool): Change {
    const name = p.name
    const others = profiles.filter((x) => x.enabled && x.id !== p.id)
    if (swap && others.length > 0) {
        const out = namesOf(others)
        return {
            title: t("useTitle", { name }),
            what: t("useWhat", { others: out }),
            back: t("useBack", { others: out, count: others.length }),
            go: t("use"),
            steps: [swapTo(p)],
            // the new one goes on first, so there is no moment without any
            older: [flip(p, true), ...others.map((x) => flip(x, false))],
            halfway: t("useHalfway", { name, others: out }),
            done: t("used", { name }),
        }
    }
    return {
        title: t("onTitle", { name }),
        what: t(others.length > 0 ? `joins.${strategy}` : "onWhat"),
        back: t("onBack"),
        go: i18n.t("router:lan.turnOn"),
        steps: [flip(p, true)],
        done: t("isOn", { name }),
    }
}

export function turnOffVPN(p: VPNProfile, { profiles, swap }: Pool): Change {
    const name = p.name
    const others = profiles.filter((x) => x.enabled && x.id !== p.id)
    const nasnet = profiles.find((x) => isNasNet(x) && !x.unreadable)
    const base = { title: t("offTitle", { name }), go: i18n.t("router:lan.turnOff"), done: t("isOff", { name }) }
    if (swap && others.length === 0 && nasnet && nasnet.id !== p.id) {
        return {
            ...base,
            what: t("giveBackWhat", { nasnet: nasnet.name }),
            back: t("giveBackBack", { name }),
            steps: [swapTo(nasnet)],
            older: [flip(nasnet, true), flip(p, false)],
            halfway: t("giveBackHalfway", { name, nasnet: nasnet.name }),
            done: t("gaveBack", { nasnet: nasnet.name }),
        }
    }
    return {
        ...base,
        what: others.length > 0 ? t("offWhat", { others: namesOf(others) }) : t("offLast"),
        back: t("offBack"),
        removes: others.length === 0,
        steps: [flip(p, false)],
    }
}
