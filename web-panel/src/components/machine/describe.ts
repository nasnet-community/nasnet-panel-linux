import type { TFunction } from "i18next"
import { awayLineOf, awayOf, known, knownPort, knownVpn, portsOf, setupOf, splitPorts, vpnLineOf, type RouterSceneInput } from "./router-scene"
import type { ServerSceneInput } from "./server-scene"
import type { LineState, MachineLine } from "./types"
import { wayInStates, type AwayInput } from "./way-in"

type T = TFunction<"machine">

const join = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")
const named = (name: string, detail?: string) => (detail ? `${name}, ${detail}` : name)
const sentence = (t: T, what: string, state: LineState) => t("say.item", { what, state: t(`state.${state}`) })

/** The router drawing in words, from the same data it is drawn from. */
export function describeRouter(input: RouterSceneInput, t: T, title?: string): string {
    const { up = [], down = [], paths, vpn } = input
    const portName = (id: string | number) => input.ports.find((p) => p.id === id)?.name ?? String(id)
    const line = (l: MachineLine) => {
        const ports = portsOf(l)
        const names = ports.filter((p) => p !== "wifi").map((p) => portName(p))
        const what = ports.includes("wifi") ? t("say.overWifi", { name: named(l.label, l.detail) })
            : names.length ? t("say.onPort", { name: named(l.label, l.detail), port: names.join(", ") })
            : named(l.label, l.detail)
        return sentence(t, what, known(l.state))
    }
    const away = awayOf(input)
    const over = vpn && vpnLineOf(up, vpn)
    const vpnState = knownVpn(vpn?.state)
    const { more } = splitPorts(input.ports, new Set([...up, ...down].flatMap(portsOf)))
    return join([
        title ? t("say.title", { title }) : t("say.router", { name: input.name }),
        away && describeAway(input, away, t),
        ...[away ? undefined : paths?.domestic, paths?.foreign].map((p) => p && sentence(t, p.label, known(p.state))),
        vpn && vpnState !== "none" && t("say.item", {
            what: over ? t("say.vpnOver", { name: named(vpn.label, vpn.detail), line: over.label }) : named(vpn.label, vpn.detail),
            state: t(`vpn.${vpnState}`),
        }),
        ...up.map(line),
        ...down.map(line),
        input.ports.length > 0 && t("say.ports", {
            list: input.ports.map((p) => t("say.port", { name: p.name, state: t(`port.${knownPort(p.state)}`) })).join(", "),
        }),
        more > 0 && t("morePorts", { count: more, n: String(more) }) + ".",
    ])
}

/** Who comes in from outside, and past what. */
function describeAway(input: RouterSceneInput, a: AwayInput, t: T): string {
    const up = input.up ?? []
    const line = awayLineOf(up, a, setupOf(up, input.setup), input.vpn)
    const at = wayInStates(a, known(line?.state ?? "idle"))
    const over = (name: string) => (line ? t("say.vpnOver", { name, line: line.label }) : name)
    const phone = named(a.name, a.sub)
    const via = a.via === "direct" ? undefined : named(named(a.viaName, a.address), a.note)
    return join([
        t("say.item", { what: via ? phone : over(phone), state: t(`away.state.${at.phone as "idle"}`) }),
        via && (a.via === "vps" && a.answers && at.via === "idle" ? t("say.title", { title: over(via) }) : sentence(t, over(via), at.via)),
        a.block && a.via === "vps" && t("say.title", { title: named(a.block.label, a.block.detail) }),
        a.lost && t("say.item", { what: named(a.lost.name, a.lost.address), state: a.lost.note }),
    ])
}

/** The server drawing in words. */
export function describeServer(input: ServerSceneInput, t: T, title?: string): string {
    const { people = [], connections = [], servers = [], internet, block, domain, slot } = input
    return join([
        title ? t("say.title", { title }) : !servers.length && t("say.server", { name: named(input.name, input.address) }),
        title && !servers.length ? t("say.server", { name: named(input.name, input.address) }) : false,
        internet && sentence(t, internet.label, known(internet.state)),
        ...servers.map((s) => sentence(t, named(named(s.name, s.address), s.people && named(s.people.label, s.people.detail)), known(s.state))),
        domain && t("say.domain", { domain: domain.name, server: named(domain.other.name, domain.other.address) }),
        domain?.people && t("say.title", { title: named(domain.people.label, domain.people.detail) }),
        block && t("say.title", { title: named(block.label, block.detail) }),
        ...connections.map((c) => (c.state ? sentence(t, named(c.name, c.detail), known(c.state)) : t("say.title", { title: named(c.name, c.detail) }))),
        slot && sentence(t, named(slot.label, slot.detail), known(slot.state)),
        ...people.map((p) => sentence(t, named(p.name, p.detail), known(p.state))),
    ])
}
