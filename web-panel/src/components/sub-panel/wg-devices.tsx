import { useEffect, useState } from "react"
import { QRCodeSVG } from "qrcode.react"
import { motion } from "framer-motion"
import { Check, Copy, Download, Ellipsis, Plus, QrCode, RotateCw, ShieldCheck, Smartphone, Trash2 } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { ConfirmDialogProvider, useConfirm } from "@/components/ui/confirm-dialog"
import { toast } from "@/lib/toast"
import { cn, copyToClipboard } from "@/lib/utils"
import { useTranslation } from "react-i18next"
import {
    ApiError,
    useAddWgDevice,
    useRemoveWgDevice,
    useRotateWgDevice,
    useWgDeviceConfig,
    useWgDevices,
    useWgServers,
} from "@/lib/queries/use-wg-devices"
import type { WgDevice, WgServerOption } from "@/lib/types/sub-panel"
import { relativeAgo, shortDate } from "./plan-state"

function fmtBytes(n: number): string {
    if (!n || n < 0) return "0 B"
    if (n < 1024) return `${n} B`
    const u = ["KB", "MB", "GB", "TB"]
    let v = n / 1024
    let i = 0
    while (v >= 1024 && i < u.length - 1) {
        v /= 1024
        i++
    }
    return `${v.toFixed(1)} ${u[i]}`
}

function flagEmoji(cc: string): string {
    if (!cc || cc.length !== 2) return "🌍"
    const up = cc.toUpperCase()
    return String.fromCodePoint(0x1f1e6 + (up.charCodeAt(0) - 65)) + String.fromCodePoint(0x1f1e6 + (up.charCodeAt(1) - 65))
}

/** Endpoints are (inbound, host) pairs — the Select needs one string value. */
function endpointKey(inboundId: number, hostId?: number | null): string {
    return `${inboundId}:${hostId ?? 0}`
}

function serverKey(s: WgServerOption): string {
    return endpointKey(s.inbound_id, s.host_id)
}

/** Node name, plus whatever distinguishes this host from the node's others. */
function serverLabel(s: WgServerOption): string {
    const detail = s.label || (s.host_id ? s.endpoint : "")
    return detail ? `${s.node_name} — ${detail}` : s.node_name
}

function confFilename(label: string): string {
    return `${(label || "wireguard").replace(/[^a-zA-Z0-9_-]+/g, "_")}.conf`
}

function downloadConf(filename: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
}

