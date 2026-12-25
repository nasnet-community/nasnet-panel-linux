import type { NetworkInterfaceView, NetworkState } from "@/lib/types/network"
import type { HomeVPNLink, HomeVPNPerson, HomeVPNRun, HomeVPNView, HomeVPNWay } from "@/lib/types/home-vpn"
import type { NetworkOverview } from "@/lib/types/setup"
import type { Kind } from "./story"

export type AddedPerson = HomeVPNPerson & HomeVPNLink

export type OpenDialog =
    | { what: "add" }
    | { what: "address"; /** Starts on the domain. */ domain?: boolean }
    | { what: "port" }
    | { what: "way" }
    | { what: "site"; /** The setup stopped for want of one, and goes on with it. */ retry?: boolean }
    // Kept from before: afterwards the view knows nobody any more.
    | { what: "remove"; view: HomeVPNView; way: HomeVPNWay }
    // It can go away by itself while the command is read.
    | { what: "left"; address: string; command: string }
    | { what: "edit"; id: number; /** They were switched on, which waits for this. */ turnOn?: boolean }
    | { what: "person"; id: number; /** Not in the list yet, and the link is here already. */ added?: AddedPerson; link?: HomeVPNLink }

/** What every part of the page reads. */
export interface TabData {
    kind: Kind
    view: HomeVPNView
    run: HomeVPNRun | undefined
    runFailed: boolean
    overview: NetworkOverview | undefined
    interfaces: NetworkInterfaceView[]
    network: NetworkState | undefined
    phone: boolean
    now: number
    /** When the panel last looked. */
    readAt: number
    refresh: () => Promise<HomeVPNView | undefined>
    open: (dialog: OpenDialog) => void
    /** The VPS login is needed once more. */
    askLogin: (needed: boolean) => void
}
