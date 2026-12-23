import { useCallback, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { HiOutlineRefresh } from "react-icons/hi"
import { RotateCw, Upload, X as XIcon, Cpu, Download } from "lucide-react"
import { useConfirm } from "@/components/ui/confirm-dialog"
import {
    useBulkRestartNodes,
    useBulkPushNodeConfig,
    useBulkCheckNodeHealth,
    useNodes,
} from "@/lib/queries"
import { isLocalNode } from "@/lib/node-kind"
import { useNodesStore } from "@/store/nodes-store"
import { BulkXrayVersionDialog } from "@/components/node/bulk-xray-version-dialog"
import { BulkAgentUpdateDialog } from "@/components/node/bulk-agent-update-dialog"
import { useAgentUpdates } from "@/lib/queries/use-bulk-agent-update"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

// BulkNodeActionsBar opens above the Nodes list once a node is picked.
// It reads selection from the Zustand store directly so the parent page
// doesn't need to re-render when the selection changes.
export function BulkNodeActionsBar() {
    const { t } = useTranslation("node")
    const selectMode = useNodesStore((s) => s.selectMode)
    const selectedIds = useNodesStore((s) => s.selectedIds)
    const clearSelection = useNodesStore((s) => s.stopSelecting)
    const confirm = useConfirm()

    const restartMut = useBulkRestartNodes()
    const pushMut = useBulkPushNodeConfig()
    const healthMut = useBulkCheckNodeHealth()
    const [xrayDialogOpen, setXrayDialogOpen] = useState(false)
    const [agentTargets, setAgentTargets] = useState<number[] | null>(null)

    const count = selectedIds.size
    const anyPending = count === 0 || restartMut.isPending || pushMut.isPending || healthMut.isPending || agentTargets !== null

    const ids = useCallback(() => Array.from(selectedIds), [selectedIds])
    // The built-in node updates with the panel; restarting it drops LAN clients.
    const { data: nodes } = useNodes(count > 0)
    const localId = nodes?.find(isLocalNode)?.id
    const includesLocal = localId !== undefined && selectedIds.has(localId)
    const xrayDisabled = anyPending || count === 0
    // only nodes the panel ships a different agent for; the rest have nothing to take
    const { data: agentDue } = useAgentUpdates(count > 0)
    const remoteIds = useCallback(() => ids().filter((id) => id !== localId), [ids, localId])
    const agentIds = useCallback(() => remoteIds().filter((id) => agentDue?.[String(id)]), [remoteIds, agentDue])
    const agentDisabled = anyPending || agentIds().length === 0
    const agentTitle = count === 0 ? undefined
        : includesLocal && count === 1 ? t("bulkBar.builtIn")
        : remoteIds().length > 0 && agentIds().length === 0 ? (agentDue ? t("agentUpdate.current") : t("bulkBar.checkingUpdates"))
        : undefined

    const onRestart = useCallback(async () => {
        const ok = await confirm({
            title: t("bulkBar.restartTitle"),
            description: `${t("bulkBar.restartDescription", { count })}${includesLocal ? t("bulkBar.lanDrop") : ""}`,
            confirmLabel: t("xrayInfo.restart"),
            variant: "warning",
        })
        if (!ok) return
        restartMut.mutate(ids(), { onSuccess: () => clearSelection() })
    }, [confirm, count, restartMut, ids, clearSelection, includesLocal, t])

    const onPush = useCallback(async () => {
        const ok = await confirm({
            title: t("bulkBar.pushTitle"),
            description: t("bulkBar.pushDescription", { count }),
            confirmLabel: t("bulkBar.push"),
        })
        if (!ok) return
        pushMut.mutate(ids(), { onSuccess: () => clearSelection() })
    }, [confirm, count, pushMut, ids, clearSelection, t])

    const onHealth = useCallback(() => {
        healthMut.mutate(ids())
    }, [healthMut, ids])

    const open = count > 0 || selectMode

    return (
        <>
            {/* Stays mounted so it can slide open and shut; the rows below move with it. */}
            <div
                className={cn("grid transition-[grid-template-rows,opacity,margin] duration-300 ease-out", open ? "mb-4 grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0")}
                aria-hidden={!open}
                inert={!open}
            >
            <div className="min-h-0 overflow-hidden">
                {/* Desktop */}
                <div className={cn("hidden flex-wrap items-center gap-2 rounded-md border bg-surface-alt px-3 py-2 transition-transform duration-300 md:flex", open ? "translate-y-0" : "-translate-y-2")}>
                    <Badge variant="secondary" className="px-3 text-sm tabular-nums">
                        {count ? t("bulkBar.selected", { count }) : t("bulkBar.pick")}
                    </Badge>
                    <div className="mx-1 h-6 w-px bg-border" />
                    <Button variant="outline" size="sm" onClick={onHealth} disabled={anyPending}>
                        <HiOutlineRefresh className={healthMut.isPending ? "w-3.5 h-3.5 me-1.5 animate-spin" : "w-3.5 h-3.5 me-1.5"} />
                        {t("bulkBar.checkConnection")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={onPush} disabled={xrayDisabled}>
                        <Upload className={pushMut.isPending ? "w-3.5 h-3.5 me-1.5 animate-pulse" : "w-3.5 h-3.5 me-1.5"} />
                        {t("xrayInfo.pushConfig")}
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setXrayDialogOpen(true)}
                        disabled={xrayDisabled}
                        className="border-info/30 text-info-text hover:border-info hover:bg-info-soft"
                    >
                        <Cpu className="w-3.5 h-3.5 me-1.5" />
                        {t("bulkBar.updateXray")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setAgentTargets(agentIds())} disabled={agentDisabled} title={agentTitle}>
                        <Download className="w-3.5 h-3.5 me-1.5" />
                        {t("headerActions.updateAgent")}
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={onRestart}
                        disabled={xrayDisabled}
                        className="border-warning/30 text-warning-text hover:border-warning hover:bg-warning-soft"
                    >
                        <RotateCw className={restartMut.isPending ? "w-3.5 h-3.5 me-1.5 animate-spin" : "w-3.5 h-3.5 me-1.5"} />
                        {t("xrayInfo.restartXray")}
                    </Button>
                    <Button variant="ghost" size="sm" className="ms-auto" onClick={clearSelection} disabled={anyPending}>
                        <XIcon className="w-3.5 h-3.5 me-1.5" />
                        {t("bulkBar.clear")}
                    </Button>
                </div>

                {/* Mobile */}
                <div className="flex md:hidden flex-wrap items-center gap-1.5 rounded-md border bg-surface-alt px-3 py-2">
                    <Badge variant="secondary" className="px-2 text-xs tabular-nums">
                        {count}
                    </Badge>
                    <div className="h-5 w-px bg-border" />
                    <Button variant="outline" size="icon" className="h-8 w-8" onClick={onHealth} disabled={anyPending} aria-label={t("bulkBar.checkConnection")}>
                        <HiOutlineRefresh className={healthMut.isPending ? "w-3.5 h-3.5 animate-spin" : "w-3.5 h-3.5"} />
                    </Button>
                    <Button variant="outline" size="icon" className="h-8 w-8" onClick={onPush} disabled={xrayDisabled} aria-label={t("xrayInfo.pushConfig")}>
                        <Upload className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8 border-info/30 text-info-text"
                        onClick={() => setXrayDialogOpen(true)}
                        disabled={xrayDisabled}
                        aria-label={t("bulkBar.updateXrayVersion")}
                    >
                        <Cpu className="w-3.5 h-3.5" />
                    </Button>
                    <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => setAgentTargets(agentIds())} disabled={agentDisabled} title={agentTitle} aria-label={t("bulkBar.updateAgents")}>
                        <Download className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8 border-warning/30 text-warning-text"
                        onClick={onRestart}
                        disabled={xrayDisabled}
                        aria-label={t("xrayInfo.restartXray")}
                    >
                        <RotateCw className="w-3.5 h-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" className="ms-auto h-8 w-8" onClick={clearSelection} disabled={anyPending} aria-label={t("bulkBar.clearSelection")}>
                        <XIcon className="w-3.5 h-3.5" />
                    </Button>
                </div>
            </div>
            </div>

            {agentTargets !== null && (
                <BulkAgentUpdateDialog selectedIds={agentTargets} onClose={() => setAgentTargets(null)} />
            )}

            <BulkXrayVersionDialog
                open={xrayDialogOpen}
                onOpenChange={setXrayDialogOpen}
                selectedIds={ids()}
            />
        </>
    )
}
