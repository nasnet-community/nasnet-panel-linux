import { Info } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { decodeMark, formatBytes } from "@/lib/flow-labels"
import type { FlowConnsView } from "@/lib/types/flow"

const ROWS = 50

interface FlowConnsTableProps {
    view: FlowConnsView | null
    loading: boolean
}

/** The tracer says where traffic would go; this says where it actually went. */
export function FlowConnsTable({ view, loading }: FlowConnsTableProps) {
    const { t } = useTranslation("routing")
    if (loading) return <Skeleton className="h-64 w-full" />
    if (!view) return null

    const rows = view.flows.slice(0, ROWS)

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("flow.conns.title")}</CardTitle>
                <CardDescription>
                    {view.total === 0
                        ? t("flow.conns.nothingFlowing")
                        : t("flow.conns.topOf", { shown: rows.length, total: view.total })}
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
                {!view.acct_enabled && (
                    <Alert variant="info">
                        <Info className="h-4 w-4" />
                        <AlertDescription>
                            {t("flow.conns.countersOff")}
                        </AlertDescription>
                    </Alert>
                )}
                <div className="overflow-x-auto">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t("flow.conns.proto")}</TableHead>
                                <TableHead>{t("flow.conns.source")}</TableHead>
                                <TableHead>{t("flow.conns.destination")}</TableHead>
                                <TableHead>{t("flow.conns.mark")}</TableHead>
                                <TableHead className="text-end">{t("flow.conns.up")}</TableHead>
                                <TableHead className="text-end">{t("flow.conns.down")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {rows.map((f, i) => {
                                const m = decodeMark(f.mark)
                                return (
                                    <TableRow key={`${f.src}-${f.dst}-${i}`}>
                                        <TableCell className="font-mono text-xs">{f.proto}</TableCell>
                                        <TableCell className="font-mono text-xs">
                                            <span dir="ltr">{f.src}</span>
                                            {f.device && (
                                                <span className="text-text-tertiary block font-sans">
                                                    {f.device}
                                                </span>
                                            )}
                                        </TableCell>
                                        <TableCell className="font-mono text-xs"><span dir="ltr">{f.dst}</span></TableCell>
                                        <TableCell className="space-x-1 rtl:space-x-reverse">
                                            {m.group ? (
                                                <Badge
                                                    variant={
                                                        m.group === "foreign" ? "warning" : "secondary"
                                                    }
                                                >
                                                    {t(`flow.conns.group.${m.group}`)}
                                                </Badge>
                                            ) : (
                                                <span className="text-text-tertiary font-mono text-xs">
                                                    {m.hex}
                                                </span>
                                            )}
                                            {m.pin > 0 && (
                                                <Badge variant="outline">{t("flow.conns.pin", { pin: m.pin })}</Badge>
                                            )}
                                        </TableCell>
                                        <TableCell className="text-end font-mono text-xs tabular-nums">
                                            {formatBytes(f.tx_bytes)}
                                        </TableCell>
                                        <TableCell className="text-end font-mono text-xs tabular-nums">
                                            {formatBytes(f.rx_bytes)}
                                        </TableCell>
                                    </TableRow>
                                )
                            })}
                        </TableBody>
                    </Table>
                </div>
            </CardContent>
        </Card>
    )
}
