import { useEffect, useState, useCallback, useLayoutEffect, useRef } from "react"
import { useNavigate, useParams, useSearchParams, useLocation } from "react-router"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nasnet-community/ui"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import {
    HiOutlineArrowLeft,
    HiOutlineChartBar,
    HiOutlineCog,
    HiOutlineTerminal,
    HiOutlineGlobeAlt,
} from "react-icons/hi"
import { getNode } from "@/lib/api/nodes"
import { Cable, Satellite } from "lucide-react"
import { useNodeStats, queryKeys } from "@/lib/queries"
import { useEventsStatus } from "@/components/providers/events-provider"
import { useQueryClient } from "@tanstack/react-query"
import type { Node } from "@/lib/types"
import { cn } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"

// Import modular components
import { NodeOverview } from "@/components/node/node-overview"
import { NodeNetworkConfig } from "@/components/node/node-network-config"
import { NodeCoresTab } from "@/components/node/node-cores-tab"
import { NodeSettings } from "@/components/node/node-settings"
import { NodeLogs } from "@/components/node/node-logs"
import { NodeAccessLogs } from "@/components/node/node-access-logs"
import { NodeTerminal } from "@/components/node/node-terminal"
import { CopyableText } from "@/components/ui/copyable-text"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { AccountDetailsSheet } from "@/components/accounts/account-details-sheet"
import { StarlinkDashboard } from "@/components/node/starlink/starlink-dashboard"
import { LocalNodeBadge } from "@/components/node/local-node-badge"
import { UpdateAgentDialog } from "@/components/update-agent-dialog"
import { NodeHeaderActions } from "@/components/node/node-header-actions"
import { isLocalNode, nodeAddress } from "@/lib/node-kind"

const nodeTabs = [
    { value: "overview", key: "overview", icon: HiOutlineChartBar },
    { value: "network", key: "network", icon: HiOutlineGlobeAlt },
    { value: "tunnels", key: "tunnels", icon: Cable },
    { value: "starlink", key: "starlink", icon: Satellite },
    { value: "settings", key: "settings", icon: HiOutlineCog },
    { value: "access-logs", key: "accessLogs", icon: HiOutlineGlobeAlt },
    { value: "logs", key: "logs", icon: HiOutlineTerminal },
    { value: "terminal", key: "terminal", icon: HiOutlineTerminal },
] as const

