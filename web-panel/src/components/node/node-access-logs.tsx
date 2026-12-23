import { useState, useMemo } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { HiOutlineRefresh, HiOutlineExclamationCircle } from "react-icons/hi"
import { Search, Copy, Settings } from "lucide-react"
import { useAccessLogs } from "@/lib/queries"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"

interface NodeAccessLogsProps {
    nodeId: number
    isOnline: boolean
}

function formatTime(unixSeconds: number): string {
    const d = new Date(unixSeconds * 1000)
    return d.toLocaleTimeString(intlLocale(), { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
}

function formatDateTime(unixSeconds: number): string {
    const d = new Date(unixSeconds * 1000)
    return d.toLocaleString(intlLocale(), {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
    })
}

export function NodeAccessLogs({ nodeId, isOnline }: NodeAccessLogsProps) {
    const { t } = useTranslation("node")
    const [emailFilter, setEmailFilter] = useState("")
    const [domainSearch, setDomainSearch] = useState("")
    const [limit, setLimit] = useState(100)

    const { data: entries = [], isLoading, isFetching, refetch } = useAccessLogs(
        nodeId,
        emailFilter || undefined,
        limit,
        isOnline,
    )

    const filteredEntries = useMemo(() => {
        if (!domainSearch) return entries
        const lower = domainSearch.toLowerCase()
        return entries.filter(e => e.domain.toLowerCase().includes(lower))
    }, [entries, domainSearch])

    const copy = (text: string) => {
        void copyToClipboard(text).then((ok) => (ok ? toast.success(t("accessLogs.copied", { text })) : toast.error(t("accessLogs.copyFailed"))))
    }

    if (!isOnline) {
        return (
            <Card className="bg-card border-white/5">
                <CardContent className="py-12">
                    <div className="flex flex-col items-center justify-center text-muted-foreground">
                        <HiOutlineExclamationCircle className="w-12 h-12 mb-4 opacity-50" />
                        <h3 className="text-lg font-medium text-foreground">{t("accessLogs.offlineTitle")}</h3>
                        <p>{t("accessLogs.offlineHint")}</p>
                    </div>
                </CardContent>
            </Card>
        )
    }

    return (
        <Card className="bg-card border-white/5">
            <CardHeader>
                <div className="flex items-center justify-between">
                    <div>
                        <CardTitle>{t("accessLogs.title")}</CardTitle>
                        <CardDescription>{t("accessLogs.description")}</CardDescription>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => refetch()}
                        disabled={isFetching}
                        aria-label={t("accessLogs.refresh")}
                    >
                        <HiOutlineRefresh className={cn("w-4 h-4", isFetching && "animate-spin")} />
                    </Button>
                </div>
            </CardHeader>
            <CardContent className="space-y-4">
                {/* Filters */}
                <div className="flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-1">
                        <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                        <Input
                            placeholder={t("accessLogs.filterEmail")}
                            value={emailFilter}
                            onChange={(e) => setEmailFilter(e.target.value)}
                            className="ps-9"
                        />
                    </div>
                    <div className="relative flex-1">
                        <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                        <Input
                            placeholder={t("accessLogs.searchDomain")}
                            value={domainSearch}
                            onChange={(e) => setDomainSearch(e.target.value)}
                            className="ps-9"
                        />
                    </div>
                    <Select value={limit.toString()} onValueChange={(v) => setLimit(Number(v))}>
                        <SelectTrigger className="w-[120px]">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {[50, 100, 200, 500].map(n => <SelectItem key={n} value={String(n)}>{t("accessLogs.rows", { count: n })}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>

                {/* Table */}
                <div>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-[156px]">{t("accessLogs.time")}</TableHead>
                                <TableHead className="w-[90px]">{t("setup.status")}</TableHead>
                                <TableHead className="w-[60px]">{t("accessLogs.net")}</TableHead>
                                <TableHead>{t("accessLogs.domain")}</TableHead>
                                <TableHead className="w-[70px]">{t("accessLogs.port")}</TableHead>
                                <TableHead className="hidden lg:table-cell">{t("accessLogs.email")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {isLoading ? (
                                <TableRow>
                                    <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                                        {t("accessLogs.loading")}
                                    </TableCell>
                                </TableRow>
                            ) : filteredEntries.length === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={6} className="h-24 text-center">
                                        <div className="flex flex-col items-center gap-2 text-muted-foreground">
                                            {emailFilter || domainSearch ? (
                                                <>
                                                    <Search className="w-8 h-8 opacity-50" />
                                                    <span>{t("accessLogs.noMatch")}</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Settings className="w-8 h-8 opacity-50" />
                                                    <span>{t("accessLogs.none")}</span>
                                                    <span className="text-xs">
                                                        {t("accessLogs.enableHint")}
                                                    </span>
                                                </>
                                            )}
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ) : (
                                filteredEntries.map((entry, i) => (
                                    <TableRow key={`${entry.timestamp}-${entry.email}-${i}`}>
                                        <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                                            <span className="hidden sm:inline">{formatDateTime(entry.timestamp)}</span>
                                            <span className="sm:hidden">{formatTime(entry.timestamp)}</span>
                                        </TableCell>
                                        <TableCell>
                                            <Badge
                                                variant="outline"
                                                className={cn(
                                                    "text-[12px] font-medium",
                                                    entry.status === "accepted"
                                                        ? "text-emerald-600 border-emerald-600/30"
                                                        : "text-red-500 border-red-500/30"
                                                )}
                                            >
                                                {entry.status === "accepted" ? t("accessLogs.acc") : t("accessLogs.rej")}
                                            </Badge>
                                        </TableCell>
                                        <TableCell>
                                            <span className="text-xs text-muted-foreground uppercase">{entry.network}</span>
                                        </TableCell>
                                        <TableCell>
                                            <button
                                                type="button"
                                                className="flex items-center gap-1 group cursor-pointer bg-transparent border-none p-0 text-start"
                                                onClick={() => copy(entry.domain)}
                                            >
                                                <span className="font-mono text-sm truncate max-w-[300px]" dir="ltr">{entry.domain}</span>
                                                <Copy className="w-3 h-3 text-muted-foreground/0 group-hover:text-muted-foreground transition-colors shrink-0" />
                                            </button>
                                        </TableCell>
                                        <TableCell className="font-mono text-xs text-muted-foreground">
                                            {entry.port}
                                        </TableCell>
                                        <TableCell className="hidden lg:table-cell">
                                            <button
                                                type="button"
                                                className="flex items-center gap-1 group cursor-pointer bg-transparent border-none p-0 text-start"
                                                onClick={() => copy(entry.email)}
                                            >
                                                <span className="font-mono text-xs text-muted-foreground truncate max-w-[180px]" dir="ltr">{entry.email}</span>
                                                <Copy className="w-3 h-3 text-muted-foreground/0 group-hover:text-muted-foreground transition-colors shrink-0" />
                                            </button>
                                        </TableCell>
                                    </TableRow>
                                ))
                            )}
                        </TableBody>
                    </Table>
                </div>

                {/* Footer */}
                {filteredEntries.length > 0 && (
                    <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
                        <span>
                            {filteredEntries.length !== entries.length
                                ? t("accessLogs.showingOf", { shown: filteredEntries.length, count: entries.length })
                                : t("accessLogs.showing", { count: filteredEntries.length })}
                        </span>
                        {isFetching && <span className="animate-pulse">{t("accessLogs.refreshing")}</span>}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
