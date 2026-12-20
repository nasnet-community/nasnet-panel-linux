import { useState, useCallback, useEffect, useMemo, useRef, type MouseEvent } from "react"
import { useNavigate } from "react-router"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { ArrowLeftRight, Loader2, Plus, Server, ShieldAlert, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { DeployAgentDialog } from "@/components/deploy-agent-dialog"
import { UpdateAgentDialog } from "@/components/update-agent-dialog"
import { MigrationDialog } from "@/components/node/migration-dialog"
import { BulkNodeActionsBar } from "@/components/node/bulk-node-actions-bar"
import { WipeConfirmBody } from "@/components/node/wipe-confirm-body"
import { useEventsStatus } from "@/components/providers/events-provider"
import { FleetTiles } from "@/components/nodes-list/fleet-tiles"
import { NodesTable, NodeRowsPhone } from "@/components/nodes-list/nodes-table"
import { MaintenanceDialog } from "@/components/nodes-list/maintenance-dialog"
import type { NodeActions } from "@/components/nodes-list/node-menu"
import { buildView, DEFAULT_SORT, firstDir, orderViews, type NodeView, type Sort, type SortKey } from "@/components/nodes-list/facts"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { useLocalStorage } from "@/hooks/use-local-storage"
import { useNodes, useNodesStatsBulk, useNodesStatsHistoryBulk, useNodesDigest, useCreateNode, useDeleteNode, useCheckNodeHealth } from "@/lib/queries"
import { useAgentUpdates } from "@/lib/queries/use-bulk-agent-update"
import { queryKeys } from "@/lib/queries/keys"
import { wipeNode } from "@/lib/api/nuke"
import { setNodeMaintenance } from "@/lib/api/maintenance"
import { getApiBaseUrl } from "@/lib/config"
import { nodeSchema } from "@/lib/validations/node-schema"
import type { Node, NodeStats } from "@/lib/types"
import { cn } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useNodesStore } from "@/store/nodes-store"

/** Re-render on an interval so durations and "last reading" stay current. */
function useNow(intervalMs: number) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), intervalMs)
        return () => clearInterval(id)
    }, [intervalMs])
    return now
}

function Reconnecting({ className }: { className?: string }) {
    const { t } = useTranslation("nodes")
    return (
        <span role="status" className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-muted-foreground", className)}>
            <Loader2 className="size-3.5 animate-spin" aria-hidden /> {t("page.reconnecting")}
        </span>
    )
}

