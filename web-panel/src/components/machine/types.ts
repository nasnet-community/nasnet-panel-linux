import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"

/** checking gets a ring; dark means no cable is in. */
export type PortState = "works" | "cable" | "dark" | "checking"
/** idle is only planned, plain is a cable nothing runs over yet. */
export type LineState = "idle" | "plain" | "checking" | "live" | "down"
export type VpnState = "outline" | "connecting" | "working" | "down" | "none"
export type Tone = "muted" | "good" | "wait" | "bad"
/** The same three kinds the setup API uses. */
export type SetupKind = "two_lines" | "starlink_only" | "domestic_only"
export type BoxSize = "wide" | "compact"

export type PortId = string | number

export interface MachinePort {
    id: PortId
    name: string
    state: PortState
    /** Rings the port, for "plug it in here". */
    marked?: boolean
    /** A network adapter on USB: it hangs next to the box. */
    usb?: boolean
}

export interface MachineLine {
    id: string
    /** Left out while it isn't known which port it will be. */
    port?: PortId | "wifi" | null
    /** More ports with the same line behind them, such as three wired devices. */
    morePorts?: PortId[]
    label: string
    detail?: string
    state: LineState
    /** Colour of the detail. Follows the state when left out. */
    tone?: Tone
    /** Which sites an internet line is for. */
    kind?: "domestic" | "foreign"
    icon?: LucideIcon
}

export interface MachinePath {
    label: string
    state: LineState
}

export interface MachineVpn {
    state: VpnState
    /** The port of the line it runs over. */
    over?: PortId | "wifi" | null
    label: string
    detail?: string
}

export interface MachinePerson {
    id: string
    name: string
    detail?: string
    state: LineState
    icon?: LucideIcon
    /** Counted together when there is no room for everyone. */
    devices?: number
}

export interface MachineServer {
    id: string
    name: string
    address?: string
    state: LineState
    busy?: boolean
    /** Everybody on it, as one: "4 people", "6 devices". */
    people?: { label: string; detail?: string; state: LineState }
}

/** A way in, such as one port with its protocol. */
export interface MachineConnection {
    id: string
    name: string
    detail?: string
    state?: LineState
}

/** What stops people between them and the server. */
export interface MachineBlock {
    /** firewall is the provider's, outside the server. taken is a port another program has. */
    kind: "firewall" | "taken"
    label: string
    detail?: string
}

/** A domain that leads to somebody else's server. */
export interface MachineDomain {
    name: string
    /** At the way it should take, and at the one it takes now. */
    should: string
    now: string
    other: { name: string; address: string }
    people?: { label: string; detail?: string }
}

export type AwayState = "idle" | "wait" | "live" | "down"

/** People away from home and their way in: over the home internet line, past a modem or a VPS. */
export interface MachineAway {
    via: "modem" | "direct" | "vps"
    /** "People away from home" when left out. */
    name?: string
    /** Surely a phone. Else the picture has a computer beside it. */
    phone?: boolean
    /** Under the name. How many are connected when left out. */
    sub?: string
    /** Colour of sub. Follows the state when left out. */
    tone?: Tone
    state: AwayState
    /** How many are connected. */
    count?: number
    /** "Your modem" or "VPS in Iran" when left out. */
    viaName?: string
    /** Of the modem or the VPS. */
    address?: string
    /** What stands between, with the wire from there to the line. Works while people do when left out. */
    viaState?: AwayState
    /** The VPS answers: its light is on, also while nothing runs over it yet. */
    answers?: boolean
    /** What is wrong or new there: at the modem's name, or on the wire below the VPS. */
    note?: string
    /** The port of the line they come in on. The home internet line when left out. */
    over?: PortId | "wifi" | null
    /** A QR code where the phone will be. */
    code?: { width: number; height: number; node: ReactNode }
    /** What stops people in front of the VPS. */
    block?: { label: string; detail?: string }
    /** Who still looks for the old address. */
    lost?: { name: string; address: string; note: string }
}

/** Something of the page's own at the end of the tunnel, such as a QR code. */
export interface MachineSlot {
    /** Of the person it is for, so their tunnel stays when the code goes. */
    id?: string
    width: number
    height: number
    node: ReactNode
    label: string
    detail?: string
    state: LineState
}
