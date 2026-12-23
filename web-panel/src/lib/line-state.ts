import type { Tone } from "@/components/router/parts"
import type { UplinkHealth } from "@/lib/types/health"
import type { NetworkInterfaceView, TunnelStatus } from "@/lib/types/network"
import { kindOf, linesOf, portTitle } from "@/lib/router-ports"

export interface LineState {
    tone: Tone
    /** Keys under router:lines, so the row says them in the panel's language. */
    word: string
    says?: string
    /** The other line a sentence is about. */
    other?: string
}

const WORDS: Record<string, { tone: Tone; word: string }> = {
    "up": { tone: "ok", word: "working" },
    "degraded": { tone: "warn", word: "slow" },
    "forced-up": { tone: "warn", word: "heldUp" },
    "forced-down": { tone: "down", word: "heldDown" },
    "no-carrier": { tone: "down", word: "noCable" },
    "no-gateway": { tone: "down", word: "noGateway" },
    "no-internet": { tone: "down", word: "noInternet" },
    "": { tone: "idle", word: "checking" },
}

/** What a check of a line found, as a colour and a word under router:lines.is. */
export const verdictWord = (verdict: string) => WORDS[verdict] ?? { tone: "down" as const, word: "noInternet" }

export const carries = (up: UplinkHealth | undefined): boolean =>
    !!up && ["up", "degraded", "forced-up"].includes(up.verdict) && up.via === ""

/** Which line of its kind is used right now: the first one that works. */
export function inUse(lines: NetworkInterfaceView[], health: UplinkHealth[]): NetworkInterfaceView | undefined {
    return lines.find((l) => carries(health.find((h) => h.if_name === l.if_name)))
}

interface Around {
    interfaces: NetworkInterfaceView[]
    health: UplinkHealth[]
    tunnels: TunnelStatus[]
}

/** How a line does, and what it means for the sites that go over it. */
export function lineState(line: NetworkInterfaceView, { interfaces, health, tunnels }: Around): LineState {
    const up = health.find((h) => h.if_name === line.if_name)
    if (!line.present) return { tone: "down", word: "gone", says: "goneSays" }
    if (!up) return line.healthy ? { tone: "ok", word: "working" } : { tone: "idle", word: "checking" }
    const state: LineState = { ...verdictWord(up.verdict) }
    if (up.verdict === "") return state
    if (kindOf(line.slot) === "foreign") {
        if (!carries(up)) return state
        const rides = tunnels.some((t) => t.via?.if_name === line.if_name)
        return { ...state, says: rides ? "carriesVpn" : tunnels.length > 0 ? "readyForVpn" : "noVpn" }
    }
    if (up.via === "pool") return { ...state, says: "overVpn" }
    if (up.via) {
        const other = interfaces.find((i) => i.if_name === up.via)
        return { ...state, says: "overOther", other: other ? portTitle(other) : up.via }
    }
    if (!carries(up)) return state
    const first = inUse(linesOf(interfaces, "domestic"), health)
    return first && first.id !== line.id
        ? { ...state, says: "readyAfter", other: portTitle(first) }
        : { ...state, says: "carriesDomestic" }
}
