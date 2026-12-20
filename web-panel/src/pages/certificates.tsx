import { useEffect, useState } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import { useTranslation } from "react-i18next"
import { toast } from "@/lib/toast"
import { PageHeader } from "@/components/shared/page-header"
import { QueryError } from "@/components/ui/query-error"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { CertAttentionAlerts, NODE_KINDS } from "@/components/certificates/cert-attention-alerts"
import { CertDetailsDrawer } from "@/components/certificates/cert-details-drawer"
import { CertDomainsSection } from "@/components/certificates/cert-domains-section"
import { certErrorMessage } from "@/components/certificates/cert-helpers"
import { CertLedger } from "@/components/certificates/cert-ledger"
import { CertNodeList } from "@/components/certificates/cert-node-list"
import { CertAutoRotate, CertCAMissing, CertLedgerActions, CertPurgeButton, CertStrictButton } from "@/components/certificates/cert-top-cards"
import { useCertActions } from "@/components/certificates/use-cert-actions"
import { useCertOverview, useRotateNodeCert } from "@/lib/queries"
import type { CertSummary, NodeCertRow } from "@/lib/types"

interface PendingRotation {
    nodeId: number
    name: string
    serial: string
    until: number
}

const ROTATION_WAIT_MS = 60_000

export default function CertificatesPage() {
    const { t } = useTranslation("certificates")
    const confirm = useConfirm()
    const [pending, setPending] = useState<PendingRotation | null>(null)
    const { data, isLoading, isError, isFetching, refetch } = useCertOverview(pending ? 3_000 : 30_000)
    const rotate = useRotateNodeCert()
    const actions = useCertActions(data)
    const [viewing, setViewing] = useState<{ cert: CertSummary; row?: NodeCertRow } | null>(null)

    // A rotation settles once the node shows its new serial, or after a minute.
    useEffect(() => {
        if (!pending || !data) return
        const row = data.nodes.find(n => n.node_id === pending.nodeId)
        if (row?.presented?.serial === pending.serial) {
            toast.success(t("page.rotated", { name: pending.name }))
            setPending(null)
        }
    }, [data, pending, t])

    // Own timer: an unchanged refetch keeps the same data object, so the
    // effect above would never run again to notice the minute is up.
    useEffect(() => {
        if (!pending) return
        const id = setTimeout(() => {
            toast.warning(t("page.notRotatedYet", { name: pending.name }))
            setPending(null)
        }, Math.max(0, pending.until - Date.now()))
        return () => clearTimeout(id)
    }, [pending, t])

    const onRotate = (row: NodeCertRow) => void confirm({
        title: t("page.rotateTitle", { name: row.name }),
        description: t("page.rotateDescription"),
        confirmLabel: t("shared.rotate"),
        onConfirm: async () => {
            try {
                const res = await rotate.mutateAsync(row.node_id)
                setPending({ nodeId: row.node_id, name: row.name, serial: res.serial, until: Date.now() + ROTATION_WAIT_MS })
            } catch (e) {
                toast.error(certErrorMessage(e))
                throw e
            }
        },
    })

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            <PageHeader
                title={t("page.title")}
                description={t("page.description")}
                actions={
                    <>
                        {data && <CertAutoRotate overview={data} />}
                        {data && <CertStrictButton overview={data} />}
                        {data && <CertPurgeButton overview={data} />}
                    </>
                }
            />

            {isError && (
                <QueryError
                    title={data ? t("page.refreshError") : t("page.loadError")}
                    description={data
                        ? t("page.refreshErrorDescription")
                        : t("page.loadErrorDescription")}
                    onRetry={() => void refetch()}
                    isRetrying={isFetching}
                />
            )}

            {isLoading && !data ? (
                <div role="status" aria-busy="true" className="space-y-4">
                    <span className="sr-only">{t("page.loading")}</span>
                    {Array.from({ length: 3 }, (_, i) => (
                        <Skeleton key={i} className="h-48 w-full rounded-lg" />
                    ))}
                </div>
            ) : data ? (
                <div className="flex flex-col gap-4">
                    {!data.ca && <CertCAMissing />}
                    <CertNodeList
                        nodes={data.nodes}
                        strictOn={data.strict_mode.enabled}
                        rotatingNodeId={rotate.isPending ? (rotate.variables ?? null) : pending?.nodeId ?? null}
                        onRotate={onRotate}
                        onView={(cert, row) => setViewing({ cert, row })}
                        alerts={<CertAttentionAlerts items={data.attention} kinds={NODE_KINDS} onRotateExpiring={actions.rotateExpiring} />}
                        cannotRotate={new Set(data.attention.filter(a => a.kind === "cannot_rotate").flatMap(a => a.node_ids ?? []))}
                    />
                    <CertDomainsSection overviewDomains={data.domains} />
                    <CertLedger
                        certificates={data.certificates}
                        onView={cert => setViewing({ cert })}
                        actions={<CertLedgerActions overview={data} />}
                    />
                </div>
            ) : null}

            <CertDetailsDrawer cert={viewing?.cert ?? null} row={viewing?.row} onClose={() => setViewing(null)} />
        </div>
    )
}