// ConfigReveal shows a device's .conf. `fresh` marks a just-created/rotated
// config (the previous one, if any, is now dead); a re-download of an existing
// device changes nothing, so it gets the quieter notice.
function ConfigReveal({
    label,
    conf,
    fresh,
    onClose,
}: {
    label: string
    conf: string
    fresh: boolean
    onClose: () => void
}) {
    const { t } = useTranslation("customer")
    const [copied, setCopied] = useState(false)
    const copy = async () => {
        const ok = await copyToClipboard(conf)
        if (!ok) {
            toast.error(t("header.copyFailedManual"))
            return
        }
        setCopied(true)
        toast.success(t("wg.configCopied"))
        setTimeout(() => setCopied(false), 2000)
    }
    return (
        <Card className="border-emerald-500/30 bg-emerald-500/[0.04] py-0 gap-0">
            <CardContent className="flex flex-col items-center gap-3 p-4">
                <p className={cn("text-center text-xs", fresh ? "text-amber-500" : "text-muted-foreground")}>
                    {fresh
                        ? t("wg.freshNotice")
                        : t("wg.privateNotice")}
                </p>
                <div className="rounded-lg bg-white p-3">
                    <QRCodeSVG value={conf} size={200} level="M" bgColor="#ffffff" fgColor="#000000" />
                </div>
                <div className="grid w-full grid-cols-2 gap-2">
                    <Button variant="outline" className="w-full" onClick={copy}>
                        {copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4" />}
                        {copied ? t("servers.copiedShort") : t("wg.copyConfig")}
                    </Button>
                    <Button variant="outline" className="w-full" onClick={() => downloadConf(confFilename(label), conf)}>
                        <Download className="size-4" /> {t("wg.downloadConf")}
                    </Button>
                </div>
                <Button className="w-full" onClick={onClose}>
                    {t("wg.done")}
                </Button>
            </CardContent>
        </Card>
    )
}

function AddDeviceSheet({
    open,
    onOpenChange,
    servers,
    pending,
    onCreate,
}: {
    open: boolean
    onOpenChange: (v: boolean) => void
    servers: WgServerOption[]
    pending: boolean
    onCreate: (label: string, server?: WgServerOption) => void
}) {
    const { t } = useTranslation("customer")
    const multi = servers.length > 1
    const [name, setName] = useState("")
    const [selected, setSelected] = useState<string | undefined>(undefined)

    // Reset fields each time the sheet opens; default to the first endpoint.
    useEffect(() => {
        if (open) {
            setName("")
            setSelected(servers[0] ? serverKey(servers[0]) : undefined)
        }
    }, [open, servers])

    const selectedServer = servers.find((s) => serverKey(s) === selected) ?? servers[0]

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="bottom" className="rounded-t-2xl">
                <SheetHeader className="pb-1">
                    <SheetTitle className="text-[15px]">{t("wg.addTitle")}</SheetTitle>
                    <SheetDescription className="text-xs">
                        {t("wg.addDescription")}
                    </SheetDescription>
                </SheetHeader>

                <div className="space-y-4 px-4 pb-6">
                    <div className="space-y-1.5">
                        <Label htmlFor="wg-device-name" className="text-xs text-muted-foreground">
                            {t("wg.nameLabel")}
                        </Label>
                        <Input
                            id="wg-device-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder={t("wg.namePlaceholder")}
                            maxLength={48}
                            autoComplete="off"
                        />
                    </div>

                    {multi && (
                        <div className="space-y-1.5">
                            <Label className="text-xs text-muted-foreground">{t("wg.server")}</Label>
                            <Select value={selected} onValueChange={setSelected}>
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder={t("wg.chooseServer")} />
                                </SelectTrigger>
                                <SelectContent>
                                    {servers.map((s) => (
                                        <SelectItem key={serverKey(s)} value={serverKey(s)}>
                                            {flagEmoji(s.country_code)} {serverLabel(s)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {selectedServer?.endpoint && (
                                <p className="text-[12px] text-muted-foreground font-mono" dir="ltr">
                                    {selectedServer.endpoint}
                                </p>
                            )}
                        </div>
                    )}

                    <Button
                        className="w-full"
                        disabled={pending || servers.length === 0}
                        onClick={() => onCreate(name.trim(), selectedServer)}
                    >
                        {pending ? t("wg.creating") : t("wg.createConfig")}
                    </Button>
                </div>
            </SheetContent>
        </Sheet>
    )
}

/** Only an exception earns a pill; every working device was "active". */
function StatusBadge({ status }: { status: string }) {
    const { t } = useTranslation("customer")
    if (status === "active") return null
    return (
        <Badge variant="outline" className="h-5 px-1.5 text-xs font-semibold text-muted-foreground border-border">
            {status ? t(`wg.status.${status}`, { defaultValue: status }) : t("wg.status.disabled")}
        </Badge>
    )
}

/** `online` comes from the panel API, so it matches the header's "Online now". */
function LastSeen({ online, lastSeen }: { online: boolean; lastSeen?: string | null }) {
    const { t } = useTranslation("customer")
    return (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
                className={cn("h-2 w-2 shrink-0 rounded-full", online ? "bg-emerald-500" : "bg-muted-foreground/50")}
                aria-hidden
            />
            {online
                ? t("header.onlineNow")
                : lastSeen
                  ? t("wg.lastSeen", { time: relativeAgo(new Date(lastSeen).getTime()) })
                  : t("header.notConnected")}
        </div>
    )
}

function WgDevicesInner({ uuid, onlineIds }: { uuid: string; onlineIds: number[] }) {
    const { t } = useTranslation("customer")
    const confirm = useConfirm()
    const devicesQ = useWgDevices(uuid, true)
    const serversQ = useWgServers(uuid, true)
    const add = useAddWgDevice(uuid)
    const rotate = useRotateWgDevice(uuid)
    const remove = useRemoveWgDevice(uuid)
    const showConfig = useWgDeviceConfig(uuid)

    const [reveal, setReveal] = useState<{ label: string; conf: string; fresh: boolean } | null>(null)
    const [sheetOpen, setSheetOpen] = useState(false)

    const list = devicesQ.data?.devices ?? []
    const max = devicesQ.data?.max_devices ?? 0
    const used = devicesQ.data?.used ?? list.length
    const servers = serversQ.data ?? []
    const multi = servers.length > 1
    // Devices map back to the endpoint they were provisioned for — (inbound, host).
    const srvByEndpoint = new Map(servers.map((s) => [serverKey(s), s]))
    const full = max > 0 && used >= max

    const onCreate = async (label: string, server?: WgServerOption) => {
        try {
            const res = await add.mutateAsync(
                server ? { inbound_id: server.inbound_id, host_id: server.host_id, label } : { label }
            )
            setReveal({ label: res.device.label || label || "wireguard", conf: res.config, fresh: true })
            setSheetOpen(false)
            toast.success(t("wg.added"))
        } catch (e) {
            if (e instanceof ApiError && e.status === 409) {
                toast.error(t("wg.limitReached"))
            } else {
                toast.error(t("wg.addFailed"))
            }
        }
    }

    /** The device's current config, or null after telling the user why not. */
    const fetchConfig = async (d: WgDevice): Promise<string | null> => {
        try {
            return (await showConfig.mutateAsync(d.id)).config
        } catch (e) {
            if (e instanceof ApiError && e.status === 409) {
                toast.error(t("wg.predates"))
            } else {
                toast.error(t("wg.loadFailed"))
            }
            return null
        }
    }

    // Re-download: the device keeps working, so no confirm — unlike rotate.
    const onShow = async (d: WgDevice) => {
        const conf = await fetchConfig(d)
        if (conf) setReveal({ label: d.label, conf, fresh: false })
    }

    const onDownload = async (d: WgDevice) => {
        const conf = await fetchConfig(d)
        if (conf) downloadConf(confFilename(d.label), conf)
    }

    const onRotate = async (d: WgDevice) => {
        const ok = await confirm({
            title: t("wg.rotateTitle"),
            description: t("wg.rotateDescription", { label: d.label }),
            confirmLabel: t("wg.rotateConfirm"),
            variant: "warning",
        })
        if (!ok) return
        try {
            const res = await rotate.mutateAsync(d.id)
            setReveal({ label: d.label, conf: res.config, fresh: true })
            toast.success(t("wg.rotated"))
        } catch {
            toast.error(t("wg.rotateFailed"))
        }
    }

    const onRemove = async (d: WgDevice) => {
        const ok = await confirm({
            title: t("wg.removeTitle"),
            description: t("wg.removeDescription", { label: d.label }),
            confirmLabel: t("wg.removeConfirm"),
            variant: "destructive",
        })
        if (!ok) return
        try {
            await remove.mutateAsync(d.id)
            toast.success(t("wg.removed"))
        } catch {
            toast.error(t("wg.removeFailed"))
        }
    }

    const loading = devicesQ.isLoading || serversQ.isLoading

    return (
        <Card className="border-border/50 bg-card py-0 gap-0 overflow-hidden">
            <CardContent className="p-0">
                {/* Header */}
                <div className="flex items-center justify-between gap-2 px-3.5 md:px-4 pt-3 md:pt-3.5 pb-2 md:pb-2.5">
                    <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-emerald-400" />
                        <h2 className="text-sm font-medium text-muted-foreground">{t("wg.title")}</h2>
                    </div>
                    {!loading && (
                        <span className="text-xs text-muted-foreground">
                            {max > 0 ? t("wg.usedOf", { used, max }) : t("wg.usedCount", { used })}
                        </span>
                    )}
                </div>

                <div className="px-3.5 md:px-4 pb-3.5 md:pb-4 space-y-2.5">
                    {reveal && (
                        <ConfigReveal
                            label={reveal.label}
                            conf={reveal.conf}
                            fresh={reveal.fresh}
                            onClose={() => setReveal(null)}
                        />
                    )}

                    {loading ? (
                        <div className="space-y-2">
                            {[0, 1].map((i) => (
                                <div key={i} className="h-16 rounded-lg bg-muted/40 animate-pulse" />
                            ))}
                        </div>
                    ) : (
                        <>
                            {list.length === 0 && !reveal && (
                                <p className="text-sm text-muted-foreground py-1">
                                    {t("wg.empty")}
                                </p>
                            )}

                            <div className="space-y-2">
                                {list.map((d) => (
                                    <motion.div
                                        key={d.id}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ type: "spring", stiffness: 320, damping: 26 }}
                                        className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/20 p-3"
                                    >
                                        <div className="min-w-0 space-y-0.5">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <Smartphone className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                                <span className="text-sm font-medium truncate" dir="auto">{d.label}</span>
                                                <StatusBadge status={d.status} />
                                            </div>
                                            <LastSeen online={onlineIds.includes(d.id)} lastSeen={d.last_seen} />
                                            {multi &&
                                                (() => {
                                                    const s = srvByEndpoint.get(endpointKey(d.inbound_id, d.host_id))
                                                    if (!s) return null
                                                    return (
                                                        <div className="text-xs text-muted-foreground">
                                                            {flagEmoji(s.country_code)} {serverLabel(s)}
                                                        </div>
                                                    )
                                                })()}
                                            {/* Counted since the device was added, not per plan period. */}
                                            <div className="text-xs text-muted-foreground">
                                                {t("wg.usedSince", { amount: fmtBytes((d.up_bytes || 0) + (d.down_bytes || 0)), date: shortDate(new Date(d.created_at)) })}
                                            </div>
                                        </div>
                                        <div className="flex gap-1.5 shrink-0">
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                className="size-11"
                                                aria-label={t("wg.showConfig")}
                                                title={t("wg.showConfig")}
                                                disabled={showConfig.isPending}
                                                onClick={() => void onShow(d)}
                                            >
                                                <QrCode className="size-4" />
                                            </Button>
                                            {/* Regenerate and Remove break the device's config, so they
                                                sit one step away instead of beside Show config. */}
                                            <DropdownMenu modal={false}>
                                                <DropdownMenuTrigger asChild>
                                                    <Button
                                                        variant="outline"
                                                        size="icon"
                                                        className="size-11"
                                                        aria-label={t("wg.moreActions", { label: d.label })}
                                                    >
                                                        <Ellipsis className="size-4" />
                                                    </Button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent align="end" className="w-52">
                                                    <DropdownMenuItem
                                                        className="gap-2 min-h-10"
                                                        disabled={showConfig.isPending}
                                                        onSelect={() => void onDownload(d)}
                                                    >
                                                        <Download className="size-4" />
                                                        {t("wg.downloadConfig")}
                                                    </DropdownMenuItem>
                                                    <DropdownMenuItem
                                                        className="gap-2 min-h-10"
                                                        disabled={rotate.isPending}
                                                        onSelect={() => void onRotate(d)}
                                                    >
                                                        <RotateCw className="size-4" />
                                                        {t("wg.regenerateConfig")}
                                                    </DropdownMenuItem>
                                                    <DropdownMenuSeparator />
                                                    <DropdownMenuItem
                                                        className="gap-2 min-h-10 text-destructive focus:text-destructive"
                                                        disabled={remove.isPending}
                                                        onSelect={() => void onRemove(d)}
                                                    >
                                                        <Trash2 className="size-4" />
                                                        {t("wg.removeDevice")}
                                                    </DropdownMenuItem>
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        </div>
                                    </motion.div>
                                ))}
                            </div>

                            <Button
                                variant="success"
                                className="w-full h-11"
                                disabled={full || servers.length === 0}
                                onClick={() => setSheetOpen(true)}
                            >
                                <Plus className="size-4" />
                                {full ? t("wg.limitReached") : t("wg.addDevice")}
                                {!full && max > 0 && (
                                    <span className="font-normal text-muted-foreground">· {t("wg.slotsLeft", { count: max - used })}</span>
                                )}
                            </Button>
                            {full && (
                                <p className="text-center text-xs text-muted-foreground">
                                    {t("wg.fullHint")}
                                </p>
                            )}
                        </>
                    )}
                </div>
            </CardContent>

            {/* Add always opens the sheet so the user can name the device; the
                server picker only appears when there's more than one WG server. */}
            <AddDeviceSheet
                open={sheetOpen}
                onOpenChange={setSheetOpen}
                servers={servers}
                pending={add.isPending}
                onCreate={onCreate}
            />
        </Card>
    )
}

// WgDevices wraps the section in its own ConfirmDialogProvider because the public
// /sub/:uuid route (unlike the admin dashboard) doesn't mount one globally.
export function WgDevices({ uuid, onlineIds }: { uuid: string; onlineIds: number[] }) {
    return (
        <ConfirmDialogProvider>
            <WgDevicesInner uuid={uuid} onlineIds={onlineIds} />
        </ConfirmDialogProvider>
    )
}
