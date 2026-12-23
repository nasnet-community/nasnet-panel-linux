import { useTranslation } from "react-i18next"
import { describeServer } from "./describe"
import { serverScene, type ServerSceneInput, type ServerSize } from "./server-scene"
import { Stage } from "./stage"
import type {
    LineState, MachineBlock, MachineConnection, MachineDomain, MachinePerson, MachineServer, MachineSlot,
} from "./types"

export interface ServerDrawingProps {
    /** Follows the room there is when left out. */
    size?: ServerSize
    /** "This server" when left out. */
    name?: string
    address?: string
    busy?: boolean
    running?: boolean
    people?: MachinePerson[]
    /** With people, the first one names their tunnel. Without, they are drawn themselves. */
    connections?: MachineConnection[]
    /** Several servers instead of this one. */
    servers?: MachineServer[]
    /** null leaves the internet out. */
    internet?: { label?: string; state: LineState } | null
    /** The provider's firewall, or a port that is taken. */
    block?: MachineBlock
    /** The domain leads to another server. */
    domain?: MachineDomain
    /** Such as a QR code at the end of the tunnel. */
    slot?: MachineSlot
    title?: string
    /** Turn it on once, when a setup is finished: one light runs through everything that works. */
    celebrate?: boolean
    className?: string
}

/** The user's own server: the internet above it, people below on their tunnels. */
export function ServerDrawing({ title, className, name, internet, celebrate, ...rest }: ServerDrawingProps) {
    const { t } = useTranslation("machine")
    const input: ServerSceneInput = {
        ...rest,
        name: name ?? t("thisServer"),
        // whether the internet works is only drawn green when somebody checked
        internet: internet === null ? null : { label: internet?.label ?? t("internet"), state: internet?.state ?? "plain" },
        more: (n, devices) => ({
            name: t("morePeople", { count: n, n: String(n) }),
            detail: devices ? t("devices", { count: devices, n: String(devices) }) : undefined,
        }),
        moreServers: (n) => t("moreServers", { count: n, n: String(n) }),
    }
    return <Stage scene={(room) => serverScene(input, room)} text={describeServer(input, t, title)} interactive={!!rest.slot} celebrate={celebrate} className={className} />
}
