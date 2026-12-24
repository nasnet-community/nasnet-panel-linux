import type { HomeVPNRun, VPSResult } from "@/lib/types/home-vpn"
import type { VPNServerAnswer } from "./answers"
import type { VPNServerModel } from "./model"
import type { Away } from "./shown"
import type { PublicIP } from "./use-public-ip"
import type { VPS } from "./use-vps"
import { readVPSAddress } from "./vps-draft"
import type { Words } from "./words"

type Say = Words["t"]

/** The way in as it was answered, before anything is applied. */
export function plannedAway({ via }: VPNServerModel, v: VPNServerAnswer, sub?: string): Away {
    const address = via === "vps" ? v.vps.address : via === "modem" ? v.found : ""
    return { via, state: "idle", sub, address: address || undefined, answers: (via === "vps" && v.loginId !== "") || undefined }
}

/** What the check of the home line found. */
export function publicAway({ result, none, guide }: Pick<PublicIP, "result" | "none" | "guide">, t: Say): Away {
    if (!result || result.result === "direct") return { via: "direct", state: "idle" }
    const modem: Away = { via: "modem", state: "idle", address: result.outside_address || undefined }
    if (none) return { ...modem, state: "down", sub: t("vpnServer.draw.cantGetIn"), viaState: "wait", note: t("vpnServer.draw.noPublicIP") }
    if (guide) return { ...modem, viaState: "wait", note: t("vpnServer.draw.needsForward") }
    if (result.result === "not_reached") return { ...modem, viaState: "wait", note: t("vpnServer.draw.noAnswer") }
    return modem
}

function vpsNews(result: VPSResult | undefined, byKey: boolean, t: Say): Partial<Away> {
    switch (result) {
        case undefined: return {}
        case "foreign": return { viaName: t("vpnServer.draw.yourVPS"), note: t("vpnServer.draw.notInIran") }
        case "unreachable": return { viaState: "down", note: t("vpnServer.draw.silent") }
        case "login_failed": return { answers: true, note: t(byKey ? "vpnServer.draw.noKey" : "vpnServer.draw.noPassword") }
        default: return { answers: true }
    }
}

/** The VPS as it is typed, then what it answered. */
export function vpsAway(vps: Pick<VPS, "form" | "address" | "login" | "result">, v: VPNServerAnswer, t: Say): Away {
    if (!vps.form) return { via: "vps", state: "idle", address: v.vps.address || undefined, answers: v.loginId !== "" || undefined }
    return { via: "vps", state: "idle", address: readVPSAddress(vps.address)?.address, ...vpsNews(vps.result, vps.login.by === "key", t) }
}

/** While the job runs. The modem is through as soon as it opened the port. */
export function startingAway(way: Pick<Away, "via" | "address">, job: HomeVPNRun | null, port: number, t: Say): Away {
    const waits: Away = { ...way, state: "wait", sub: t("vpnServer.draw.notYet"), viaState: "wait" }
    const modem = way.via === "modem" ? job?.steps.find((s) => s.id === "modem")?.state : undefined
    if (modem === "ok") return { ...waits, viaState: "live", note: t("vpnServer.draw.open", { port }) }
    return modem === "warn" ? { ...waits, note: t("vpnServer.draw.needsForward") } : waits
}

/** The phone didn't come in. `open`: something did get through, so the way itself is fine. */
export function noPhoneAway(way: Pick<Away, "via" | "address">, name: string, port: number, open: boolean, t: Say): Away {
    const down: Away = { ...way, state: "down", name, sub: t("vpnServer.draw.hasnt"), viaState: "live" }
    if (open || way.via === "direct") return down
    return way.via === "vps"
        ? { ...down, block: { label: t("vpnServer.draw.firewall"), detail: t("vpnServer.draw.probablyClosed") } }
        : { ...down, viaState: "wait", note: t("vpnServer.draw.maybeClosed", { port }) }
}
