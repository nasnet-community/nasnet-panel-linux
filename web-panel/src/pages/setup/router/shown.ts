import { createContext, useContext, useLayoutEffect } from "react"
import type { WifiLive } from "@/lib/types/network"

type AwayState = "idle" | "wait" | "live" | "down"

export type Stage = "choose" | "looking" | "wan" | "wifi" | "vpnServer" | "review" | "apply" | "reconnect" | "back" | "done"

/** How people away from home get in, and how far that is. The drawing has usual words for what is left out. */
export interface Away {
    via: "modem" | "direct" | "vps"
    state: AwayState
    name?: string
    /** Surely a phone, not just any device. */
    phone?: boolean
    sub?: string
    count?: number
    /** The modem or the VPS, with the way from there to this router. */
    viaName?: string
    viaState?: AwayState
    address?: string
    /** The VPS answers, although nobody comes in over it yet. */
    answers?: boolean
    note?: string
    /** Something in front of the VPS. */
    block?: { label: string; detail?: string }
}

/** What a step wants to see beside it. The drawing itself lives outside the steps, so it changes instead of starting over. */
export interface Shown {
    stage: Stage
    /** Index in the step list, one more than the last when all are behind. Without it there is no list. */
    current?: number
    /** Rings the ports a missing cable could go into. */
    markEmpty?: boolean
    /** Rings one port, such as the one being checked. */
    marked?: number | null
    /** The Wi-Fi name can't be used, so phones won't show it. */
    refused?: boolean
    /** How many are on the home Wi-Fi, when that is known. */
    wifiDevices?: number
    /** What the home Wi-Fi really does, when that is known. */
    wifiIs?: WifiLive["state"]
    /** The VPN in use now, when it's not the one the setup turned on. */
    vpnNow?: string
    /** Only with a VPN server. */
    away?: Away
    /** The code to scan, where the phone will come in. */
    code?: { link: string; name: string }
}

export const ShowContext = createContext<(shown: Shown) => void>(() => {})

/** Before the browser paints, so words and drawing change together. */
export function useShow({ stage, current, markEmpty, marked, refused, wifiDevices, wifiIs, vpnNow, away, code }: Shown) {
    const show = useContext(ShowContext)
    // By what it says: every page writes it anew each time.
    const way = away && JSON.stringify(away)
    const { link, name = "" } = code ?? {}
    useLayoutEffect(() => {
        show({
            stage, current, markEmpty, marked, refused, wifiDevices, wifiIs, vpnNow,
            away: way ? JSON.parse(way) as Away : undefined, code: link ? { link, name } : undefined,
        })
    }, [show, stage, current, markEmpty, marked, refused, wifiDevices, wifiIs, vpnNow, way, link, name])
}
