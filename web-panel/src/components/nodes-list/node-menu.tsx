import { Activity, Copy, Download, MoreVertical, ShieldOff, Terminal, Trash2, Wrench } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { Node } from "@/lib/types"
import { nodeAddress } from "@/lib/node-kind"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useNodesStore } from "@/store/nodes-store"
import type { NodeView } from "./facts"

export interface NodeActions {
    checkConnection: (node: Node) => void
    deploy: (node: Node) => void
    updateAgent: (node: Node) => void
    startMaintenance: (node: Node) => void
    endMaintenance: (node: Node) => void
    wipe: (node: Node) => void
    remove: (node: Node) => void
}

/** The ⋯ menu on a card or row; always visible, so touch can reach it. */
export function NodeMenu({ view, actions, className }: { view: NodeView; actions: NodeActions; className?: string }) {
    const { t } = useTranslation("nodes")
    const { node, status, local } = view
    // Only a server we install the agent on can be deployed to, wiped or deleted from here.
    const remote = !local
    const checking = useNodesStore((s) => s.checkingHealthId === node.id)
    const copyIP = async () => {
        if (await copyToClipboard(node.ip)) toast.success(t("menu.ipCopied"), { description: node.ip })
        else toast.error(t("menu.copyFailed"))
    }
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className={cn("size-8 shrink-0 text-muted-foreground hover:text-foreground", className)}
                    aria-label={t("menu.actionsFor", { name: node.name })}
                >
                    <MoreVertical className="size-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem className="gap-2" disabled={checking} onSelect={() => actions.checkConnection(node)}>
                    <Activity className="size-4" /> {checking ? t("menu.checking") : t("menu.checkConnection")}
                </DropdownMenuItem>
                {nodeAddress(node) === node.ip && (
                    <DropdownMenuItem className="gap-2" onSelect={copyIP}>
                        <Copy className="size-4" /> {t("menu.copyIp")}
                    </DropdownMenuItem>
                )}
                {remote && (status === "down" || status === "pending") && (
                    <DropdownMenuItem className="gap-2" onSelect={() => actions.deploy(node)}>
                        <Terminal className="size-4" /> {t("menu.deployAgent")}
                    </DropdownMenuItem>
                )}
                {remote && view.agentDue && node.is_online && (
                    <DropdownMenuItem className="gap-2" onSelect={() => actions.updateAgent(node)}>
                        <Download className="size-4" /> {t("menu.updateAgent")}
                    </DropdownMenuItem>
                )}
                {node.maintenance_mode ? (
                    <DropdownMenuItem className="gap-2" onSelect={() => actions.endMaintenance(node)}>
                        <Wrench className="size-4" /> {t("menu.endMaintenance")}
                    </DropdownMenuItem>
                ) : (
                    <DropdownMenuItem className="gap-2" onSelect={() => actions.startMaintenance(node)}>
                        <Wrench className="size-4" /> {t("menu.startMaintenance")}
                    </DropdownMenuItem>
                )}
                {remote && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => actions.wipe(node)} className="gap-2 text-warning-text focus:bg-warning-soft focus:text-warning-text">
                            <ShieldOff className="size-4 text-current" /> {t("menu.wipe")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => actions.remove(node)} className="gap-2 text-destructive-text focus:bg-destructive/10 focus:text-destructive-text">
                            <Trash2 className="size-4 text-current" /> {t("menu.delete")}
                        </DropdownMenuItem>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
