import { useState } from "react"
import { AlertCircle, Check, RefreshCw } from "lucide-react"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { Node } from "@/lib/types"
import { useNodeDeps } from "@/lib/queries"
import { coreProtocolMeta, type CoreProtocol } from "@/lib/types/cores"
import { Stat } from "./network/section-stat"
import { PlainHead } from "./network/sortable-head"
import { DepInstallDialog } from "./dep-install-dialog"
import { CoreDepRow } from "./setup/core-dep-row"
import { PACKAGES_CELL, SETUP_GRID, STATUS_CELL } from "./setup/setup-grid"
import { useTranslation } from "react-i18next"

/**
 * The binaries the tunnels need on this node, under the tunnel list. SSH is
 * built in; MTProto needs telemt, installed on the node itself from a pinned,
 * checksum-verified release.
 */
export function TunnelDependencies({ nodeId, node }: { nodeId: number; node: Node }) {
    const { t } = useTranslation("node")
    const confirm = useConfirm()
    const [expanded, setExpanded] = useState<Set<string>>(new Set())
    const [job, setJob] = useState<{ cores: string[]; uninstall: boolean } | null>(null)
    const { data: reports = [], isLoading, isFetching, refetch, error } = useNodeDeps(nodeId, node.is_online)
    const installable = reports.filter(report => report.deps.length > 0)
    const missing = installable.filter(report => !report.ready)
    const builtIn = reports.filter(report => !report.deps.length)
    const busy = !!job || isFetching
    const nodeName = node.name || t("setup.thisNode")

    const openUninstall = async (core: string) => {
        if (await confirm({
            title: t("setup.removeTitle", { name: safeMeta(core)?.label ?? core }),
            description: t("setup.removeDescription"),
            confirmLabel: t("setup.uninstall"),
            variant: "destructive",
        })) setJob({ cores: [core], uninstall: true })
    }

    return <section className="space-y-3">
        {/* Same shape as the Network section headers: the numbers under the title, actions on the right. */}
        <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
                <h3 className="text-base font-semibold leading-tight">{t("setup.title")}</h3>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
                    {!node.is_online ? <span className="text-muted-foreground">{t("setup.checkedWhenOnline", { name: nodeName })}</span>
                        : isLoading ? <span className="text-muted-foreground">{t("setup.checking", { name: nodeName })}</span> : <>
                            <Stat value={String(installable.length - missing.length)} label={t("setup.ready")} tone={missing.length === 0 ? "good" : undefined} />
                            {missing.length > 0 && <Stat value={String(missing.length)} label={t("setup.needSetup")} tone="warn" />}
                        </>}
                </div>
            </div>
            {node.is_online && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void refetch()}>
                    <RefreshCw className={cn("me-2 size-4", isFetching && "animate-spin")} />{t("setup.refresh")}
                </Button>
            )}
        </div>

        {error && (
            <div role="alert" className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-4">
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                <div>
                    <p className="text-sm font-medium">{t("setup.couldNotCheck", { name: nodeName })}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{error.message}</p>
                </div>
            </div>
        )}

        {node.is_online && (isLoading || installable.length > 0) && (
            <div className="@container">
                <div className="overflow-x-auto rounded-xl border bg-card">
                    <div className={cn(SETUP_GRID, "h-9 rounded-t-xl bg-muted/50 ps-2 pe-3")}>
                        <span />
                        <span />
                        <PlainHead>{t("setup.protocol")}</PlainHead>
                        <div className={PACKAGES_CELL}><PlainHead>{t("setup.binaries")}</PlainHead></div>
                        <div className={STATUS_CELL}><PlainHead>{t("setup.status")}</PlainHead></div>
                        <span />
                    </div>
                    {isLoading ? (
                        <div aria-label={t("setup.checkingDeps")} aria-busy="true" className="flex h-14 animate-pulse items-center gap-3 border-t px-4">
                            <div className="size-8 rounded-lg bg-muted" />
                            <div className="space-y-2"><div className="h-3 w-28 rounded bg-muted" /><div className="h-2.5 w-20 rounded bg-muted" /></div>
                        </div>
                    ) : installable.map(report => {
                        const meta = safeMeta(report.core_type)
                        return (
                            <CoreDepRow
                                key={report.core_type}
                                report={report}
                                label={meta?.label ?? report.core_type}
                                family={meta?.family}
                                expanded={expanded.has(report.core_type)}
                                disabled={busy}
                                onToggleExpand={() => setExpanded(previous => {
                                    const next = new Set(previous)
                                    if (next.has(report.core_type)) next.delete(report.core_type)
                                    else next.add(report.core_type)
                                    return next
                                })}
                                onInstall={() => setJob({ cores: [report.core_type], uninstall: false })}
                                onUninstall={() => void openUninstall(report.core_type)}
                            />
                        )
                    })}
                </div>
            </div>
        )}

        {builtIn.length > 0 && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Check className="size-3.5 text-emerald-500" />
                {t("setup.builtIn", { count: builtIn.length, names: builtIn.map(report => safeMeta(report.core_type)?.label ?? report.core_type).join(t("uptime.comma")) })}
            </p>
        )}

        {job && (
            <DepInstallDialog
                nodeId={nodeId}
                cores={job.cores}
                uninstall={job.uninstall}
                open
                onOpenChange={open => { if (!open) { setJob(null); void refetch() } }}
                onComplete={() => void refetch()}
            />
        )}
    </section>
}

function safeMeta(coreType: string) {
    try { return coreProtocolMeta(coreType as CoreProtocol) } catch { return undefined }
}
