import { useEffect } from "react"
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from "framer-motion"
import { useParams } from "react-router"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { useTheme } from "@/components/providers/theme-provider"
import { useSubPanel, AuthRequiredError, SubPanelNotFoundError } from "@/lib/queries/use-sub-panel"
// import { ChatWidget } from "@/components/sub-panel/chat-widget"
import { useSubPanelEvents } from "@/lib/hooks/use-sub-panel-events"
import { PanelHeader } from "@/components/sub-panel/panel-header"
import { PasswordGate } from "@/components/sub-panel/password-gate"
import { StatusBadges } from "@/components/sub-panel/status-banner"
import { StatsGrid } from "@/components/sub-panel/stats-grid"
import { ServerList } from "@/components/sub-panel/server-list"
import { WgDevices } from "@/components/sub-panel/wg-devices"
import { CoreConfigCard } from "@/components/sub-panel/core-config-card"
import { TelegramChatId } from "@/components/sub-panel/telegram-chat-id"
import { PanelSkeleton } from "@/components/sub-panel/panel-skeleton"
import { DataForecast } from "@/components/sub-panel/data-forecast"
import { UsageHeatmap } from "@/components/sub-panel/usage-heatmap"
import { cn, copyToClipboard } from "@/lib/utils"
import { Card, CardContent } from "@/components/ui/card"
import { AlertCircle, Copy, LinkIcon, Monitor, Wifi } from "lucide-react"
import { toast } from "@/lib/toast"
import { useQueryClient } from "@tanstack/react-query"
import { useIpGeolocation } from "@/lib/hooks/use-ip-geolocation"
import { NetworkConstellationBg } from "@/components/sub-panel/backgrounds/network-constellation"
import { useMaintenanceStatus } from "@/hooks/use-maintenance-status"
import { MaintenanceBanner } from "@/components/maintenance/maintenance-banner"
import { UsageTrendChart } from "@/components/sub-panel/usage-trend-chart"
import { compactRemaining, hasEndDate, hasEnded, relativeAgo, timeTone, wholeDaysLeft } from "@/components/sub-panel/plan-state"
import type { SubPanelData } from "@/lib/types/sub-panel"

const CONFIG_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/

function onlineLabel(data: SubPanelData): string {
    if (data.is_online) {
        // online_count counts server entries (one per host), not devices.
        const wg = data.online_devices ?? []
        const devices = wg.length + (data.online_ips?.length ?? 0)
        if (devices > 1) return i18n.t("customer:header.onlineDevices", { count: devices })
        return wg.length === 1 ? i18n.t("customer:header.onlineDevice", { label: wg[0].label }) : i18n.t("customer:header.onlineNow")
    }
    if (data.last_active_at) return i18n.t("customer:header.lastOnline", { time: relativeAgo(new Date(data.last_active_at).getTime()) })
    return i18n.t("customer:header.notConnected")
}

/** "2 days", or "23h" under a day — a plan with 23 hours left may end tomorrow. */
function endsInLabel(data: SubPanelData): string {
    const days = wholeDaysLeft(data)
    return days >= 1 ? i18n.t("customer:header.days", { count: days }) : compactRemaining(data)
}

function InvalidUuidView() {
    const { t } = useTranslation("customer")
    return (
        <div className="min-h-screen bg-background">
            <PanelHeader />
            <main className="max-w-2xl md:max-w-3xl mx-auto px-4 md:px-6 py-4">
                <div className="flex flex-col items-center justify-center py-20 text-center space-y-3">
                    <LinkIcon className="h-10 w-10 text-muted-foreground/50" />
                    <h2 className="text-lg font-semibold">{t("page.invalidTitle")}</h2>
                    <p className="text-sm text-muted-foreground max-w-sm">
                        {t("page.invalidDescription")}
                    </p>
                </div>
            </main>
        </div>
    )
}

