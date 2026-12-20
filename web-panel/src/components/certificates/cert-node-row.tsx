import { useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router"
import { ChevronDown, Download, ExternalLink, Eye, MoreHorizontal, RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion, XCircle } from "lucide-react"
import i18n from "@/i18n"
import { toast } from "@/lib/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { getCertificateDetails } from "@/lib/api/certificates"
import { useRevokeCert } from "@/lib/queries"
import type { CertSummary, NodeCertRow } from "@/lib/types"
import { cn, formatDate } from "@/lib/utils"
import { certErrorMessage, daysLabel, downloadText, expiryTone, presentedState, toneText, type Tone } from "./cert-helpers"
import { T } from "./cert-ui"
import { IssueIcon } from "./issue-icon"

const presentedIcon: Record<Tone, typeof ShieldCheck> = {
    ok: ShieldCheck,
    warn: ShieldAlert,
    danger: ShieldAlert,
    muted: ShieldQuestion,
}

function rotateBlocker(row: NodeCertRow): string | null {
    if (row.is_stealth) return i18n.t("certificates:helpers.errors.stealth")
    if (row.rotate_supported === false) return i18n.t("certificates:helpers.errors.agentOutdated")
    if (!row.online) return i18n.t("certificates:helpers.nodeOffline")
    return null
}

export async function downloadCert(cert: CertSummary) {
    try {
        const res = await getCertificateDetails(cert.id)
        if (!res.success || !res.data) throw new Error(res.error || i18n.t("certificates:nodeRow.certLoadFailed"))
        downloadText(res.data.certificate, `${cert.common_name}.crt`)
    } catch (e) {
        toast.error(certErrorMessage(e))
    }
}

/** Online dot, node link and its connection mode. */
export function NodeNameCell({ row, cannotRotate }: { row: NodeCertRow; cannotRotate: boolean }) {
    const { t } = useTranslation("certificates")
    const blocker = rotateBlocker(row)
    return (
        <div className="flex min-w-0 items-center gap-2">
            <span className={cn("h-2 w-2 shrink-0 rounded-full", row.online ? "bg-emerald-500" : "bg-muted-foreground/40")} aria-label={row.online ? t("nodeRow.online") : t("nodeRow.offline")} />
            <Link to={`/nodes/${row.node_id}`} className="truncate text-sm font-medium hover:underline">{row.name}</Link>
            {cannotRotate && (
                <IssueIcon label={t("nodeRow.cannotRotateFor", { name: row.name })} title={t("nodeRow.cannotRotateTitle")}>
                    <p>{row.current ? t("nodeRow.cannotRotateExpires", { count: Math.max(0, row.current.days_left) }) : t("nodeRow.noValid")}</p>
                    {blocker && <p className="mt-1">{blocker}</p>}
                </IssueIcon>
            )}
            <Badge variant="outline" className="px-1.5 py-0 text-[12px] font-normal text-muted-foreground">{row.is_stealth ? t("nodeRow.stealth") : row.connect_mode}</Badge>
        </div>
    )
}

/** What the node presents, with the reason in a tooltip. */
export function NodeStatusCell({ row }: { row: NodeCertRow }) {
    const state = presentedState(row)
    const Icon = presentedIcon[state.tone]
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span className={cn("inline-flex items-center gap-1 text-xs font-medium", toneText[state.tone])} tabIndex={0}>
                    <Icon className="h-3.5 w-3.5 shrink-0" />{state.label}
                </span>
            </TooltipTrigger>
            <TooltipContent>{state.hint}</TooltipContent>
        </Tooltip>
    )
}

/** Days left on the current certificate, coloured by how close it is. */
export function NodeExpiryCell({ row }: { row: NodeCertRow }) {
    const { t } = useTranslation("certificates")
    const cur = row.current
    if (!cur) return <span className={T.meta}>{t("nodeRow.noValid")}</span>
    return (
        <span className={cn("text-xs tabular-nums", toneText[expiryTone(cur.days_left)])} title={t("nodeRow.expires", { date: formatDate(cur.not_after, "long") })}>
            {daysLabel(cur.days_left)}
        </span>
    )
}