export default function NodeDetailPage() {
    const { t } = useTranslation("node")
    const params = useParams()
    const navigate = useNavigate()
    const [searchParams] = useSearchParams()
    const { pathname } = useLocation()
    const queryClient = useQueryClient()
    const nodeId = Number(params.id)

    const [node, setNode] = useState<Node | null>(null)
    const requestGenerationRef = useRef(0)

    const [settingsDirty, setSettingsDirty] = useState(false)
    const [pendingSettingsNavigation, setPendingSettingsNavigation] = useState<string | null>(null)
    const navigateFromNode = (destination: string) => {
        if (settingsDirty) setPendingSettingsNavigation(destination)
        else navigate(destination)
    }

    // Tab state from URL
    const rawTab = searchParams.get("tab") || "overview"
    const resolvedTab = rawTab === "users" || rawTab === "accounts" ? "network" : rawTab
    // A deep link to a tab this node doesn't show (Starlink with monitoring
    // off, the stealth-hidden ones) lands on Overview instead of an error.
    const hiddenTab = (node?.is_stealth && ["access-logs", "terminal"].includes(resolvedTab))
        || (resolvedTab === "starlink" && !!node && !(node.starlink_settings?.enabled && !node.is_stealth))
    const activeTab = hiddenTab ? "overview" : resolvedTab
    useEffect(() => {
        if (rawTab !== "users" && rawTab !== "accounts") return
        const next = new URLSearchParams(searchParams)
        next.set("tab", "network")
        navigate(`${pathname}?${next.toString()}`, { replace: true })
    }, [rawTab, searchParams, pathname, navigate])
    const [isLoading, setIsLoading] = useState(true)

    const isTerminalWorkspace = activeTab === "terminal"
    const [initializedTerminalNodeId, setInitializedTerminalNodeId] = useState<number | null>(null)
    const workspaceRef = useRef<HTMLDivElement>(null)
    const tabsListRef = useRef<HTMLDivElement>(null)
    const terminalPanelRef = useRef<HTMLDivElement>(null)

    // Visit creates one shell; other sections hide it until the node workspace is left.
    useEffect(() => {
        setInitializedTerminalNodeId(null)
    }, [nodeId])

    useEffect(() => {
        if (isTerminalWorkspace && node?.id === nodeId) {
            setInitializedTerminalNodeId(nodeId)
        }
    }, [isTerminalWorkspace, node?.id, nodeId])

    useLayoutEffect(() => {
        const tabList = tabsListRef.current
        if (!tabList) return
        const revealActiveTab = () => {
            const selectedTab = tabList.querySelector<HTMLElement>('[data-state="active"]')
            if (!selectedTab) return
            const listBounds = tabList.getBoundingClientRect()
            const tabBounds = selectedTab.getBoundingClientRect()
            if (tabBounds.left < listBounds.left) tabList.scrollLeft -= listBounds.left - tabBounds.left
            if (tabBounds.right > listBounds.right) tabList.scrollLeft += tabBounds.right - listBounds.right
        }
        revealActiveTab()
        const observer = new ResizeObserver(revealActiveTab)
        observer.observe(tabList)
        return () => observer.disconnect()
    }, [activeTab, node?.id])

    useLayoutEffect(() => {
        const panel = terminalPanelRef.current
        const workspace = workspaceRef.current
        if (!isTerminalWorkspace || !panel || !workspace) return
        const viewport = window.visualViewport
        const measure = () => {
            const viewportBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight
            const bottomGutter = 24
            const availableHeight = Math.max(160, viewportBottom - panel.getBoundingClientRect().top - bottomGutter)
            panel.style.setProperty("--terminal-workspace-height", `calc(${availableHeight}px - env(safe-area-inset-bottom, 0px))`)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(workspace)
        window.addEventListener("resize", measure)
        viewport?.addEventListener("resize", measure)
        viewport?.addEventListener("scroll", measure)
        return () => {
            observer.disconnect()
            window.removeEventListener("resize", measure)
            viewport?.removeEventListener("resize", measure)
            viewport?.removeEventListener("scroll", measure)
        }
    }, [isTerminalWorkspace, node?.id, nodeId])

    const [updateAgentOpen, setUpdateAgentOpen] = useState(false)

    const handleTabChange = (value: string) => {
        const params = new URLSearchParams(searchParams)
        params.set("tab", value)
        navigateFromNode(`${pathname}?${params.toString()}`)
    }

    // The stats sweep's latest reading; SSE patches it, the poll backs it up.
    // Enabled while offline too, so the last reading stays on screen.
    const sseConnected = useEventsStatus() === "connected"
    const { data: stats, isFetching: isStatsFetching } = useNodeStats(nodeId, !!node, sseConnected)

    const loadData = useCallback(async () => {
        // A late answer for the node we just left must not replace this one.
        const generation = ++requestGenerationRef.current
        try {
            const nodeRes = await getNode(nodeId)
            if (generation !== requestGenerationRef.current) return
            if (nodeRes.success && nodeRes.data) {
                setNode(nodeRes.data)
            } else {
                toast.error(i18n.t("node:page.loadFailed"))
            }
        } catch {
            if (generation === requestGenerationRef.current) toast.error(i18n.t("node:page.loadFailed"))
        } finally {
            if (generation === requestGenerationRef.current) setIsLoading(false)
        }
    }, [nodeId])

    useEffect(() => {
        setIsLoading(true)
        loadData()
        return () => { requestGenerationRef.current += 1 }
    }, [loadData])

    const handleRefresh = useCallback(() => {
        loadData()
        queryClient.invalidateQueries({ queryKey: queryKeys.nodeStats(nodeId) })
        queryClient.invalidateQueries({ queryKey: queryKeys.nodeStatsHistory(nodeId) })
    }, [loadData, queryClient, nodeId])

    if (isLoading && (!node || node.id !== nodeId)) {
        return (
            <div className="space-y-6 animate-in fade-in duration-500">
                <div className="flex items-center gap-4">
                    <Skeleton className="h-10 w-10" />
                    <Skeleton className="h-8 w-48" />
                </div>
                <Skeleton className="h-[180px] w-full" />
                <Skeleton className="h-[400px] w-full" />
            </div>
        )
    }

    if (!node || node.id !== nodeId) {
        return (
            <div className="flex flex-col items-center justify-center py-12">
                <p className="text-muted-foreground mb-4">{t("page.notFound")}</p>
                <Button variant="outline" onClick={() => navigateFromNode("/nodes")}>
                    <HiOutlineArrowLeft className="w-4 h-4 me-2 rtl:rotate-180" />
                    {t("page.backToNodes")}
                </Button>
            </div>
        )
    }

    const local = isLocalNode(node)

    return (
        <div ref={workspaceRef} className={cn("min-w-0 animate-in fade-in duration-300", !isTerminalWorkspace && "pb-20")}>
            {/* Top Header / Breadcrumbs */}
            <div className={cn("flex flex-col md:flex-row md:items-center justify-between gap-4", isTerminalWorkspace ? "mb-4" : "mb-6 md:mb-8")}>
                <div className="flex min-w-0 items-center gap-3">
                    <Button variant="ghost" size="icon" onClick={() => navigateFromNode("/nodes")} className="text-muted-foreground hover:text-foreground" aria-label={t("page.backToNodesAria")}>
                        <HiOutlineArrowLeft className="w-5 h-5 rtl:rotate-180" />
                    </Button>
                    <div className="h-8 w-px bg-border hidden md:block" />
                    <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                        <span className="min-w-0 font-semibold text-foreground flex items-center gap-2">
                            <h1 className="truncate text-lg font-bold">{node.name}</h1>
                            {local && <LocalNodeBadge />}
                            <Badge
                                variant={node.is_online ? "success" : "danger"}
                                className="shrink-0 px-1.5 py-0 text-[12px] uppercase font-bold tracking-wider"
                            >
                                {node.is_online ? t("page.online") : t("page.offline")}
                            </Badge>
                        </span>
                        <span className="hidden shrink-0 sm:inline" dir="ltr">
                            {local && nodeAddress(node) !== node.ip
                                ? <span className="text-xs">{nodeAddress(node)}</span>
                                : <CopyableText text={node.ip} className="font-mono text-xs" />}
                        </span>
                    </div>
                </div>

                <div className="flex items-center gap-2 self-end md:self-auto">
                    <NodeHeaderActions
                        node={node}
                        stats={stats}
                        hideButtons={isTerminalWorkspace}
                        onRefresh={handleRefresh}
                        onUpdateAgent={() => setUpdateAgentOpen(true)}
                    />
                </div>
            </div>

            <Tabs
                value={activeTab}
                onValueChange={handleTabChange}
                activationMode="manual"
                className="min-w-0"
            >
                <div className="min-w-0">
                    <TabsList
                        ref={tabsListRef}
                        aria-label={t("page.sections")}
                    >
                        {nodeTabs.filter(tab => {
                            if (tab.value === "starlink") return node.starlink_settings?.enabled && !node.is_stealth
                            if (tab.value === "access-logs" || tab.value === "terminal") return !node.is_stealth
                            return true
                        }).map(tab => (
                            <TabsTrigger
                                key={tab.value}
                                value={tab.value}
                                title={t(`page.tabs.${tab.key}.description`)}
                            >
                                <tab.icon />
                                {t(`page.tabs.${tab.key}.label`)}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </div>

                {/* Main Content Area — only the active tab's component is mounted */}
                <main className="min-w-0">
                    <TabsContent value="overview" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {activeTab === "overview" && (
                            <NodeOverview
                                node={node}
                                stats={stats}
                                isLoadingStats={isStatsFetching}
                                onNavigateTab={handleTabChange}
                            />
                        )}
                    </TabsContent>

                    <TabsContent value="network" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {activeTab === "network" && (
                            <NodeNetworkConfig
                                nodeId={nodeId}
                                onRefresh={loadData}
                                isOnline={node?.is_online || false}
                            />
                        )}
                    </TabsContent>

                    <TabsContent value="tunnels" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {activeTab === "tunnels" && <NodeCoresTab nodeId={nodeId} node={node} />}
                    </TabsContent>

                    <TabsContent value="starlink" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {activeTab === "starlink" && (
                            <StarlinkDashboard nodeId={nodeId} nodeName={node.name} isOnline={node.is_online} />
                        )}
                    </TabsContent>

                    <TabsContent value="settings" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {activeTab === "settings" && (
                            <NodeSettings
                                node={node}
                                onRefresh={loadData}
                                onDirtyChange={setSettingsDirty}
                            />
                        )}
                    </TabsContent>

                    {!node?.is_stealth && (
                        <TabsContent value="access-logs" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                            {activeTab === "access-logs" && (
                                <NodeAccessLogs nodeId={nodeId} isOnline={node?.is_online || false} />
                            )}
                        </TabsContent>
                    )}

                    <TabsContent value="logs" className="mt-0 space-y-6 focus-visible:outline-none animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {activeTab === "logs" && (
                            <NodeLogs nodeId={node.id} isOnline={node?.is_online || false} />
                        )}
                    </TabsContent>

                    {!node.is_stealth && (isTerminalWorkspace || initializedTerminalNodeId === nodeId) && (
                        <TabsContent
                            ref={terminalPanelRef}
                            value="terminal"
                            forceMount
                            hidden={!isTerminalWorkspace}
                            inert={!isTerminalWorkspace}
                            aria-hidden={!isTerminalWorkspace}
                            tabIndex={isTerminalWorkspace ? 0 : -1}
                            className="mt-0 min-h-0 h-[var(--terminal-workspace-height,calc(100dvh-15rem))] data-[state=inactive]:hidden"
                        >
                            <ErrorBoundary>
                                <NodeTerminal
                                    key={node.id}
                                    nodeId={node.id}
                                    nodeName={node.name}
                                    nodeAddress={node.ip}
                                    isOnline={node.is_online}
                                    isActive={isTerminalWorkspace}
                                />
                            </ErrorBoundary>
                        </TabsContent>
                    )}
                </main>
            </Tabs>
            <Dialog open={pendingSettingsNavigation !== null} onOpenChange={(open) => { if (!open) setPendingSettingsNavigation(null) }}>
                <DialogContent>
                    <DialogHeader><DialogTitle>{t("page.unsaved.title")}</DialogTitle><DialogDescription>{t("page.unsaved.description")}</DialogDescription></DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setPendingSettingsNavigation(null)}>{t("page.unsaved.keep")}</Button>
                        <Button variant="destructive" onClick={() => {
                            const destination = pendingSettingsNavigation
                            setPendingSettingsNavigation(null)
                            setSettingsDirty(false)
                            if (destination) navigate(destination)
                        }}>{t("page.unsaved.discard")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>


            {!local && (
                <UpdateAgentDialog
                    nodeId={nodeId}
                    nodeName={node.name}
                    currentVersion={stats?.agent_version}
                    open={updateAgentOpen}
                    onOpenChange={setUpdateAgentOpen}
                    onSuccess={loadData}
                />
            )}

            <AccountDetailsSheet />
        </div>
    )
}
