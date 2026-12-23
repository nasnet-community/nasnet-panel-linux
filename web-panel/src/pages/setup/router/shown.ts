import { createContext, useContext, useLayoutEffect } from "react"

export type Stage = "choose" | "looking" | "wan" | "wifi" | "review" | "apply" | "reconnect" | "back" | "done"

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
    /** The VPN in use now, when it's not the one the setup turned on. */
    vpnNow?: string
}

export const ShowContext = createContext<(shown: Shown) => void>(() => {})

/** Before the browser paints, so words and drawing change together. */
export function useShow({ stage, current, markEmpty, marked, refused, wifiDevices, vpnNow }: Shown) {
    const show = useContext(ShowContext)
    useLayoutEffect(() => {
        show({ stage, current, markEmpty, marked, refused, wifiDevices, vpnNow })
    }, [show, stage, current, markEmpty, marked, refused, wifiDevices, vpnNow])
}
