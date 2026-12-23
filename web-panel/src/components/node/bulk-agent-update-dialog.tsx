import { useRef, useState } from "react"
import { CheckCircle2, Download, Loader2, Server, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
    Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { useNodes } from "@/lib/queries"
import { useBulkUpdateAgent } from "@/lib/queries/use-bulk-agent-update"
import type { NodeBulkActionResponse } from "@/lib/api/nodes"
import { useTranslation } from "react-i18next"

interface BulkAgentUpdateDialogProps {
    selectedIds: number[]
    onClose: () => void
}

// Mounted for one selection snapshot; closing and reopening starts a new run.
export function BulkAgentUpdateDialog({ selectedIds, onClose }: BulkAgentUpdateDialogProps) {
    const { t } = useTranslation("node")
    const [targetIds] = useState(() => [...new Set(selectedIds)])
    const [result, setResult] = useState<NodeBulkActionResponse | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [runningIds, setRunningIds] = useState<number[]>([])
    const runningRef = useRef(false)
    const { data: nodes } = useNodes()
    const update = useBulkUpdateAgent()
    const running = runningIds.length > 0
    const nodesById = new Map(nodes?.map((node) => [node.id, node]))
    const failedIds = result
        ? targetIds.filter((id) => !result.results[String(id)]?.success)
        : []
    const displayedIds = result
        ? [...targetIds].sort((a, b) => Number(result.results[String(a)]?.success) - Number(result.results[String(b)]?.success))
        : targetIds

    const run = async (ids: number[]) => {
        if (runningRef.current || ids.length === 0 || ids.length > 500) return
        runningRef.current = true
        setRunningIds(ids)
        setError(null)
        try {
            const response = await update.mutateAsync(ids)
            setResult((previous) => {
                const results = { ...previous?.results }
                // Keep successful nodes from earlier attempts and replace only
                // this attempt's results. Missing results are never successes.
                for (const id of ids) {
                    results[String(id)] = response.results[String(id)] ?? {
                        success: false,
                        error: t("bulkAgent.noResult"),
                    }
                }
                return {
                    results,
                    total: targetIds.length,
                    succeeded: targetIds.filter((id) => results[String(id)]?.success).length,
                }
            })
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : t("bulkAgent.failed"))
        } finally {
            runningRef.current = false
            setRunningIds([])
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !runningRef.current) onClose() }}>
            <DialogContent className="max-w-xl overflow-y-auto" onEscapeKeyDown={(event) => { if (runningRef.current) event.preventDefault() }}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Download className="h-4 w-4 text-blue-500" />
                        {t("bulkAgent.title")}
                    </DialogTitle>
                    <DialogDescription>
                        {t("bulkAgent.description", { count: targetIds.length })}
                    </DialogDescription>
                </DialogHeader>

                {!result && !running && (
                    <p className="text-sm text-muted-foreground">
                        {t("bulkAgent.restartNote")}
                    </p>
                )}

                {running && (
                    <div role="status" className="flex items-center gap-3 rounded-lg bg-blue-500/10 p-3 text-sm">
                        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-blue-500" />
                        <div>
                            <p className="font-medium">{t("bulkAgent.updating", { count: runningIds.length })}</p>
                            <p className="text-muted-foreground">{t("bulkAgent.keepOpen")}</p>
                        </div>
                    </div>
                )}

                {error && (
                    <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
                        <p className="font-medium">{error}</p>
                        <p className="mt-1">{t("bulkAgent.someAccepted")}</p>
                    </div>
                )}

                {targetIds.length > 500 && (
                    <p role="alert" className="text-sm text-destructive">{t("bulkAgent.max500")}</p>
                )}

                {result && !running && (
                    <div role="status" className="space-y-1">
                        <p className="text-sm font-medium">
                            {t("bulkAgent.succeeded", { succeeded: result.succeeded, total: result.total })}{failedIds.length > 0 && t("bulkAgent.failedCount", { count: failedIds.length })}
                        </p>
                        <p className="text-xs text-muted-foreground">
                            {t("bulkAgent.successNote")}
                        </p>
                    </div>
                )}

                <ul aria-label={t("bulkAgent.selectedNodes")} className="max-h-[min(35vh,320px)] overflow-y-auto rounded-lg border divide-y">
                    {displayedIds.map((id) => {
                        const node = nodesById.get(id)
                        const outcome = result?.results[String(id)]
                        const isRunning = runningIds.includes(id)
                        return (
                            <li key={id} className="flex items-start gap-2 p-3 text-sm">
                                {isRunning ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-500" />
                                    : outcome?.success ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                                    : outcome ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                                    : <Server className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
                                <div className="min-w-0 flex-1">
                                    <p className="break-words font-medium">{node?.name || t("bulkAgent.nodeFallback", { id })}</p>
                                    {node?.ip && <p className="text-xs font-mono text-muted-foreground" dir="ltr">{node.ip}</p>}
                                    {outcome && !outcome.success && !isRunning && (
                                        <p className="mt-1 break-words text-xs text-destructive">{outcome.error || t("bulkAgent.failed")}</p>
                                    )}
                                </div>
                                <Badge variant="outline" className="shrink-0">
                                    {isRunning ? t("bulkAgent.inProgress") : outcome ? (outcome.success ? t("bulkAgent.success") : t("bulkAgent.failedBadge")) : t("bulkAgent.selected")}
                                </Badge>
                            </li>
                        )
                    })}
                </ul>

                <DialogFooter className="gap-2 sm:gap-0">
                    <Button variant="ghost" onClick={onClose} disabled={running}>
                        {result || error ? t("agentMoves.done") : t("dangerZone.cancel")}
                    </Button>
                    {running ? (
                        <Button disabled><Loader2 className="me-2 h-4 w-4 animate-spin" />{t("bulkAgent.updatingShort")}</Button>
                    ) : result ? (
                        failedIds.length > 0 && <Button onClick={() => void run(failedIds)}>{t("bulkAgent.retryFailed", { count: failedIds.length })}</Button>
                    ) : (
                        <Button onClick={() => void run(targetIds)} disabled={targetIds.length === 0 || targetIds.length > 500}>
                            {error ? t("bulkAgent.retryUpdate") : t("bulkAgent.updateN", { count: targetIds.length })}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