export default function NodesPage() {
    const { t, i18n } = useTranslation("nodes")
    const lang = i18n.resolvedLanguage
    const navigate = useNavigate()
    const queryClient = useQueryClient()
    const isMobile = useIsMobile()
    const now = useNow(15_000)

    // Live from the event stream; poll only while it's down.
    const live = useEventsStatus() === "connected"
    const everLive = useRef(false)
    if (live) everLive.current = true
    const reconnecting = !live && everLive.current

    // Edits the stream doesn't announce (maintenance, Xray stopped) still
    // arrive within a minute.
    const { data: nodes = [], isLoading } = useNodes(true, { poll: live ? 60_000 : 15_000 })
    const onlineIds = useMemo(() => nodes.filter((n) => n.is_online).map((n) => n.id), [nodes])
    const { data: bulkStats } = useNodesStatsBulk(onlineIds, onlineIds.length > 0, live ? 60_000 : 15_000)
    const { data: history } = useNodesStatsHistoryBulk(onlineIds, 15, onlineIds.length > 0)
    const { data: digests } = useNodesDigest(nodes.length > 0)
    const { data: agentDue } = useAgentUpdates(nodes.length > 0)

    const createNodeMutation = useCreateNode()
    const deleteNodeMutation = useDeleteNode()
    const checkHealthMutation = useCheckNodeHealth()

    const [sort, setSort] = useLocalStorage<Sort>("nodes:list-sort", DEFAULT_SORT)

    const views = useMemo(() => nodes.map((n) => {
        const key = String(n.id)
        // A node that just went down keeps the readings the browser already had.
        const reading = bulkStats?.[key]?.stats ?? queryClient.getQueryData<NodeStats>(queryKeys.nodeStats(n.id))
        return buildView(n, reading, digests?.[key], !!agentDue?.[key], now)
    }), [nodes, bulkStats, digests, agentDue, now, queryClient, lang])

    const shown = useMemo(() => orderViews(views, sort), [views, sort])

    const {
        addDialogOpen, openAddDialog, closeAddDialog,
        deployDialogOpen, openDeployDialog, closeDeployDialog,
        selectedDeployNodeId, setCheckingHealth,
        newNode, updateNewNode, resetNewNode,
        selectMode, selectedIds, lastSelectedId,
        startSelecting, stopSelecting, toggleSelected, selectRange, setSelected,
    } = useNodesStore()

    // Selection belongs to this visit; coming back starts fresh.
    useEffect(() => () => stopSelecting(), [stopSelecting])

    // Esc leaves select mode, unless a field or dialog has the key.
    useEffect(() => {
        if (!selectMode && selectedIds.size === 0) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape" || e.defaultPrevented) return
            const el = document.activeElement
            if (el && (el.closest("input, textarea, [role=dialog], [role=menu]"))) return
            stopSelecting()
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [selectMode, selectedIds, stopSelecting])

    const shownIds = useMemo(() => shown.map((v) => v.node.id), [shown])

    const onActivate = useCallback((v: NodeView, e: MouseEvent) => {
        const id = v.node.id
        // Phone select mode (long press): a tap picks. Shift-click picks a range.
        if (selectMode || e.shiftKey) {
            if (e.shiftKey && lastSelectedId != null) selectRange(lastSelectedId, id, shownIds)
            else toggleSelected(id)
            return
        }
        if (e.metaKey || e.ctrlKey || e.button === 1) {
            window.open(`${getApiBaseUrl()}/nodes/${id}`, "_blank", "noopener")
            return
        }
        navigate(`/nodes/${id}`)
    }, [selectMode, lastSelectedId, shownIds, selectRange, toggleSelected, navigate])

    const onToggle = useCallback((v: NodeView) => toggleSelected(v.node.id), [toggleSelected])
    const onLongPress = useCallback((v: NodeView) => {
        if (selectMode) toggleSelected(v.node.id)
        else startSelecting(v.node.id)
    }, [selectMode, toggleSelected, startSelecting])

    const onSort = (key: SortKey) => {
        setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: firstDir(key) }))
    }

    const confirm = useConfirm()
    const [migrationNode, setMigrationNode] = useState<Node | null>(null)
    const [deleteConflictNode, setDeleteConflictNode] = useState<Node | null>(null)
    const [maintenanceNode, setMaintenanceNode] = useState<Node | null>(null)
    const [maintenancePending, setMaintenancePending] = useState(false)
    const [agentNode, setAgentNode] = useState<Node | null>(null)

    // ── Wipe ──────────────────────────────────────────────────────────
    // The ref is read by the onConfirm closure to get the latest checkbox value.
    // WipeConfirmBody owns the visual state; it writes back here via onAlsoRemoveChange.
    const alsoRemoveHubRecordRef = useRef(false)

    const handleWipeNode = useCallback(async (node: Node) => {
        alsoRemoveHubRecordRef.current = false
        await confirm({
            variant: "warning",
            title: t("page.wipe.title"),
            typeToConfirm: node.name,
            confirmLabel: t("page.wipe.confirm"),
            cancelLabel: t("page.cancel"),
            description: (
                <WipeConfirmBody
                    nodeName={node.name}
                    onAlsoRemoveChange={(v) => { alsoRemoveHubRecordRef.current = v }}
                />
            ),
            onConfirm: async () => {
                const alsoRemove = alsoRemoveHubRecordRef.current
                const result = await wipeNode(node.id, { alsoRemoveHubRecord: alsoRemove })
                if (result.error) {
                    toast.error(t("page.wipe.error", { error: result.error }), { duration: 8000 })
                    throw new Error(result.error)
                }
                if (alsoRemove) {
                    toast.success(t("page.wipe.removed", { name: node.name }))
                    queryClient.invalidateQueries({ queryKey: queryKeys.nodeList() })
                } else {
                    toast.success(t("page.wipe.done", { name: node.name }))
                }
            },
        })
    }, [confirm, queryClient, t])

    const handleCheckHealth = useCallback((nodeId: number) => {
        setCheckingHealth(nodeId)
        checkHealthMutation.mutate(nodeId, { onSettled: () => setCheckingHealth(null) })
    }, [checkHealthMutation, setCheckingHealth])

    const handleDeleteNode = useCallback(async (node: Node) => {
        const confirmed = await confirm({
            title: t("page.delete.title"),
            description: t("page.delete.description", { name: node.name }),
            confirmLabel: t("page.delete.confirm"),
            variant: "destructive",
        })
        if (!confirmed) return
        deleteNodeMutation.mutate({ id: node.id }, {
            onError: (error: unknown) => {
                if ((error as { code?: string })?.code === "NODE_HAS_CHILDREN") setDeleteConflictNode(node)
            },
        })
    }, [confirm, deleteNodeMutation, t])

    const setMaintenance = useCallback(async (node: Node, enabled: boolean, message: string) => {
        setMaintenancePending(true)
        try {
            const r = await setNodeMaintenance(node.id, { enabled, message })
            if (!r.success) {
                toast.error(r.error || t("page.maintenance.failed"))
                return
            }
            toast.success(enabled ? t("page.maintenance.started", { name: node.name }) : t("page.maintenance.ended", { name: node.name }))
            setMaintenanceNode(null)
            queryClient.invalidateQueries({ queryKey: queryKeys.nodes })
            queryClient.invalidateQueries({ queryKey: ["maintenance"] })
        } catch (e) {
            toast.error(t("page.maintenance.failedWith", { error: (e as Error).message }))
        } finally {
            setMaintenancePending(false)
        }
    }, [queryClient, t])

    const actions: NodeActions = useMemo(() => ({
        checkConnection: (n) => handleCheckHealth(n.id),
        deploy: (n) => openDeployDialog(n.id),
        updateAgent: (n) => setAgentNode(n),
        startMaintenance: (n) => setMaintenanceNode(n),
        endMaintenance: (n) => void setMaintenance(n, false, ""),
        wipe: (n) => void handleWipeNode(n),
        remove: (n) => void handleDeleteNode(n),
    }), [handleCheckHealth, openDeployDialog, setMaintenance, handleWipeNode, handleDeleteNode])

    const handleForceDelete = () => {
        if (!deleteConflictNode) return
        deleteNodeMutation.mutate({ id: deleteConflictNode.id, force: true }, {
            onSuccess: () => setDeleteConflictNode(null),
        })
    }

    const handleMigrate = () => {
        if (!deleteConflictNode) return
        setMigrationNode(deleteConflictNode)
        setDeleteConflictNode(null)
    }

    const handleAddNode = () => {
        const result = nodeSchema.safeParse(newNode)
        if (!result.success) {
            toast.error(result.error.issues[0].message)
            return
        }
        createNodeMutation.mutate({
            name: newNode.name,
            ip: newNode.ip,
            api_port: parseInt(newNode.api_port),
            country_code: newNode.country,
            datacenter: newNode.datacenter,
            agent_port: parseInt(newNode.agent_port),
            connect_mode: newNode.connect_mode,
        }, {
            // Straight on to the deploy step for the node just added.
            onSuccess: (created) => { closeAddDialog(); resetNewNode(); if (created?.id) openDeployDialog(created.id) },
        })
    }

    const empty = !isLoading && nodes.length === 0
    const selectedSet: ReadonlySet<number> = selectedIds

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            <h1 className="sr-only">{t("page.title")}</h1>

            {/* Phone header */}
            <div className="flex items-center justify-end gap-2 px-4 py-2 md:hidden">
                <div className="flex items-center gap-0.5">
                    <Button variant="ghost" size="icon" className="size-10" onClick={openAddDialog} aria-label={t("page.addNode")}>
                        <Plus className="size-[18px]" />
                    </Button>
                </div>
            </div>

            {empty ? (
                <div className="grid justify-items-center gap-3 rounded-2xl border border-dashed px-6 py-16 text-center">
                    <Server className="size-9 text-muted-foreground/60" aria-hidden />
                    <h2 className="text-base font-semibold">{t("page.empty.title")}</h2>
                    <p className="max-w-[42ch] text-sm text-muted-foreground">
                        {t("page.empty.body")}
                    </p>
                    <Button variant="success" onClick={openAddDialog}><Plus className="size-4" />{t("page.addNode")}</Button>
                </div>
            ) : (
                <>
                    <FleetTiles views={views} history={history} now={now} compact={isMobile} loading={isLoading} />

                    <Card className="mb-24 md:mb-20">
                        <CardHeader>
                            <CardTitle>{t("page.title")}</CardTitle>
                            <CardDescription className="flex items-center gap-3">
                                {t("page.count", { count: nodes.length })}
                                {reconnecting && <Reconnecting />}
                            </CardDescription>
                            <CardAction className="hidden md:flex">
                                <Button variant="success" onClick={openAddDialog}>
                                    <Plus className="size-4" />
                                    {t("page.addNode")}
                                </Button>
                            </CardAction>
                        </CardHeader>
                        <CardContent>
                            <BulkNodeActionsBar />
                            {isMobile ? (
                                <NodeRowsPhone
                                    views={shown}
                                    now={now}
                                    selectMode={selectMode}
                                    selected={selectedSet}
                                    onActivate={onActivate}
                                    onToggle={onToggle}
                                    onLongPress={onLongPress}
                                />
                            ) : (
                                <NodesTable
                                    views={shown}
                                    now={now}
                                    loading={isLoading}
                                    sort={sort}
                                    onSort={onSort}
                                    actions={actions}
                                    selectMode
                                    selected={selectedSet}
                                    onToggle={onToggle}
                                    onToggleAll={(all) => (all ? setSelected(shownIds) : setSelected([]))}
                                    onActivate={onActivate}
                                />
                            )}
                        </CardContent>
                    </Card>
                </>
            )}

            {/* Add Node Dialog */}
            <Dialog open={addDialogOpen} onOpenChange={(open) => (open ? openAddDialog() : closeAddDialog())}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("page.addNode")}</DialogTitle>
                        <DialogDescription>{t("page.add.description")}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-4">
                        <div className="space-y-2">
                            <Label htmlFor="name">{t("page.add.name")}</Label>
                            <Input id="name" placeholder={t("page.add.namePlaceholder")} value={newNode.name} onChange={(e) => updateNewNode({ name: e.target.value })} />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="ip">{t("page.add.address")}</Label>
                            <Input id="ip" className="font-mono" placeholder="203.0.113.24" value={newNode.ip} onChange={(e) => updateNewNode({ ip: e.target.value })} />
                        </div>
                        <fieldset className="space-y-2">
                            <legend className="text-sm font-medium">{t("page.add.connectMode")}</legend>
                            {([
                                { value: "direct", label: t("page.add.direct"), hint: t("page.add.directHint") },
                                { value: "reverse", label: t("page.add.reverse"), hint: t("page.add.reverseHint") },
                            ] as const).map((m) => (
                                <label
                                    key={m.value}
                                    className={cn(
                                        "flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors",
                                        newNode.connect_mode === m.value ? "border-primary ring-2 ring-primary/15" : "hover:bg-muted/40",
                                    )}
                                >
                                    <input
                                        type="radio"
                                        name="connect_mode"
                                        value={m.value}
                                        checked={newNode.connect_mode === m.value}
                                        onChange={() => updateNewNode({ connect_mode: m.value })}
                                        className="mt-0.5 accent-primary"
                                    />
                                    <span className="space-y-0.5">
                                        <span className="block text-sm font-medium">{m.label}</span>
                                        <span className="block text-xs text-muted-foreground">{m.hint}</span>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                        <div className="space-y-2">
                            <Label htmlFor="agent_port">{t("page.add.agentPort")}</Label>
                            <Input id="agent_port" type="number" className="w-32 font-mono" placeholder="9090" value={newNode.agent_port} onChange={(e) => updateNewNode({ agent_port: e.target.value })} />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={closeAddDialog}>{t("page.cancel")}</Button>
                        <Button onClick={handleAddNode} disabled={createNodeMutation.isPending}>
                            {createNodeMutation.isPending ? t("page.add.adding") : t("page.add.submit")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <DeployAgentDialog
                nodeId={selectedDeployNodeId}
                open={deployDialogOpen}
                onOpenChange={(open) => open ? undefined : closeDeployDialog()}
            />

            <MaintenanceDialog
                node={maintenanceNode}
                pending={maintenancePending}
                onConfirm={(message) => maintenanceNode && void setMaintenance(maintenanceNode, true, message)}
                onOpenChange={(open) => !open && setMaintenanceNode(null)}
            />

            {agentNode && (
                <UpdateAgentDialog
                    nodeId={agentNode.id}
                    nodeName={agentNode.name}
                    currentVersion={bulkStats?.[String(agentNode.id)]?.stats?.agent_version || agentNode.agent_version}
                    open={!!agentNode}
                    onOpenChange={(open) => !open && setAgentNode(null)}
                    onSuccess={() => queryClient.invalidateQueries({ queryKey: queryKeys.nodes })}
                />
            )}

            {/* Delete Conflict Dialog */}
            <Dialog open={!!deleteConflictNode} onOpenChange={(open) => !open && setDeleteConflictNode(null)}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader className="text-start">
                        <DialogTitle className="flex items-center gap-2 pe-6">
                            <ShieldAlert aria-hidden="true" className="h-5 w-5 shrink-0 text-destructive" />
                            {t("page.conflict.title")}
                        </DialogTitle>
                        <DialogDescription>
                            {t("page.conflict.description")}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5">
                        <Server aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium" title={deleteConflictNode?.name}>{deleteConflictNode?.name}</p>
                            <p className="truncate font-mono text-xs text-muted-foreground">{deleteConflictNode?.ip}</p>
                        </div>
                        <Badge variant="outline" className="shrink-0 text-[11px] font-medium text-muted-foreground">{t("page.conflict.activeAccounts")}</Badge>
                    </div>

                    <div className="flex items-start gap-3 py-1">
                        <ArrowLeftRight aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div className="space-y-1">
                            <p className="text-sm font-medium">{t("page.conflict.migrateFirst")}</p>
                            <p className="text-sm leading-relaxed text-muted-foreground">
                                {t("page.conflict.migrateHint")}
                            </p>
                        </div>
                    </div>

                    <DialogFooter className="gap-2 border-t border-border/40 pt-4 sm:justify-between sm:space-x-0">
                        <Button variant="ghost" onClick={handleForceDelete} disabled={deleteNodeMutation.isPending} className="text-destructive hover:bg-destructive/10 hover:text-destructive">
                            {deleteNodeMutation.isPending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Trash2 aria-hidden="true" className="h-4 w-4" />}
                            {deleteNodeMutation.isPending ? t("page.conflict.deleting") : t("page.conflict.forceDelete")}
                        </Button>
                        <div className="flex flex-col-reverse gap-2 sm:flex-row">
                            <Button variant="outline" onClick={() => setDeleteConflictNode(null)} disabled={deleteNodeMutation.isPending}>{t("page.conflict.keep")}</Button>
                            <Button onClick={handleMigrate} disabled={deleteNodeMutation.isPending}>
                                <ArrowLeftRight aria-hidden="true" className="h-4 w-4" />
                                {t("page.conflict.migrate")}
                            </Button>
                        </div>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <MigrationDialog
                sourceNode={migrationNode}
                open={!!migrationNode}
                onOpenChange={(open) => !open && setMigrationNode(null)}
                onSuccess={() => { toast.success(t("page.migrated")); setMigrationNode(null) }}
            />

        </div>
    )
}
