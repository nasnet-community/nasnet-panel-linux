import type { Node, NodeTransitionReason } from "@/lib/types/nodes"
import i18n from "@/i18n"

/** The built-in node runs inside this panel; it has no agent. */
export function isLocalNode(n: Pick<Node, "connect_mode"> | null | undefined): boolean {
    return n?.connect_mode === "local"
}

const LOOPBACK = /^(127\.|::1$|localhost$)/

export function nodeAddress(n: Pick<Node, "ip" | "connect_mode">): string {
    return isLocalNode(n) && LOOPBACK.test(n.ip) ? i18n.t("lib:nodeKind.thisRouter") : n.ip
}

const REASON_LABELS: Partial<Record<NodeTransitionReason, string>> = {
    heartbeat_timeout: "lib:nodeKind.reason.heartbeatTimeout",
    agent_unreachable: "lib:nodeKind.reason.agentUnreachable",
    health_check_failed: "lib:nodeKind.reason.healthCheckFailed",
    hub_shutdown: "lib:nodeKind.reason.hubShutdown",
    admin_disabled: "lib:nodeKind.reason.adminDisabled",
    maintenance: "lib:nodeKind.reason.maintenance",
    panel_down: "lib:nodeKind.reason.panelDown",
}

// The built-in node has no agent (D19): name what failed without one.
const LOCAL_REASON_LABELS: Partial<Record<NodeTransitionReason, string>> = {
    agent_unreachable: "lib:nodeKind.reason.notResponding",
    heartbeat_timeout: "lib:nodeKind.reason.notResponding",
}

/** Why a node went offline, in the words its kind uses. */
export function outageReasonLabel(reason: NodeTransitionReason | string, local: boolean): string {
    const r = reason as NodeTransitionReason
    const key = (local ? LOCAL_REASON_LABELS[r] : undefined) ?? REASON_LABELS[r]
    return key ? i18n.t(key) : reason.replace(/_/g, " ")
}
