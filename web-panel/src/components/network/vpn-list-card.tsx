import { useTranslation } from "react-i18next"
import { Check, ChevronDown, ChevronUp, CircleOff, Clock, Loader2, Plus, TriangleAlert, X } from "lucide-react"
import { Reveal, Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { NasNetActions, NasNetSays } from "@/components/network/nasnet-status"
import { Latency, Section, Segment, TONE_TEXT, type Tone } from "@/components/router/parts"
import { panelSays } from "@/lib/panel-says"
import { useSetPoolOrder, useSetPoolStrategy, useSetVPNTransport } from "@/lib/queries/use-network"
import { sizeText } from "@/lib/net-format"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { ago } from "@/lib/when"
import { isNasNet, serverOf, type VpnRow } from "@/lib/vpn-rows"
import type { NasNetVPN, PoolStrategy, VPNPoolStatus, VPNProfile } from "@/lib/types/network"

interface Props {
    rows: VpnRow[]
    nasnet?: NasNetVPN
    status?: VPNPoolStatus
    /** A change waits to be kept, and the pool has to hold still until then. */
    armed: boolean
    onAdd: () => void
    onChange: (vpn: VPNProfile) => void
    onSwitch: (vpn: VPNProfile, on: boolean) => void
}

const STRATEGIES: PoolStrategy[] = ["spread", "order", "fastest"]

/** Advanced: every VPN, how they share the work, and which line each one takes. */
export function VpnListCard({ rows, nasnet, status, armed, onAdd, onChange, onSwitch }: Props) {
    const { t } = useTranslation("router")
    const setStrategy = useSetPoolStrategy()
    const setOrder = useSetPoolOrder()
    const strategy = status?.strategy ?? "order"
    const on = rows.filter((r) => r.profile.enabled).map((r) => r.profile)
    // the free one while it isn't here yet
    const free = rows.some((r) => isNasNet(r.profile)) ? undefined : nasnet
    const failed = (error: Error) => toast.error(t("line.failed"), { description: error.message })

    const choose = (next: PoolStrategy) => setStrategy.mutate(next, {
        onSuccess: () => toast.success(t(`vpn.strategy.${next}Done`)),
        onError: failed,
    })
    const move = (vpn: VPNProfile, by: -1 | 1) => {
        const ids = on.map((p) => p.id)
        const at = ids.indexOf(vpn.id)
        ids.splice(at, 1)
        ids.splice(at + by, 0, vpn.id)
        setOrder.mutate(ids, { onSuccess: () => toast.success(t("vpn.moved", { name: vpn.name, n: at + by + 1 })), onError: failed })
    }

    return (
        <Section
            title={t("vpn.list")}
            action={<Button size="sm" className="max-md:h-11" onClick={onAdd}><Plus aria-hidden />{t("vpn.add")}</Button>}
        >
            {/* one VPN is no choice between VPNs */}
            <Reveal open={on.length > 1} className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 pb-4">
                <Segment
                    label={t("vpn.strategy.label")}
                    value={strategy}
                    disabled={armed || setStrategy.isPending}
                    options={STRATEGIES.map((value) => ({ value, label: t(`vpn.strategy.${value}`) }))}
                    onChange={choose}
                />
                <p className="min-w-0 text-sm text-text-secondary">{t(`vpn.strategy.${strategy}Says`)}</p>
            </Reveal>
            {rows.length === 0 && !nasnet
                ? <p className="py-6 text-text-secondary">{t("vpn.empty")}</p>
                : (
                    <Rows on={[free && "nasnet", ...rows.map((r) => r.profile.id)].join()} className={cn("@container divide-y divide-border-subtle", on.length > 1 && "border-t border-border-subtle")}>
                        {free && (
                            <li key="nasnet" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3.5 @min-[1080px]:ps-[132px]">
                                <div className="min-w-0 flex-1">
                                    <p className="font-medium">{t("nasnet.name")}</p>
                                    <p className="text-sm text-text-secondary"><NasNetSays view={free} /></p>
                                </div>
                                {/* with nothing on, the top of the page has these */}
                                {on.length > 0 && <NasNetActions view={free} />}
                            </li>
                        )}
                        {rows.map((r) => {
                            const at = on.findIndex((p) => p.id === r.profile.id)
                            return (
                                <Row
                                    key={r.profile.id}
                                    row={r}
                                    status={status}
                                    armed={armed}
                                    order={strategy === "order" && on.length > 1 && at >= 0 ? { first: at === 0, last: at === on.length - 1, busy: setOrder.isPending, move: (by) => move(r.profile, by) } : undefined}
                                    refresh={isNasNet(r.profile) && nasnet?.reason ? nasnet.reason : undefined}
                                    onChange={() => onChange(r.profile)}
                                    onSwitch={(next) => onSwitch(r.profile, next)}
                                />
                            )
                        })}
                    </Rows>
                )}
        </Section>
    )
}

const FULL = "@min-[1080px]:grid-cols-[56px_44px_minmax(0,1fr)_116px_168px_84px_272px_64px_minmax(72px,auto)]"
const WIDE = "@min-[1080px]:row-start-1 @min-[1080px]:col-span-1"

const LOOK: Record<VpnRow["state"], { icon: typeof Check; tone: Tone }> = {
    in_use: { icon: Check, tone: "ok" },
    spare: { icon: Clock, tone: "idle" },
    connecting: { icon: Loader2, tone: "idle" },
    down: { icon: X, tone: "down" },
    off: { icon: CircleOff, tone: "idle" },
}

interface RowProps {
    row: VpnRow
    status?: VPNPoolStatus
    armed: boolean
    order?: { first: boolean; last: boolean; busy: boolean; move: (by: -1 | 1) => void }
    /** Why NasNet couldn't renew it last time. */
    refresh?: string
    onChange: () => void
    onSwitch: (on: boolean) => void
}

function Row({ row, status, armed, order, refresh, onChange, onSwitch }: RowProps) {
    const { t } = useTranslation("router")
    const { profile: p, state, seen, tunnel, health } = row
    const slow = state === "in_use" && !!health?.degraded
    const { icon: Icon, tone } = slow ? { icon: TriangleAlert, tone: "warn" as const } : LOOK[state]
    const server = serverOf(row)
    const shake = tunnel ? tunnel.handshake_age_seconds : undefined
    const problem = p.unreadable ? t("vpn.unreadable") : (tunnel?.last_error && panelSays(tunnel.last_error)) || (refresh && t("nasnet.refreshFailed", { reason: panelSays(refresh) }))
    return (
        <li className={cn("grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 py-3.5", FULL)}>
            <div className={cn("col-start-1 row-start-1 @min-[1080px]:col-start-2", !p.enabled && "self-start @min-[1080px]:self-center")}>
                <Switch checked={p.enabled} disabled={!!p.unreadable && !p.enabled} aria-label={p.name} onCheckedChange={onSwitch} />
            </div>
            <div className="col-start-2 row-start-1 min-w-0 @min-[1080px]:col-start-3">
                <p className="truncate font-medium"><bdi>{p.name}</bdi></p>
                {server && <p className="truncate text-start font-mono text-xs text-text-secondary"><bdi dir="ltr">{server}</bdi></p>}
                {problem && <p className="text-xs text-warning-text"><bdi>{problem}</bdi></p>}
            </div>
            <div className="col-start-3 row-start-1 text-end @min-[1080px]:col-start-9">
                <Button variant="outline" size="sm" className="max-md:h-11" aria-label={t("lines.changeName", { name: p.name })} onClick={onChange}>{t("lines.change")}</Button>
            </div>
            <div className={cn("col-span-2 col-start-2 flex flex-wrap items-center justify-between gap-3 @min-[1080px]:col-start-4", WIDE)}>
                <Swap on={slow ? "slow" : state}>
                    <span className={cn("flex items-center gap-1.5 text-sm font-medium", TONE_TEXT[tone])}>
                        <Icon aria-hidden strokeWidth={2.5} className={cn("size-3.5", state === "connecting" && "animate-spin motion-reduce:animate-none")} />
                        {t(slow ? "vpn.is.slow" : `vpn.is.${state}`)}
                    </span>
                </Swap>
                {order && <span className="@min-[1080px]:hidden"><Arrows name={p.name} order={order} armed={armed} /></span>}
            </div>
            {order && <div className="hidden @min-[1080px]:col-start-1 @min-[1080px]:row-start-1 @min-[1080px]:block"><Arrows name={p.name} order={order} armed={armed} /></div>}
            {p.enabled && (
                <>
                    <div className={cn("col-span-2 col-start-2 @min-[1080px]:col-start-5", WIDE)}><Line row={row} status={status} disabled={armed} /></div>
                    <div className={cn("col-span-2 col-start-2 flex flex-wrap gap-x-8 gap-y-3 @min-[1080px]:contents")}>
                        <TwoLines className="@min-[1080px]:col-start-6 @min-[1080px]:row-start-1" value={shake == null ? t("vpn.never") : ago(shake)} label={t("vpn.handshake")} />
                        <TwoLines className="@min-[1080px]:col-start-8 @min-[1080px]:row-start-1" value={sizeText((seen?.today_rx ?? 0) + (seen?.today_tx ?? 0))} label={t("vpn.todayShort")} />
                    </div>
                    <div className={cn("col-span-2 col-start-2 @min-[1080px]:col-start-7", WIDE)}>
                        {health && <Latency name={p.name} ms={health.verdict === "no-internet" ? null : health.median_rtt_ms || null} loss={health.loss_pct} history={health.history} low={seen?.ms_low} high={seen?.ms_high} />}
                    </div>
                </>
            )}
        </li>
    )
}

function TwoLines({ value, label, className }: { value: string; label: string; className?: string }) {
    return (
        <div className={cn("tabular-nums", className)}>
            <p className="text-sm">{value}</p>
            <p className="text-xs text-text-secondary">{label}</p>
        </div>
    )
}

function Arrows({ name, order, armed }: { name: string; order: NonNullable<RowProps["order"]>; armed: boolean }) {
    const { t } = useTranslation("router")
    const still = armed || order.busy
    return (
        <span className="flex gap-1">
            <Button variant="outline" size="icon" className="size-6 max-md:size-11" disabled={still || order.first} aria-label={t("order.up", { name })} onClick={() => order.move(-1)}><ChevronUp aria-hidden className="size-3.5" /></Button>
            <Button variant="outline" size="icon" className="size-6 max-md:size-11" disabled={still || order.last} aria-label={t("order.down", { name })} onClick={() => order.move(1)}><ChevronDown aria-hidden className="size-3.5" /></Button>
        </span>
    )
}

const AUTO = "auto"

/** The line a VPN runs over: one somebody chose, or the one it got. */
function Line({ row: { profile: p, tunnel }, status, disabled }: { row: VpnRow; status?: VPNPoolStatus; disabled: boolean }) {
    const { t, i18n } = useTranslation("router")
    const set = useSetVPNTransport()
    const lines = status?.uplinks ?? []
    const pinned = p.transport_uplink ?? ""
    const via = tunnel?.via
    if (lines.length === 0) return <p className="text-sm text-text-secondary">{t("vpn.noLineYet")}</p>
    const pick = (key: string) => set.mutate({ id: p.id, uplinkKey: key }, {
        onSuccess: () => toast.success(key ? t("vpn.pinned", { name: p.name, line: lines.find((l) => l.key === key)?.label }) : t("vpn.unpinned", { name: p.name })),
        onError: (error) => toast.error(t("line.failed"), { description: error.message }),
    })
    return (
        <Select dir={i18n.dir()} value={pinned || AUTO} disabled={disabled || set.isPending} onValueChange={(v) => pick(v === AUTO ? "" : v)}>
            <SelectTrigger className="h-9 w-full max-md:h-11!" aria-label={t("vpn.lineFor", { name: p.name })}><SelectValue /></SelectTrigger>
            <SelectContent>
                <SelectItem value={AUTO}>{via && !pinned ? t("vpn.autoLine", { line: via.label }) : t("wifi.automatic")}</SelectItem>
                {lines.map((l) => <SelectItem key={l.key} value={l.key}><bdi>{l.label}</bdi></SelectItem>)}
                {pinned && !lines.some((l) => l.key === pinned) && <SelectItem value={pinned}>{t("forwards.goneLine")}</SelectItem>}
            </SelectContent>
        </Select>
    )
}
