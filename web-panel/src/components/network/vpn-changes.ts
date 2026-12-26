import i18n from "@/i18n"
import type { ApiResponse } from "@/lib/api"
import { deleteVPNProfile, disableVPNProfile, enableVPNProfile, swapVPNProfile, updateVPNProfile } from "@/lib/api/network"
import { isNasNet } from "@/lib/vpn-rows"
import type { NetworkApply, PoolStrategy, VPNProfile, VPNProfileInput, VPNRole } from "@/lib/types/network"
import type { Change } from "@/components/router/use-armed-change"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:vpn.${key}`, values)

function sent(res: ApiResponse<NetworkApply | null>) {
    if (!res.success) throw new Error(res.error || i18n.t("router:change.noAnswer"))
    // a yes without a change: it already was that way
    return res.data ? { ...res.data, verdicts: res.verdicts ?? [] } : null
}

const flip = (p: VPNProfile, on: boolean, role?: VPNRole) => async () => sent(await (on ? enableVPNProfile(p.id, role) : disableVPNProfile(p.id)))
const swapTo = (p: VPNProfile): Change["steps"][number] => async ({ confirmed }) => sent(await swapVPNProfile(p.id, confirmed))

export function namesOf(vpns: VPNProfile[]): string {
    const names = vpns.map((p) => p.name)
    if (names.length < 2) return names[0] ?? ""
    return t("and", { rest: names.slice(0, -1).join(i18n.t("router:lines.comma")), last: names.at(-1) })
}

interface Pool {
    profiles: VPNProfile[]
    strategy: PoolStrategy
    /** One at a time, so one goes on in place of another. */
    swap: boolean
}

/** Who carries the foreign sites once this one is gone. */
const takesOver = (others: VPNProfile[], strategy: PoolStrategy) =>
    namesOf(strategy === "order" ? [...others].sort((a, b) => a.priority - b.priority).slice(0, 1) : others)

export const ROLES: VPNRole[] = ["primary", "backup1", "backup2", "standby"]

/** The roles there are with this many VPNs on. */
export const rolesFor = (count: number) => ROLES.slice(0, count)

export const roleName = (role: VPNRole) => t(`role.${role}`)

/** Without a role it gets the one it had before, or the last. */
export function turnOnVPN(p: VPNProfile, { profiles, strategy, swap }: Pool, role?: VPNRole): Change {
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
        what: t(others.length === 0 ? "onWhat" : strategy === "order" ? `role.joins.${role ?? p.next_role ?? rolesFor(others.length + 1).at(-1)}` : `joins.${strategy}`),
        back: t("onBack"),
        go: i18n.t("router:lan.turnOn"),
        steps: [flip(p, true, role)],
        done: t("isOn", { name }),
    }
}

export function turnOffVPN(p: VPNProfile, { profiles, strategy, swap }: Pool): Change {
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
        what: others.length > 0 ? t("offWhat", { others: takesOver(others, strategy) }) : t("offLast"),
        back: t("offBack"),
        removes: others.length === 0,
        steps: [flip(p, false)],
    }
}

/** A new config for a VPN that is on. */
export function editVPN(p: VPNProfile, input: VPNProfileInput): Change {
    return {
        title: t("dialog.changeTitle", { name: p.name }),
        what: t("dialog.changeWhat"),
        back: t("dialog.changeBack"),
        go: i18n.t("router:line.save"),
        steps: [async () => {
            const { apply, ...res } = await updateVPNProfile(p.id, input)
            return sent({ ...res, data: apply })
        }],
        done: t("dialog.saved", { name: input.name }),
    }
}

/** What goes with it, for one that is on and for one that is off. */
export const deleteWhat = (p: VPNProfile) => t(isNasNet(p) ? "delete.free" : "delete.what")

/** Deletes a VPN that is on. */
export function deleteVPN(p: VPNProfile, { profiles, strategy }: Omit<Pool, "swap">): Change {
    const others = profiles.filter((x) => x.enabled && x.id !== p.id)
    return {
        title: t("delete.title", { name: p.name }),
        what: [others.length > 0 ? t("delete.others", { others: takesOver(others, strategy) }) : t("delete.last"), deleteWhat(p)].join(" "),
        back: t("delete.back"),
        go: t("delete.action"),
        removes: true,
        steps: [async () => sent(await deleteVPNProfile(p.id))],
        done: t("delete.done", { name: p.name }),
    }
}
