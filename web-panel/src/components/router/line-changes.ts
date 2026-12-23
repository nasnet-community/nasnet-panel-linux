import i18n from "@/i18n"
import { applyNetworkChange, planNetworkChange, setInterfaceLabel } from "@/lib/api/network"
import { orderMoves } from "@/lib/line-order"
import { buildAssignRequest, isCellular, kindOf, linesOf, portTitle, slotsOf, type LineKind, type RoleChoice } from "@/lib/router-ports"
import { defaultWAN, describeWAN, normalizeWAN, recoveryURL, savedWAN } from "@/lib/wan-config"
import type { AssignRoleRequest, NetworkInterfaceView, UplinkSlot, WANConfig } from "@/lib/types/network"
import type { Change, StepContext } from "./use-armed-change"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:${key}`, values)

const assign = (req: AssignRoleRequest) => async (ctx: StepContext) => {
    const res = await applyNetworkChange({ ...req, confirmed: ctx.confirmed, request_id: ctx.request_id })
    if (!res.success || !res.data) throw new Error(res.error || t("change.noAnswer"))
    return res.data
}

const dryRun = (req: AssignRoleRequest) => async () => {
    const res = await planNetworkChange(req)
    if (!res.success || !res.data) throw new Error(res.error || t("change.noAnswer"))
    return res.data
}

/** New settings for a line, or the same line on another port. */
export function lineChange(line: NetworkInterfaceView, port: NetworkInterfaceView, wan: WANConfig, name: string): Change {
    const moves = port.id !== line.id
    const req: AssignRoleRequest = { interface_id: port.id, role: "wan", slot: line.slot }
    if (moves) req.evict_id = line.id
    if (!isCellular(port)) req.wan = wan
    const before = describeWAN(normalizeWAN(line.wan ?? defaultWAN(line.slot)))
    const after = describeWAN(wan)
    const changes = Object.keys(after)
        .filter((label) => before[label] !== after[label])
        .map((label) => ({ label, from: before[label], to: after[label] }))
    if (moves) changes.unshift({ label: t("line.port"), from: line.if_name, to: port.if_name })
    const movedTo = wan.static_address !== (line.wan?.static_address ?? "") ? recoveryURL(wan, window.location.href) : null
    return {
        title: t(moves ? "line.moveTitle" : "line.saveTitle", { name, port: port.if_name }),
        what: t(moves ? "line.moveWhat" : "line.saveWhat", { name, port: port.if_name }),
        back: t("line.saveBack", { name }),
        changes,
        go: t("line.save"),
        check: dryRun(req),
        steps: [assign(req)],
        newOrigin: movedTo ? new URL(movedTo).origin : undefined,
        done: t("line.saved", { name }),
        // the name belongs to the port, so it moves along
        after: moves ? async () => {
            await setInterfaceLabel(port.key, name === line.if_name ? "" : name)
            if (line.label) await setInterfaceLabel(line.key, "")
        } : undefined,
    }
}

export function removeLine(line: NetworkInterfaceView): Change {
    const name = portTitle(line)
    const req: AssignRoleRequest = { interface_id: line.id, role: "unassigned", slot: "" }
    return {
        title: t("line.removeTitle", { name }),
        what: t(kindOf(line.slot) === "domestic" ? "line.removeDomestic" : "line.removeForeign", { name, port: line.if_name }),
        back: t("line.removeBack", { name }),
        go: t("line.remove"),
        removes: true,
        check: dryRun(req),
        steps: [assign(req)],
        done: t("line.removed", { name }),
    }
}

export function addLine(port: NetworkInterfaceView, slot: UplinkSlot, wan: WANConfig, name: string): Change {
    const req: AssignRoleRequest = { interface_id: port.id, role: "wan", slot }
    if (!isCellular(port)) req.wan = wan
    const called = name || port.if_name
    return {
        title: t("addLine.title2", { name: called }),
        what: t(kindOf(slot) === "domestic" ? "addLine.whatDomestic" : "addLine.whatForeign", { port: port.if_name }),
        back: t("ports.staysUnused", { port: port.if_name }),
        go: t("addLine.go"),
        check: dryRun(req),
        steps: [assign(req)],
        done: t("addLine.done", { name: called }),
        after: name !== port.label ? async () => { await setInterfaceLabel(port.key, name) } : undefined,
    }
}

const homeOf = (interfaces: NetworkInterfaceView[]): Pick<RoleChoice, "role" | "slot"> =>
    interfaces.some((i) => i.role === "lan") ? { role: "lan_member", slot: "" } : { role: "lan", slot: "" }

/** Any job for any port. One that has a job gives it up first, which the backend wants as its own step. */
export function roleChange(interfaces: NetworkInterfaceView[], port: NetworkInterfaceView, choice: Pick<RoleChoice, "role" | "slot"> & { label?: string }): Change {
    const name = port.if_name
    const req = buildAssignRequest(interfaces, port, choice)
    if (req.role === "wan" && !isCellular(port)) req.wan = savedWAN(port, req.slot)
    const free: AssignRoleRequest = { interface_id: port.id, role: "unassigned", slot: "" }
    const clears = port.role !== "unassigned" && choice.role !== "unassigned" && port.role !== choice.role
    const holder = interfaces.find((i) => i.id === req.evict_id)
    const home = choice.role === "lan" || choice.role === "lan_member"
    const what = [
        choice.role === "unassigned" ? t("ports.freeWhat", { port: name })
            : home ? t("ports.homeWhat", { port: name })
                : t("ports.roleWhat", { port: name, role: choice.label ?? choice.role }),
        holder && t("ports.evicts", { port: portTitle(holder) }),
    ].filter(Boolean).join(" ")
    return {
        title: choice.role === "unassigned" ? t("ports.freeTitle", { port: name })
            : home ? t("ports.homeTitle", { port: name })
                : t("ports.roleTitle", { port: name }),
        what,
        back: port.role === "unassigned" || clears ? t("ports.staysUnused", { port: name }) : t("ports.staysSame", { port: name }),
        go: choice.role === "unassigned" ? t("ports.freeGo") : home ? t("ports.homeGo") : t("line.save"),
        removes: choice.role === "unassigned",
        check: dryRun(clears ? free : req),
        steps: clears ? [assign(free), assign(req)] : [assign(req)],
        halfway: clears ? t("ports.halfway", { port: name }) : undefined,
        done: choice.role === "unassigned" ? t("ports.freed", { port: name }) : t("ports.roleDone", { port: name }),
    }
}

export const useForHome = (interfaces: NetworkInterfaceView[], port: NetworkInterfaceView) => roleChange(interfaces, port, homeOf(interfaces))

/** Puts the lines of one kind in this order. Null when they already are. */
export function orderChange(interfaces: NetworkInterfaceView[], kind: LineKind, wanted: number[]): Change | null {
    const slots = slotsOf(kind)
    const lines = linesOf(interfaces, kind)
    const moves = orderMoves(slots.map((slot) => lines.find((l) => l.slot === slot)?.id ?? null), wanted)
    if (moves.length === 0) return null
    const byId = (id: number) => lines.find((l) => l.id === id)!
    const out = new Set<number>()
    const requests = moves.map(({ id, to, evict }): AssignRoleRequest => {
        const line = byId(id)
        const req: AssignRoleRequest = { interface_id: id, role: "wan", slot: slots[to] }
        if (evict !== undefined) {
            req.evict_id = evict
            out.add(evict)
        }
        // it lost its place a step ago, and its address with it
        if (out.has(id) && !isCellular(line)) req.wan = savedWAN(line, slots[to])
        return req
    })
    const name = portTitle(byId(wanted[0]))
    return {
        title: t("order.title2"),
        what: t(kind === "domestic" ? "order.whatDomestic" : "order.whatForeign", { name }),
        back: t("order.back"),
        go: t("order.go"),
        check: dryRun(requests[0]),
        steps: requests.map(assign),
        halfway: t("order.halfway"),
        done: t("order.done"),
    }
}
