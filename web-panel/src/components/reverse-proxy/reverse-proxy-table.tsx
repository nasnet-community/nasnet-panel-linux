import { useTranslation } from "react-i18next"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { HiOutlinePencil, HiOutlineTrash } from "react-icons/hi"
import type { ReverseProxy } from "@/lib/types"

interface ReverseProxyTableProps {
    reverseProxies: ReverseProxy[]
    onEdit: (rp: ReverseProxy) => void
    onDelete: (rp: ReverseProxy) => void
}

// Hand-built bridge and portal entries; the tab lists them under its tunnels.
export function ReverseProxyTable({
    reverseProxies,
    onEdit,
    onDelete,
}: ReverseProxyTableProps) {
    const { t } = useTranslation("certificates")
    const isEmpty = reverseProxies.length === 0

    return (
        <div>
            {/* Header */}
            <div className="flex items-center justify-between mb-4">
                <div>
                    <h3 className="text-lg font-semibold">{t("reverseProxyTable.title")}</h3>
                    <p className="text-sm text-muted-foreground">{t("reverseProxyTable.description")}</p>
                </div>
            </div>

            <div>
                {!isEmpty ? (
                    <div className="overflow-x-auto">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-10 text-center">#</TableHead>
                                    <TableHead className="w-[90px]">{t("reverseProxyTable.colType")}</TableHead>
                                    <TableHead className="max-w-[140px]">{t("reverseProxyTable.colTag")}</TableHead>
                                    <TableHead className="max-w-[180px]">{t("reverseProxyTable.colInterconnection")}</TableHead>
                                    <TableHead className="max-w-[180px]">{t("reverseProxyTable.colTarget")}</TableHead>
                                    <TableHead className="w-[80px]"></TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {reverseProxies.map((rp, idx) => (
                                    <TableRow key={rp.id} className="group">
                                        {/* # */}
                                        <TableCell className="w-10 text-center text-muted-foreground text-xs font-mono tabular-nums">
                                            {idx + 1}
                                        </TableCell>

                                        {/* Type */}
                                        <TableCell>
                                            {rp.type === "bridge" ? (
                                                <Badge className="bg-blue-500/10 text-blue-400 border border-blue-500/20">
                                                    {t("shared.bridge")}
                                                </Badge>
                                            ) : (
                                                <Badge className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                                                    {t("shared.portal")}
                                                </Badge>
                                            )}
                                        </TableCell>

                                        {/* Tag */}
                                        <TableCell className="max-w-[140px]">
                                            <span className="font-mono text-sm truncate block">{rp.tag}</span>
                                        </TableCell>

                                        {/* Interconnection */}
                                        <TableCell className="max-w-[180px]">
                                            <span className="text-xs font-mono truncate block">
                                                {rp.type === "bridge"
                                                    ? rp.interconnection_tag || <span className="text-muted-foreground">—</span>
                                                    : rp.interconnection_tags?.length
                                                        ? rp.interconnection_tags.join(", ")
                                                        : <span className="text-muted-foreground">—</span>
                                                }
                                            </span>
                                        </TableCell>

                                        {/* Target */}
                                        <TableCell className="max-w-[180px]">
                                            <span className="text-xs font-mono truncate block">
                                                {rp.type === "bridge"
                                                    ? rp.outbound_tag || <span className="text-muted-foreground">—</span>
                                                    : rp.inbound_tags?.length
                                                        ? rp.inbound_tags.join(", ")
                                                        : <span className="text-muted-foreground">—</span>
                                                }
                                            </span>
                                        </TableCell>

                                        {/* Actions */}
                                        <TableCell>
                                            <div className="flex gap-1 justify-end">
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    onClick={() => onEdit(rp)}
                                                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                                                >
                                                    <HiOutlinePencil className="w-4 h-4" />
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    onClick={() => onDelete(rp)}
                                                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 text-red-500 hover:text-red-600 hover:bg-red-100/50"
                                                >
                                                    <HiOutlineTrash className="w-4 h-4" />
                                                </Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                ) : (
                    <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                        <p>{t("reverseProxyTable.empty")}</p>
                    </div>
                )}
            </div>
        </div>
    )
}