function SubPanelContent({ uuid }: { uuid: string }) {
    const { t } = useTranslation("customer")
    const { data, isLoading, error, refetch } = useSubPanel(uuid)
    const queryClient = useQueryClient()
    const eventStatus = useSubPanelEvents(uuid, { enabled: !!data })

    // Fallback: while the SSE stream is not open, poll every 15s so data never
    // silently freezes. `hasData` is a stable boolean so this effect only
    // re-runs when the connection state changes (not on every tick).
    const hasData = !!data
    useEffect(() => {
        if (eventStatus === "open" || !hasData) return
        const id = setInterval(() => refetch(), 15_000)
        return () => clearInterval(id)
    }, [eventStatus, hasData, refetch])
    const reducedMotion = useReducedMotion()
    const { data: geoData } = useIpGeolocation(uuid, data?.online_ips)
    const { data: maintenance } = useMaintenanceStatus(uuid)
    const isUnderMaintenance = !!maintenance?.active
    const { setTheme } = useTheme()

    // Default to dark mode on public subscription page unless the visitor
    // already picked a theme (localStorage value other than "system").
    useEffect(() => {
        const stored = localStorage.getItem("theme")
        if (!stored || stored === "system") {
            setTheme("dark")
        }
    }, [setTheme])

    // index.html ships the admin-panel title; this page is customer-facing.
    const pageLabel = data?.label
    useEffect(() => {
        document.title = pageLabel ? t("page.documentTitleLabel", { label: pageLabel }) : t("page.documentTitle")
    }, [pageLabel, t])

    const isAuthRequired = error instanceof AuthRequiredError
    const authLabel = isAuthRequired ? error.label : ""

    if (isAuthRequired) {
        return (
            <PasswordGate
                uuid={uuid}
                label={authLabel}
                onAuthenticated={() => {
                    queryClient.removeQueries({ queryKey: ["sub-panel", uuid] })
                    refetch()
                }}
            />
        )
    }

    const containerVariants = {
        hidden: { opacity: 0 },
        visible: {
            opacity: 1,
            transition: { staggerChildren: 0.08 },
        },
    }

    const itemVariants = reducedMotion
        ? {
            hidden: { opacity: 0 },
            visible: {
                opacity: 1,
                transition: { duration: 0.15 },
            },
        }
        : {
            hidden: { opacity: 0, y: 12, scale: 0.98 },
            visible: {
                opacity: 1,
                y: 0,
                scale: 1,
                transition: { type: "spring" as const, stiffness: 300, damping: 24 },
            },
        }

    const scrollRevealProps = reducedMotion
        ? {
            initial: { opacity: 0 } as const,
            whileInView: { opacity: 1 } as const,
            viewport: { once: true } as const,
            transition: { duration: 0.15 },
        }
        : {
            initial: { opacity: 0, y: 20 } as const,
            whileInView: { opacity: 1, y: 0 } as const,
            viewport: { once: true, margin: "-50px" } as const,
            transition: { type: "spring" as const, stiffness: 300, damping: 24 },
        }

    return (
        <div className="min-h-screen bg-background relative overflow-x-hidden">
            <NetworkConstellationBg />

            <PanelHeader />

            {/* pb clears the fixed 56px support button (bottom-6 end-6) plus the
                home-indicator inset, so the last card is never sitting under it. */}
            <main className="relative z-[1] max-w-2xl md:max-w-3xl mx-auto px-4 md:px-6 pt-4 md:pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] space-y-3 md:space-y-4">
                <AnimatePresence mode="wait">
                    {isLoading && (
                        <motion.div
                            key="skeleton"
                            initial={{ opacity: 1 }}
                            exit={reducedMotion
                                ? { opacity: 0, transition: { duration: 0.15 } }
                                : { opacity: 0, scale: 0.98, transition: { duration: 0.2 } }
                            }
                        >
                            <PanelSkeleton />
                        </motion.div>
                    )}

                    {error && !isLoading && (
                        <motion.div
                            key="error"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex flex-col items-center justify-center py-20 text-center space-y-3"
                        >
                            <AlertCircle className="h-10 w-10 text-muted-foreground/50" />
                            {error instanceof SubPanelNotFoundError ? (
                                <>
                                    <h2 className="text-lg font-semibold">{t("page.notFoundTitle")}</h2>
                                    <p className="text-sm text-muted-foreground max-w-sm">
                                        {t("page.notFoundDescription")}
                                    </p>
                                </>
                            ) : (
                                <>
                                    <h2 className="text-lg font-semibold">{t("page.loadErrorTitle")}</h2>
                                    <p className="text-sm text-muted-foreground max-w-sm">
                                        {t("page.loadErrorDescription")}
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => refetch()}
                                        className="mt-1 inline-flex items-center gap-1.5 h-9 px-4 text-sm font-medium rounded-md bg-muted/50 hover:bg-muted transition-colors"
                                    >
                                        {t("page.retry")}
                                    </button>
                                </>
                            )}
                        </motion.div>
                    )}

                    {data && !isLoading && (
                        <motion.div
                            key="content"
                            className="space-y-3 md:space-y-4"
                            variants={containerVariants}
                            initial="hidden"
                            animate="visible"
                        >
                            {/* Maintenance banner */}
                            <MaintenanceBanner status={maintenance} />

                            {/* Subscription header. Plan state (billing) and connection
                                state (right now) are still distinct facts, but they read
                                fine on one metadata line — stacking them cost four rows
                                before the first real content. */}
                            <motion.div variants={itemVariants} className="flex items-start justify-between gap-2">
                                <div className="min-w-0 space-y-0.5">
                                    <h1 className="text-lg md:text-xl font-bold tracking-tight truncate" dir="auto">{data.label}</h1>
                                    <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                                        {data.plan_name && data.plan_name !== data.label && (
                                            <>
                                                <span className="truncate" dir="auto">{data.plan_name}</span>
                                                <span aria-hidden>·</span>
                                            </>
                                        )}
                                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                            <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
                                                {data.is_online && (
                                                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                                                )}
                                                <span className={cn(
                                                    "relative inline-flex h-2 w-2 rounded-full",
                                                    data.is_online ? "bg-emerald-500" : "bg-muted-foreground/60"
                                                )} />
                                            </span>
                                            {onlineLabel(data)}
                                        </span>
                                    </div>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0">
                                    <StatusBadges
                                        status={data.status}
                                        endsIn={data.status === "active" && hasEndDate(data) && !hasEnded(data) && timeTone(data) !== "emerald"
                                            ? endsInLabel(data)
                                            : undefined}
                                    />
                                    <button
                                        type="button"
                                        aria-label={t("header.copyLink")}
                                        title={t("header.copyLink")}
                                        onClick={async () => {
                                            const ok = await copyToClipboard(data.subscription_url)
                                            if (ok) toast.success(t("header.linkCopied"))
                                            else toast.error(t("header.copyFailedManual"))
                                        }}
                                        className="grid place-items-center size-11 -me-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                                    >
                                        <Copy className="w-4 h-4" />
                                    </button>
                                </div>
                            </motion.div>

                            {/* Stats */}
                            <motion.div variants={itemVariants}>
                                <StatsGrid data={data} uuid={uuid} />
                            </motion.div>

                            {/* Server List — WireGuard and the SSH/MTProto tunnels get their
                                own cards below. Hide the list only when those are all the sub
                                has, so it doesn't show a misleading "No servers linked". */}
                            {(() => {
                                const servers = data.servers ?? []
                                const coreTunnels = data.core_tunnels ?? []
                                const hasWg = servers.some((s) => s.protocol === "WIREGUARD")
                                const hasOther = servers.some((s) => s.protocol !== "WIREGUARD")
                                const showServerList = hasOther || (!hasWg && coreTunnels.length === 0)
                                return (
                                    <>
                                        {showServerList && (
                                            <motion.div variants={itemVariants}>
                                                <ServerList
                                                    servers={servers}
                                                    uuid={uuid}
                                                    subscriptionUrl={data.subscription_url}
                                                    label={data.label}
                                                />
                                            </motion.div>
                                        )}
                                        {hasWg && (
                                            <motion.div variants={itemVariants}>
                                                <WgDevices uuid={uuid} onlineIds={data.online_devices?.map((d) => d.id) ?? []} />
                                            </motion.div>
                                        )}
                                        {coreTunnels.map((tunnel, i) => (
                                            <motion.div key={`${tunnel.protocol}-${tunnel.node_name}-${i}`} variants={itemVariants}>
                                                <CoreConfigCard
                                                    protocol={tunnel.protocol}
                                                    content={tunnel.content}
                                                    nodeName={tunnel.node_name}
                                                    dataUsedDisplay={tunnel.data_used_display}
                                                />
                                            </motion.div>
                                        ))}
                                    </>
                                )
                            })()}

                            {/* Connected IPs */}
                            {data.online_ips && data.online_ips.length > 0 && (
                                <>
                                    <motion.div {...scrollRevealProps}>
                                        <Card className="border-border/50 bg-card py-0 gap-0">
                                            <CardContent className="p-3.5 sm:p-4 md:p-5 space-y-2">
                                                <div className="flex items-center justify-between">
                                                    <div className="flex items-center gap-2">
                                                        <Wifi className="w-4 h-4 text-emerald-400" />
                                                        <h2 className="text-sm font-medium text-muted-foreground">
                                                            {t("ips.title")} <span className="font-semibold text-foreground">{data.online_ips.length}</span>
                                                        </h2>
                                                    </div>
                                                    {data.online_ips.length > 1 && (
                                                        <button
                                                            type="button"
                                                            className="flex items-center gap-1.5 min-h-11 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                                                            onClick={async () => {
                                                                const allIPs = data.online_ips!.join("\n")
                                                                const ok = await copyToClipboard(allIPs)
                                                                if (ok) toast.success(t("ips.copiedAll", { count: data.online_ips!.length }))
                                                                else toast.error(t("ips.copyFailed"))
                                                            }}
                                                        >
                                                            <Copy className="w-3 h-3" />
                                                            {t("ips.copyAll")}
                                                        </button>
                                                    )}
                                                </div>
                                                <div className="space-y-0.5 max-h-48 overflow-y-auto">
                                                    {data.online_ips.map((ip) => (
                                                        <button
                                                            key={ip}
                                                            type="button"
                                                            className="w-full flex items-center justify-between min-h-11 px-2 rounded-md hover:bg-muted/50 active:bg-muted/70 transition-colors cursor-pointer text-start group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                                                            onClick={async () => {
                                                                const ok = await copyToClipboard(ip)
                                                                if (ok) toast.success(t("ips.copied", { ip }))
                                                                else toast.error(t("ips.copyFailed"))
                                                            }}
                                                        >
                                                            <div className="flex items-center gap-2 min-w-0">
                                                                <Monitor className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                                                                <span className="text-sm font-mono truncate" dir="ltr">{ip}</span>
                                                                {geoData?.[ip] && (
                                                                    <span className="text-xs text-muted-foreground shrink-0 flex items-center gap-1">
                                                                        <span>{geoData[ip].flag}</span>
                                                                        <span className="hidden sm:inline">{geoData[ip].city}</span>
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <Copy className="w-3.5 h-3.5 shrink-0 ms-2 text-muted-foreground/60 group-hover:text-foreground transition-colors" />
                                                        </button>
                                                    ))}
                                                </div>
                                            </CardContent>
                                        </Card>
                                    </motion.div>
                                </>
                            )}

                            {/* Data Forecast */}
                            {!data.is_unlimited && (
                                <motion.div {...scrollRevealProps}>
                                    <DataForecast data={data} uuid={uuid} />
                                </motion.div>
                            )}

                            {/* Busiest hours */}
                            <motion.div {...scrollRevealProps}>
                                <UsageHeatmap uuid={uuid} />
                            </motion.div>

                            {/* Daily usage (up/down split, 7d or 30d) */}
                            <motion.div {...scrollRevealProps}>
                                <UsageTrendChart uuid={uuid} />
                            </motion.div>

                            {/* Telegram Chat ID (at end) */}
                            <motion.div {...scrollRevealProps}>
                                <TelegramChatId uuid={uuid} currentChatId={data.telegram_chat_id} connectedViaAccount={data.telegram_connected} botUsername={data.telegram_bot_username} />
                            </motion.div>

                            {/* Footer — reflects real SSE connection state. It sits at the
                                very bottom, where the shared -50px viewport margin can never
                                be satisfied, so it reveals on its own terms or it never
                                appears at all. */}
                            <motion.div
                                initial={{ opacity: 0 }}
                                whileInView={{ opacity: 1 }}
                                viewport={{ once: true }}
                                transition={{ duration: 0.2 }}
                                className="flex items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground"
                            >
                                {eventStatus === "open" ? (
                                    <>
                                        <motion.span
                                            className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500"
                                            animate={reducedMotion ? undefined : { opacity: [0.4, 1, 0.4] }}
                                            transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
                                        />
                                        {t("footer.live")}
                                    </>
                                ) : eventStatus === "connecting" ? (
                                    <>
                                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                                        {t("footer.connecting")}
                                    </>
                                ) : (
                                    <>
                                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-zinc-500" />
                                        {t("footer.paused")}
                                    </>
                                )}
                            </motion.div>

                            {/* {data.chat_enabled && <ChatWidget uuid={uuid} />} */}
                        </motion.div>
                    )}
                </AnimatePresence>
            </main>
        </div>
    )
}

export default function SubPanelPage() {
    const { uuid } = useParams<{ uuid: string }>()

    if (!uuid || !CONFIG_ID_REGEX.test(uuid)) {
        return <InvalidUuidView />
    }

    // The cards, the password form and the dialogs move by themselves; this keeps all of them still.
    return (
        <MotionConfig reducedMotion="user">
            <SubPanelContent uuid={uuid} />
        </MotionConfig>
    )
}
