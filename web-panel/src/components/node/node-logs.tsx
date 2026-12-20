import { useEffect, useState, useRef, useCallback, useMemo } from "react"
import { getApiBaseUrl } from '@/lib/config'
import { ReconnectingSSE } from '@/lib/realtime'
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    HiOutlineTerminal,
    HiOutlinePause,
    HiOutlinePlay,
    HiOutlineDownload,
    HiOutlineSearch,
    HiOutlineArrowsExpand,
    HiOutlineX,
} from "react-icons/hi"
import { cn } from "@/lib/utils"
import type { LogEntry } from "@/lib/types"
import { LEVEL_LABELS, formatTimestamp, type LogLevel } from "./log-format"
import { LogLine } from "./log-view"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { intlLocale } from "@/i18n/format"

interface NodeLogsProps {
    nodeId: number
    isOnline: boolean
}

type ConnectionStatus = "connecting" | "connected" | "disconnected" | "error"

const LINE_COUNT_OPTIONS = ["50", "100", "200", "500", "1000", "2000"]

const TIME_FILTER_OPTIONS = [
    { value: "0", label: "allTime" },
    { value: "60000", label: "last1m" },
    { value: "300000", label: "last5m" },
    { value: "900000", label: "last15m" },
    { value: "1800000", label: "last30m" },
    { value: "3600000", label: "last1h" },
]

