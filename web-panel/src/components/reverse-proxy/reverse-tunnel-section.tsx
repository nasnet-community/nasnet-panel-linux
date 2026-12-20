import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import i18n from "@/i18n"
import {
    HiOutlinePlus,
    HiOutlineDotsHorizontal,
    HiOutlineCog,
    HiOutlineDocumentText,
    HiOutlineRefresh,
    HiOutlineTrash,
    HiOutlineArrowDown,
    HiOutlineArrowUp,
} from "react-icons/hi"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { CountryFlag } from "@/components/ui/country-flag"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { cn, formatBytes, formatUptime } from "@/lib/utils"
import { useDeleteReverseTunnel, useRotateReverseTunnel } from "@/lib/queries/use-reverse-tunnels"
import type { Inbound, Node, ReverseTunnel } from "@/lib/types"
import { ReverseTunnelDialog, type ReverseTunnelMode } from "./reverse-tunnel-dialog"
import { ReverseTunnelPeerDialog } from "./reverse-tunnel-peer-dialog"

interface ReverseTunnelSectionProps {
    nodeId: number
    nodes: Node[]
    inbounds: Inbound[]
    tunnels: ReverseTunnel[]
    onAddHandBuilt: () => void
}

// Lists the reverse tunnels this node is in, as portal or bridge.
export function ReverseTunnelSection({ nodeId, nodes, inbounds, tunnels, onAddHandBuilt }: ReverseTunnelSectionProps) {
    const { t } = useTranslation("certificates")
    const confirm = useConfirm()
    const deleteTunnel = useDeleteReverseTunnel()
    const rotateTunnel = useRotateReverseTunnel()
    const [dialog, setDialog] = useState<{ open: boolean; mode: ReverseTunnelMode; tunnel: ReverseTunnel | null }>({
        open: false,
        mode: "nodes",
        tunnel: null,
    })
    const [peerId, setPeerId] = useState<number | null>(null)
    const nodeById = new Map(nodes.map((n) => [n.id, n]))

    const handleDelete = async (tunnel: ReverseTunnel) => {
        const ok = await confirm({
            title: t("tunnelSection.deleteTitle"),
            description: (
                <Trans
                    t={t}
                    i18nKey="tunnelSection.deleteDescription"
                    values={{ name: tunnel.name, tag: tunnel.portal_tag }}
                    components={{ b: <span className="font-semibold" />, tag: <span className="font-mono" dir="ltr" /> }}
                />
            ),
            confirmLabel: t("shared.delete"),
            variant: "destructive",
        })
        if (ok) deleteTunnel.mutate(tunnel.id)
    }

    const handleRotate = async (tunnel: ReverseTunnel) => {
        const external = tunnel.kind === "external_bridge"
        const ok = await confirm({
            title: t("tunnelSection.rotateTitle"),
            description: external
                ? t("tunnelSection.rotateExternal")
                : t("tunnelSection.rotateNodes"),
            confirmLabel: t("shared.rotate"),
        })
        if (ok) rotateTunnel.mutate(tunnel.id)
    }

    return (
        <div>
            <div className="flex items-center justify-between mb-4 gap-3">
                <div>
                    <h3 className="text-lg font-semibold">{t("tunnelSection.title")}</h3>
                    <p className="text-sm text-muted-foreground">{t("tunnelSection.description")}</p>
                </div>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="success" size="sm">
                            <HiOutlinePlus className="w-4 h-4 me-2" />
                            {t("tunnelSection.add")}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setDialog({ open: true, mode: "nodes", tunnel: null })}>
                            {t("tunnelSection.toNode")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setDialog({ open: true, mode: "external", tunnel: null })}>
                            {t("tunnelSection.toExternal")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={onAddHandBuilt}>{t("tunnelSection.handBuilt")}</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            <div className="rounded-2xl border bg-card border-white/5 overflow-hidden">
                {tunnels.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-muted-foreground gap-1 text-sm">
                        <p>{t("tunnelSection.empty")}</p>
                        <p className="text-xs">{t("tunnelSection.emptyHint")}</p>
                    </div>
                ) : (
                    <div className="divide-y divide-border/50">
                        {tunnels.map((tunnel) => {
                            const portal = tunnel.portal_node_id != null ? nodeById.get(tunnel.portal_node_id) : undefined
                            const bridge = tunnel.bridge_node_id != null ? nodeById.get(tunnel.bridge_node_id) : undefined
                            const status = tunnelStatus(tunnel, portal)
                            const isPortal = tunnel.portal_node_id === nodeId
                            return (
                                <div key={tunnel.id} className="group flex flex-col sm:flex-row sm:items-center gap-3 px-4 py-3">
                                    <div className="flex items-start gap-3 min-w-0 flex-1">
                                        <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", STATUS_DOT[status.tone])} />
                                        <div className="min-w-0 space-y-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="font-medium truncate">{tunnel.name}</span>
                                                <Badge variant="outline" className="text-[11px] py-0">
                                                    {isPortal ? t("shared.portal") : t("shared.bridge")}
                                                </Badge>
                                            </div>
                                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
                                                <EndLabel name={portal?.name ?? tunnel.portal_node_name} code={portal?.country_code} external={tunnel.portal_node_id == null} />
                                                {tunnel.portal_inbound_tag && <span className="font-mono">· {tunnel.portal_inbound_tag}</span>}
                                                <span aria-hidden className="inline-block rtl:-scale-x-100">→</span>
                                                <EndLabel name={bridge?.name ?? tunnel.bridge_node_name} code={bridge?.country_code} external={tunnel.bridge_node_id == null} />
                                            </div>
                                            <p className="text-xs text-muted-foreground">
                                                {status.text}
                                                {isPortal && (
                                                    <> <Trans t={t} i18nKey="tunnelSection.routeTo" values={{ tag: tunnel.portal_tag }} components={{ tag: <span className="font-mono text-foreground/80" dir="ltr" /> }} /></>
                                                )}
                                            </p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-4 sm:justify-end ps-5 sm:ps-0">
                                        <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-muted-foreground" title={t("tunnelSection.trafficTitle")}>
                                            <span className="inline-flex items-center gap-1"><HiOutlineArrowDown className="w-3 h-3" />{formatBytes(tunnel.from_bridge)}</span>
                                            <span className="inline-flex items-center gap-1"><HiOutlineArrowUp className="w-3 h-3" />{formatBytes(tunnel.to_bridge)}</span>
                                        </div>
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <Button variant="ghost" size="icon-sm" aria-label={t("tunnelSection.actionsFor", { name: tunnel.name })} className="text-muted-foreground hover:text-foreground">
                                                    <HiOutlineDotsHorizontal className="w-4 h-4" />
                                                </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end">
                                                <DropdownMenuItem onClick={() => setDialog({ open: true, mode: tunnel.kind === "nodes" ? "nodes" : "external", tunnel })}>
                                                    <HiOutlineCog className="w-4 h-4 me-2" />
                                                    {t("shared.edit")}
                                                </DropdownMenuItem>
                                                {tunnel.kind !== "nodes" && (
                                                    <DropdownMenuItem onClick={() => setPeerId(tunnel.id)}>
                                                        <HiOutlineDocumentText className="w-4 h-4 me-2" />
                                                        {tunnel.kind === "external_bridge" ? t("tunnelSection.bridgeConfig") : t("tunnelSection.portalClient")}
                                                    </DropdownMenuItem>
                                                )}
                                                {tunnel.kind !== "external_portal" && (
                                                    <DropdownMenuItem onClick={() => handleRotate(tunnel)}>
                                                        <HiOutlineRefresh className="w-4 h-4 me-2" />
                                                        {t("tunnelSection.rotateId")}
                                                    </DropdownMenuItem>
                                                )}
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem onClick={() => handleDelete(tunnel)} className="text-red-500 focus:text-red-500">
                                                    <HiOutlineTrash className="w-4 h-4 me-2" />
                                                    {t("shared.delete")}
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                )}
            </div>

            <ReverseTunnelDialog
                open={dialog.open}
                onOpenChange={(open) => !open && setDialog((d) => ({ ...d, open: false }))}
                mode={dialog.mode}
                tunnel={dialog.tunnel}
                nodeId={nodeId}
                nodes={nodes}
                inbounds={inbounds}
                onCreated={(created) => created.kind !== "nodes" && setPeerId(created.id)}
            />
            <ReverseTunnelPeerDialog tunnelId={peerId} onClose={() => setPeerId(null)} />
        </div>
    )
}

function EndLabel({ name, code, external }: { name?: string; code?: string; external: boolean }) {
    const { t } = useTranslation("certificates")
    if (external) return <span className="italic">{t("tunnelSection.external")}</span>
    return (
        <span className="inline-flex items-center gap-1">
            {code && <CountryFlag code={code} className="h-3 w-4 rounded-[2px]" />}
            {name ?? t("tunnelSection.unknownNode")}
        </span>
    )
}

const STATUS_DOT = {
    good: "bg-emerald-500",
    bad: "bg-red-500",
    muted: "bg-muted-foreground/40",
} as const

// tunnelStatus says what the portal last saw of the bridge.
function tunnelStatus(t: ReverseTunnel, portal?: Node): { tone: keyof typeof STATUS_DOT; text: string } {
    if (t.kind === "external_portal") return { tone: "muted", text: i18n.t("certificates:tunnelSection.statusExternalPortal") }
    if (portal && !portal.is_online) return { tone: "muted", text: i18n.t("certificates:tunnelSection.statusPortalOffline") }
    const lasted = t.state_since
        ? i18n.t("certificates:tunnelSection.statusFor", { time: formatUptime(Math.max(0, Math.floor((Date.now() - new Date(t.state_since).getTime()) / 1000))) })
        : ""
    if (t.state === "connected") {
        return { tone: "good", text: i18n.t("certificates:tunnelSection.statusConnected", { lasted, from: t.bridge_ip ? i18n.t("certificates:tunnelSection.statusFrom", { ip: t.bridge_ip }) : "" }) }
    }
    if (t.state === "down") return { tone: "bad", text: i18n.t("certificates:tunnelSection.statusDown", { lasted }) }
    return { tone: "muted", text: i18n.t("certificates:tunnelSection.statusWaiting") }
}
