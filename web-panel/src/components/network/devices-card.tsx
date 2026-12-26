import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { EthernetPort, TriangleAlert, Wifi } from "lucide-react"
import { Loaded, Rows } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { InfoPopover } from "@/components/ui/info-popover"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { DeviceIcon } from "@/components/network/device-icon"
import { Section } from "@/components/router/parts"
import { useLANDevices, useSetDeviceLabel } from "@/lib/queries/use-network"
import { rateText } from "@/lib/net-format"
import { deviceName, lastSeenLabel } from "@/lib/network-labels"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { PanelMode } from "@/lib/types/setup"
import type { LANDevice } from "@/lib/types/network"

const GRID = "@min-[620px]:grid-cols-[32px_minmax(0,1fr)_128px_168px_84px]"

/** Who is on the home network. Advanced also lists who left, and what the card says about itself. */
export function DevicesCard({ mode }: { mode: PanelMode }) {
    const { t } = useTranslation("router")
    const full = mode === "advanced"
    const devices = useLANDevices()

    if (devices.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />
    const list = devices.data
    if (!list) {
        return (
            <Alert variant="warning">
                <TriangleAlert className="h-4 w-4" />
                <AlertDescription>{t("devices.readError")} {devices.error?.message}</AlertDescription>
            </Alert>
        )
    }

    const online = list.devices.filter((d) => d.online)
    const shown = full ? [...online, ...list.devices.filter((d) => !d.online)] : online
    return (
        <Loaded ready><Section
            title={t("devices.count", { count: online.length })}
            note={online.length > 0 && (
                <span className="flex items-center gap-1.5">
                    {t("devices.clickName")}
                    {full && <InfoPopover>{t("devices.lagInfo", { count: Math.round(list.offline_after_seconds / 60) })}</InfoPopover>}
                </span>
            )}
        >
            {(!list.leases_ok || !list.neighbours_ok) && (
                <Alert variant="warning" className="my-2">
                    <TriangleAlert className="h-4 w-4" />
                    <AlertDescription>{t(list.leases_ok ? "devices.neighboursError" : "devices.leasesError")}</AlertDescription>
                </Alert>
            )}
            {shown.length === 0
                ? <p className="py-6 text-text-secondary">{t("devices.empty")}</p>
                : (
                    <div className="@container">
                        <div aria-hidden className={cn("hidden gap-4 border-b border-border-subtle pb-2 text-sm text-text-secondary @min-[620px]:grid", GRID)}>
                            <span className="col-start-2">{t("devices.colName")}</span>
                            <span>{t("devices.colAddress")}</span>
                            <span>{t("devices.colBy")}</span>
                            <span className="text-end">{t("devices.colNow")}</span>
                        </div>
                        <Rows on={shown.map((d) => d.mac).join()} instant={mode} className="divide-y divide-border-subtle">
                            {shown.map((d) => <DeviceRow key={d.mac} device={d} full={full} />)}
                        </Rows>
                    </div>
                )}
        </Section></Loaded>
    )
}

function DeviceRow({ device: d, full }: { device: LANDevice; full: boolean }) {
    const { t } = useTranslation("router")
    const { name, from } = deviceName(d)
    const rate = rateText(Math.max(d.rx_bps ?? 0, d.tx_bps ?? 0))
    const by = d.by || (d.port?.startsWith("wl") ? "wifi" : "cable")
    const Way = by === "wifi" ? Wifi : EthernetPort
    const about = [
        from === "named" && d.hostname && d.hostname.toLowerCase() !== d.label.toLowerCase() && t("devices.callsItself", { name: d.hostname }),
        from !== "vendor" && d.vendor,
    ].filter(Boolean).join(t("lines.comma"))
    const way = d.guest ? t("devices.byGuestWifi") : by === "wifi" ? t("devices.byWifi") : t("devices.byCable")
    return (
        <li className={cn("grid min-h-[53px] grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-4 py-2 text-sm", GRID, !d.online && "text-text-secondary")}>
            <DeviceIcon names={[d.label, d.hostname, d.vendor]} />
            <div className="min-w-0">
                <DeviceNameField device={d} name={name} />
                {full && about && <p className="truncate text-xs text-text-secondary"><bdi>{about}</bdi></p>}
                <p className="flex flex-wrap gap-x-2 text-xs text-text-secondary @min-[620px]:hidden">
                    {d.ips[0] && <span className="font-mono" dir="ltr">{d.ips[0]}</span>}
                    {d.online && <span>{way}</span>}
                    {full && <span className="font-mono" dir="ltr">{d.mac}</span>}
                </p>
            </div>
            <div className="hidden min-w-0 @min-[620px]:block">
                {d.ips.length === 0
                    ? <p className="text-text-secondary">{t("devices.noAddress")}</p>
                    : (full ? d.ips : d.ips.slice(0, 1)).map((ip) => <p key={ip} className="truncate" title={ip}><bdi className="font-mono text-[12px] text-text-secondary" dir="ltr">{ip}</bdi></p>)}
                {full && <p><bdi className="font-mono text-xs text-text-secondary" dir="ltr">{d.mac}</bdi></p>}
            </div>
            <div className="hidden min-w-0 text-text-secondary @min-[620px]:block">
                {d.online
                    ? (
                        <p className="flex items-center gap-2">
                            <Way aria-hidden className="size-4 shrink-0" />
                            <span className="truncate">{way}{d.port && (full || by === "cable") && <>{t("lines.comma")}<span className="font-mono text-[12px]" dir="ltr">{d.port}</span></>}</span>
                        </p>
                    )
                    : <p>{t("devices.notConnected")}</p>}
                {full && <p className="text-xs">{lastSeenLabel(d.last_seen_seconds)}</p>}
            </div>
            <p className={cn("text-end whitespace-nowrap tabular-nums", !rate && "text-text-secondary")}>
                {d.online ? rate ?? t("devices.quiet") : <span className="@min-[620px]:hidden">{t("devices.away")}</span>}
            </p>
        </li>
    )
}

function DeviceNameField({ device, name }: { device: LANDevice; name: string }) {
    const { t } = useTranslation("router")
    const save = useSetDeviceLabel()
    const [draft, setDraft] = useState<string | null>(null)
    // Enter saves and then the field goes away, which is a blur as well
    const done = useRef(false)

    const commit = async () => {
        if (done.current || draft === null) return
        done.current = true
        const label = draft.trim()
        if (label === device.label) return setDraft(null)
        try {
            await save.mutateAsync({ mac: device.mac, label })
            toast.success(t(label ? "devices.nameSaved" : "devices.nameRemoved"))
            setDraft(null)
        } catch (error) {
            toast.error(t("devices.nameFailed"), { description: error instanceof Error ? error.message : undefined })
            done.current = false
        }
    }

    if (draft !== null) {
        return (
            <Input
                autoFocus
                className="h-9 max-md:h-11"
                maxLength={63}
                aria-label={t("devices.nameOf", { name })}
                placeholder={device.hostname || t("devices.namePlaceholder")}
                value={draft}
                disabled={save.isPending}
                onChange={(e) => setDraft(e.target.value)}
                onFocus={(e) => e.target.select()}
                onBlur={() => void commit()}
                onKeyDown={(e) => {
                    if (e.key === "Enter") void commit()
                    if (e.key === "Escape") {
                        done.current = true
                        setDraft(null)
                    }
                }}
            />
        )
    }

    // A made-up address changes with every visit, and the name would stay behind with it.
    if (device.randomized) {
        return (
            <p className="flex items-center gap-1.5 text-base font-medium">
                <bdi className="truncate">{name}</bdi>
                <InfoPopover label={t("devices.whyNoName", { name })}>{t("devices.randomized")}</InfoPopover>
            </p>
        )
    }
    return (
        <button
            type="button"
            aria-label={t("devices.rename", { name })}
            className="block max-w-full truncate rounded-sm text-start text-base font-medium decoration-border-strong underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-7 pointer-coarse:-my-2 pointer-coarse:py-2 pointer-coarse:underline"
            onClick={() => {
                done.current = false
                setDraft(device.label)
            }}
        >
            <bdi>{name}</bdi>
        </button>
    )
}