export function NodeLogs({ nodeId, isOnline }: NodeLogsProps) {
    const { t } = useTranslation("node")
    const [logs, setLogs] = useState<LogEntry[]>([])
    const [status, setStatus] = useState<ConnectionStatus>("disconnected")
    const [isPaused, setIsPaused] = useState(false)
    const [isFullscreen, setIsFullscreen] = useState(false)
    const [tailCount, setTailCount] = useState("100")
    const [showTimestamps, setShowTimestamps] = useState(true)
    const [levelFilter, setLevelFilter] = useState("all")
    const [searchQuery, setSearchQuery] = useState("")
    const [timeFilter, setTimeFilter] = useState("0")

    const sseRef = useRef<ReconnectingSSE | null>(null)
    const logsEndRef = useRef<HTMLDivElement>(null)
    const bufferRef = useRef<LogEntry[]>([])
    const isPausedRef = useRef(isPaused)
    const maxLines = parseInt(tailCount)

    // Append logs, respecting max line count
    const appendLogs = useCallback(
        (newEntries: LogEntry[]) => {
            setLogs((prev) => {
                const combined = [...prev, ...newEntries]
                if (combined.length > maxLines) {
                    return combined.slice(combined.length - maxLines)
                }
                return combined
            })
        },
        [maxLines]
    )

    // Auto-scroll when not paused
    useEffect(() => {
        if (!isPaused && logsEndRef.current) {
            const viewport = logsEndRef.current.closest("[data-radix-scroll-area-viewport]")
            if (viewport) {
                viewport.scrollTop = viewport.scrollHeight
            } else {
                logsEndRef.current.scrollIntoView({ behavior: "auto", block: "nearest" })
            }
        }
    }, [logs, isPaused])

    // Keep isPausedRef in sync
    useEffect(() => {
        isPausedRef.current = isPaused
    }, [isPaused])

    // SSE connection management via ReconnectingSSE wrapper: exponential
    // backoff + jitter on errors, status transitions surfaced to the UI.
    useEffect(() => {
        if (!isOnline) {
            setStatus("disconnected")
            return
        }

        const url = `${getApiBaseUrl()}/api/v1/nodes/${nodeId}/logs/stream?tail=${tailCount}`
        const sse = new ReconnectingSSE({
            url,
            withCredentials: true,
            events: ["log", "error"],
            onStatus: (s) => {
                switch (s) {
                    case "connecting":
                    case "reconnecting":
                        setStatus("connecting")
                        break
                    case "connected":
                        setStatus("connected")
                        break
                    case "closed":
                        setStatus("disconnected")
                        break
                }
            },
            onMessage: (type, event) => {
                if (type === "log") {
                    let entry: LogEntry
                    try {
                        entry = JSON.parse(event.data)
                    } catch {
                        entry = {
                            timestamp: Date.now(),
                            level: "info",
                            log_type: "all",
                            message: event.data,
                            source: "",
                        }
                    }
                    if (isPausedRef.current) {
                        bufferRef.current.push(entry)
                    } else {
                        appendLogs([entry])
                    }
                } else if (type === "error") {
                    appendLogs([{
                        timestamp: Date.now(),
                        level: "error",
                        log_type: "error",
                        message: `--- ${event.data || i18n.t("node:logs.streamError")} ---`,
                        source: "system",
                    }])
                }
            },
        })
        sseRef.current = sse
        sse.start()

        return () => {
            sse.close()
            if (sseRef.current === sse) sseRef.current = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nodeId, isOnline, tailCount])

    // Flush buffer on resume
    const togglePause = useCallback(() => {
        setIsPaused((prev) => {
            if (prev) {
                // Resuming — flush buffer
                const buffered = bufferRef.current.splice(0)
                if (buffered.length > 0) {
                    appendLogs(buffered)
                }
            }
            return !prev
        })
    }, [appendLogs])

    // When tailCount changes, clear logs (connection will reconnect via useEffect)
    useEffect(() => {
        setLogs([])
        bufferRef.current = []
    }, [tailCount])

    // Filtered logs
    const filteredLogs = useMemo(() => {
        let result = logs

        // Level filter
        if (levelFilter !== "all") {
            result = result.filter((l) => l.level === levelFilter)
        }

        // Time filter
        const timeMs = parseInt(timeFilter)
        if (timeMs > 0) {
            const cutoff = Date.now() - timeMs
            result = result.filter((l) => l.timestamp >= cutoff)
        }

        // Search filter
        if (searchQuery) {
            const q = searchQuery.toLowerCase()
            result = result.filter((l) => l.message.toLowerCase().includes(q))
        }

        return result
    }, [logs, levelFilter, timeFilter, searchQuery])

    // Download handler
    const handleDownload = useCallback(() => {
        const lines = filteredLogs.map((l) => {
            const ts = formatTimestamp(l.timestamp)
            return `${ts}  [${LEVEL_LABELS[l.level as LogLevel] || l.level}]  ${l.message}`
        })
        const blob = new Blob([lines.join("\n")], { type: "text/plain" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `node-${nodeId}-logs-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.log`
        a.click()
        URL.revokeObjectURL(url)
    }, [filteredLogs, nodeId])

    const toggleFullscreen = () => setIsFullscreen(!isFullscreen)

    return (
        <Card
            className={cn(
                "flex flex-col bg-card border-white/5 transition-all duration-200",
                isFullscreen
                    ? "fixed inset-0 z-50 h-screen rounded-none bg-background/95 backdrop-blur-xl"
                    : "h-[600px]"
            )}
        >
            <CardHeader className="border-b bg-muted/10 py-3 space-y-3">
                {/* Title row */}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <HiOutlineTerminal className="w-5 h-5" />
                            {t("logs.title")}
                        </CardTitle>
                        <Badge
                            variant="outline"
                            className={cn(
                                "font-mono text-xs capitalize",
                                status === "connected"
                                    ? "bg-green-500/10 text-green-500 border-green-500/20"
                                    : status === "connecting"
                                      ? "bg-yellow-500/10 text-yellow-500 border-yellow-500/20"
                                      : "bg-red-500/10 text-red-500 border-red-500/20"
                            )}
                        >
                            <span
                                className={cn(
                                    "w-1.5 h-1.5 rounded-full me-1.5",
                                    status === "connected"
                                        ? "bg-green-500 animate-pulse"
                                        : status === "connecting"
                                          ? "bg-yellow-500 animate-pulse"
                                          : "bg-red-500"
                                )}
                            />
                            {t(`logs.status.${status}`)}
                        </Badge>
                        {isPaused && (
                            <Badge variant="outline" className="bg-yellow-500/10 text-yellow-500 border-yellow-500/20 text-xs">
                                {bufferRef.current.length > 0 ? t("logs.pausedBuffered", { count: bufferRef.current.length }) : t("logs.paused")}
                            </Badge>
                        )}
                    </div>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={toggleFullscreen}
                        className="h-8 w-8 p-0"
                        title={isFullscreen ? t("logs.exitFullscreen") : t("logs.fullscreen")}
                    >
                        {isFullscreen ? <HiOutlineX className="w-4 h-4" /> : <HiOutlineArrowsExpand className="w-4 h-4" />}
                    </Button>
                </div>

                {/* Controls row */}
                <div className="flex flex-wrap items-center gap-3 text-sm">
                    {/* Line count */}
                    <div className="flex items-center gap-1.5">
                        <Label className="text-xs text-muted-foreground whitespace-nowrap">{t("logs.lines")}</Label>
                        <Select value={tailCount} onValueChange={setTailCount}>
                            <SelectTrigger className="h-7 w-[112px] text-xs">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {LINE_COUNT_OPTIONS.map((o) => (
                                    <SelectItem key={o} value={o}>
                                        {t("logs.lineCount", { count: Number(o), n: Number(o).toLocaleString(intlLocale()) })}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Time filter */}
                    <div className="flex items-center gap-1.5">
                        <Label className="text-xs text-muted-foreground whitespace-nowrap">{t("logs.since")}</Label>
                        <Select value={timeFilter} onValueChange={setTimeFilter}>
                            <SelectTrigger className="h-7 w-[120px] text-xs">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {TIME_FILTER_OPTIONS.map((o) => (
                                    <SelectItem key={o.value} value={o.value}>
                                        {t(`logs.time.${o.label}`)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Timestamps toggle */}
                    <div className="flex items-center gap-1.5">
                        <Switch id="timestamps" checked={showTimestamps} onCheckedChange={setShowTimestamps} className="scale-75" />
                        <Label htmlFor="timestamps" className="text-xs text-muted-foreground cursor-pointer">
                            {t("logs.timestamps")}
                        </Label>
                    </div>

                    {/* Level filter */}
                    <div className="flex items-center gap-1.5">
                        <Label className="text-xs text-muted-foreground whitespace-nowrap">{t("logs.level")}</Label>
                        <Select value={levelFilter} onValueChange={setLevelFilter}>
                            <SelectTrigger className="h-7 w-[100px] text-xs">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">{t("cores.all")}</SelectItem>
                                <SelectItem value="info">{t("settings.levels.info")}</SelectItem>
                                <SelectItem value="warning">{t("settings.levels.warning")}</SelectItem>
                                <SelectItem value="error">{t("settings.levels.error")}</SelectItem>
                                <SelectItem value="debug">{t("settings.levels.debug")}</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Search */}
                    <div className="relative flex-1 min-w-[150px]">
                        <HiOutlineSearch className="absolute start-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                        <Input
                            placeholder={t("logs.search")}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="h-7 ps-7 text-xs"
                        />
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1.5">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={togglePause}
                            className="h-7 gap-1.5 text-xs px-2.5"
                        >
                            {isPaused ? (
                                <>
                                    <HiOutlinePlay className="w-3.5 h-3.5 rtl:-scale-x-100" /> {t("logs.resume")}
                                </>
                            ) : (
                                <>
                                    <HiOutlinePause className="w-3.5 h-3.5" /> {t("logs.pause")}
                                </>
                            )}
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={handleDownload}
                            className="h-7 gap-1.5 text-xs px-2.5"
                            disabled={filteredLogs.length === 0}
                        >
                            <HiOutlineDownload className="w-3.5 h-3.5" /> {t("logs.download")}
                        </Button>
                    </div>
                </div>
            </CardHeader>

            <CardContent className="p-0 flex-1 bg-black/95 font-mono text-xs text-green-400 overflow-hidden relative">
                <ScrollArea className="h-full w-full">
                    <div className="p-3 space-y-0" dir="ltr">
                        {filteredLogs.length === 0 && status === "connected" && (
                            <div className="flex flex-col items-center justify-center text-muted-foreground opacity-50 space-y-2 py-12">
                                <div className="animate-pulse">
                                    {searchQuery || levelFilter !== "all" || timeFilter !== "0"
                                        ? t("logs.noMatch")
                                        : t("logs.waiting")}
                                </div>
                            </div>
                        )}
                        {filteredLogs.length === 0 && status === "disconnected" && (
                            <p className="text-gray-500 italic py-12 text-center" dir="auto">{t("logs.offline")}</p>
                        )}
                        {filteredLogs.map((log, i) => (
                            <LogLine
                                key={i}
                                time={showTimestamps ? log.timestamp : undefined}
                                level={log.level}
                                message={log.message}
                                query={searchQuery}
                            />
                        ))}
                        <div ref={logsEndRef} />
                    </div>
                </ScrollArea>
                {isPaused && (
                    <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-yellow-500/90 text-black px-4 py-1.5 rounded-full text-xs font-bold shadow-lg">
                        {t("logs.pausedOverlay")} {bufferRef.current.length > 0 && t("logs.bufferedOverlay", { count: bufferRef.current.length })}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
