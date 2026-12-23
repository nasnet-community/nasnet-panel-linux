import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { type DataTableColumn } from "@nasnet-community/ui"
import { PagedDataTable } from "@/components/shared/paged-data-table"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { CertSummary, NodeCertRow } from "@/lib/types"
import { presentedState, type Tone } from "./cert-helpers"
import { NodeActionsCell, NodeExpiryCell, NodeHistoryCell, NodeNameCell, NodeStatusCell } from "./cert-node-row"
import { CertCard, T } from "./cert-ui"

interface CertNodeListProps {
    /** Warnings about these nodes, shown at the top of the section. */
    alerts?: ReactNode
    nodes: NodeCertRow[]
    /** Nodes whose certificate expires soon but can't be rotated from here. */
    cannotRotate: ReadonlySet<number>
    strictOn: boolean
    rotatingNodeId: number | null
    onRotate: (row: NodeCertRow) => void
    onView: (cert: CertSummary, row: NodeCertRow) => void
}

// Status sorts problems first.
const TONE_RANK: Record<Tone, number> = { danger: 0, warn: 1, muted: 2, ok: 3 }

/** Node certificates on nasnet-ui's DataTable, sortable by node, status and expiry. */
export function CertNodeList({ nodes, cannotRotate, strictOn, rotatingNodeId, onRotate, onView, alerts }: CertNodeListProps) {
    const { t } = useTranslation("certificates")

    const columns: DataTableColumn<NodeCertRow>[] = [
        { key: "node", header: t("nodeList.colNode"), sortValue: (r) => r.name.toLowerCase(), cell: (r) => <NodeNameCell row={r} cannotRotate={cannotRotate.has(r.node_id)} /> },
        { key: "status", header: t("nodeList.colStatus"), sortValue: (r) => TONE_RANK[presentedState(r).tone], cell: (r) => <NodeStatusCell row={r} /> },
        {
            key: "cert", header: t("nodeList.colCert"), hideBelow: "lg",
            cell: (r) => r.current ? <span className={T.meta + " font-mono"}>{r.current.common_name}</span> : <span className={T.meta}>—</span>,
        },
        // Nodes without a valid certificate sort first: they need attention most.
        { key: "expires", header: t("nodeList.colExpires"), sortValue: (r) => r.current?.days_left ?? -Infinity, cell: (r) => <NodeExpiryCell row={r} /> },
        { key: "older", header: t("nodeList.colOlder"), hideBelow: "md", cell: (r) => <NodeHistoryCell row={r} onView={onView} /> },
        {
            key: "actions", header: <span className="sr-only">{t("nodeList.colActions")}</span>, align: "end",
            cell: (r) => <NodeActionsCell row={r} strictOn={strictOn} rotating={rotatingNodeId === r.node_id} onRotate={onRotate} onView={onView} />,
        },
    ]

    return (
        <CertCard title={t("nodeList.title")}>
            {alerts}
            {nodes.length === 0 ? (
                <p className={T.meta}>{t("nodeList.empty")}</p>
            ) : (
                <TooltipProvider delayDuration={200}>
                    <PagedDataTable columns={columns} rows={nodes} rowKey={(r) => String(r.node_id)} defaultSort={{ key: "expires", direction: "asc" }} />
                </TooltipProvider>
            )}
        </CertCard>
    )
}