/** The node's earlier certificates in a dropdown; picking one opens its details. */
export function NodeHistoryCell({ row, onView }: { row: NodeCertRow; onView: (cert: CertSummary, row: NodeCertRow) => void }) {
    const { t } = useTranslation("certificates")
    if (row.history.length === 0) return <span className={T.meta}>—</span>
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-muted-foreground">
                    {t("nodeRow.older", { count: row.history.length })}
                    <ChevronDown className="h-3 w-3" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-w-sm">
                {row.history.map(h => (
                    <DropdownMenuItem key={h.id} onClick={() => onView(h, row)} className="gap-3 text-xs">
                        <span className="truncate font-mono">{h.common_name}</span>
                        <span className="ms-auto shrink-0 text-muted-foreground">
                            {h.is_revoked ? (h.revoked_at ? t("nodeRow.revokedAt", { date: formatDate(h.revoked_at) }) : t("nodeRow.revoked")) : daysLabel(h.days_left)}
                        </span>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** The ⋯ menu: rotate, view, download, open node, revoke. */
export function NodeActionsCell({ row, strictOn, rotating, onRotate, onView }: {
    row: NodeCertRow
    strictOn: boolean
    rotating: boolean
    onRotate: (row: NodeCertRow) => void
    onView: (cert: CertSummary, row: NodeCertRow) => void
}) {
    const { t } = useTranslation("certificates")
    const navigate = useNavigate()
    const confirm = useConfirm()
    const revoke = useRevokeCert()
    const cur = row.current
    const blocker = rotateBlocker(row)

    const revokeCurrent = () => {
        if (!cur) return
        void confirm({
            title: t("nodeRow.revokeTitle", { name: row.name }),
            description: strictOn ? t("nodeRow.revokeStrictOn") : t("nodeRow.revokeStrictOff"),
            variant: "destructive",
            typeToConfirm: row.name,
            confirmLabel: t("shared.revoke"),
            onConfirm: async () => {
                try {
                    await revoke.mutateAsync({ id: cur.id, confirm: row.name })
                    toast.success(t("shared.certRevoked"))
                } catch (e) {
                    toast.error(certErrorMessage(e))
                    throw e
                }
            },
        })
    }

    return (
        <div className="flex items-center justify-end">
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("nodeRow.moreActions", { name: row.name })}>
                        <MoreHorizontal className="h-4 w-4" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-w-72">
                    {/* Rotate first; when it can't run, the reason shows under it. */}
                    <DropdownMenuItem disabled={!!blocker || rotating} onClick={() => onRotate(row)} className="items-start">
                        <RefreshCw className={cn("me-2 mt-0.5 h-4 w-4", rotating && "animate-spin")} />
                        <span className="flex flex-col">
                            {rotating ? t("nodeRow.rotating") : t("shared.rotate")}
                            {blocker && <span className="text-xs text-muted-foreground">{blocker}</span>}
                        </span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {cur && <DropdownMenuItem onClick={() => onView(cur, row)}><Eye className="me-2 h-4 w-4" />{t("nodeRow.viewCert")}</DropdownMenuItem>}
                    {cur && <DropdownMenuItem onClick={() => void downloadCert(cur)}><Download className="me-2 h-4 w-4" />{t("nodeRow.downloadCert")}</DropdownMenuItem>}
                    <DropdownMenuItem onClick={() => navigate(`/nodes/${row.node_id}`)}><ExternalLink className="me-2 h-4 w-4" />{t("nodeRow.openNode")}</DropdownMenuItem>
                    {cur && (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={revokeCurrent}>
                                <XCircle className="me-2 h-4 w-4" />{t("nodeRow.revokeCurrent")}
                            </DropdownMenuItem>
                        </>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    )
}
