import { useTranslation } from "react-i18next"
import { Check, CircleOff, Clock, EllipsisVertical, Loader2, Pencil, RotateCcw, Trash2, TriangleAlert, X } from "lucide-react"
import { Reveal, Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { NasNetActions, NasNetSays } from "@/components/network/nasnet-status"
import { RoleMenu } from "@/components/network/vpn-role"
import { Latency, Segment, TONE_TEXT, type Tone } from "@/components/router/parts"
import { panelSays } from "@/lib/panel-says"
import { useSetPoolStrategy, useSetVPNTransport } from "@/lib/queries/use-network"
import { ltr, sizeText } from "@/lib/net-format"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { ago } from "@/lib/when"
import { isNasNet, serverOf, type VpnRow } from "@/lib/vpn-rows"
import type { NasNetVPN, PoolStrategy, VPNPoolStatus, VPNProfile, VPNRole } from "@/lib/types/network"
import type { PanelMode } from "@/lib/types/setup"

export interface VpnActions {
    onEdit: (vpn: VPNProfile) => void
    onReset: (row: VpnRow) => void
    onDelete: (vpn: VPNProfile) => void
    onSwitch: (vpn: VPNProfile, on: boolean) => void
}

interface Props extends VpnActions {
    rows: VpnRow[]
    nasnet?: NasNetVPN
    status?: VPNPoolStatus
    mode: PanelMode
    /** A change waits to be kept, and the pool has to hold still until then. */
    armed: boolean
}

const STRATEGIES: PoolStrategy[] = ["order", "spread", "fastest"]

/** Every VPN with its role, its ping and what went through it. Advanced adds the line and how they share the work. */
export function VpnList({ rows, nasnet, status, mode, armed, ...actions }: Props) {
    const { t } = useTranslation("router")
    const setStrategy = useSetPoolStrategy()
    const full = mode === "advanced"
    const strategy = status?.strategy ?? "order"
    const on = rows.filter((r) => r.profile.enabled).map((r) => r.profile)
    // the free one while it isn't here yet. With nothing on, the top of the card has it.
    const free = on.length === 0 || rows.some((r) => isNasNet(r.profile)) ? undefined : nasnet

    const choose = (next: PoolStrategy) => setStrategy.mutate(next, {
        onSuccess: () => toast.success(t(`vpn.strategy.${next}Done`)),
        onError: (error) => toast.error(t("line.failed"), { description: panelSays(error.message) }),
    })

    return (
        <>
            {/* one VPN is no choice between VPNs */}
            <Reveal open={full && on.length > 1} className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-4">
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
                ? <p className="pt-4 text-text-secondary">{t("vpn.empty")}</p>
                : (rows.length > 0 || free) && (
                    <Rows on={[free && "nasnet", ...rows.map((r) => r.profile.id)].join()} className="@container divide-y divide-border-subtle">
                        {free && (
                            <li key="nasnet" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3.5">
                                <div className="min-w-0 flex-1">
                                    <p className="font-medium">{t("nasnet.name")}</p>
                                    <p className="text-sm text-text-secondary"><NasNetSays view={free} /></p>
                                </div>
                                <NasNetActions view={free} />
                            </li>
                        )}
                        {rows.map((r) => (
                            <Row
                                key={r.profile.id}
                                row={r}
                                on={on}
                                status={status}
                                full={full}
                                armed={armed}
                                refresh={isNasNet(r.profile) && nasnet?.reason ? nasnet.reason : undefined}
                                {...actions}
                            />
                        ))}
                    </Rows>
                )}
        </>
    )
}

const FULL = "@min-[1120px]:grid-cols-[44px_minmax(0,1fr)_150px_132px_168px_272px_88px_36px]"
const EASY = "@min-[760px]:grid-cols-[44px_minmax(0,1fr)_132px_72px_104px_36px]"

const LOOK: Record<VpnRow["state"], { icon: typeof Check; tone: Tone }> = {
    in_use: { icon: Check, tone: "ok" },
    spare: { icon: Clock, tone: "idle" },
    connecting: { icon: Loader2, tone: "idle" },
    down: { icon: X, tone: "down" },
    off: { icon: CircleOff, tone: "idle" },
}

interface RowProps extends VpnActions {
    row: VpnRow
    on: VPNProfile[]
    status?: VPNPoolStatus
    full: boolean
    armed: boolean
    /** Why NasNet couldn't renew it last time. */
    refresh?: string
}

const hasRole = (p: VPNProfile): p is VPNProfile & { role: VPNRole } => !!p.role

function Row({ row, on, status, full, armed, refresh, onSwitch, ...actions }: RowProps) {
    const { t } = useTranslation("router")
    const { profile: p, seen, tunnel, health } = row
    const server = serverOf(row)
    const shake = tunnel?.handshake_age_seconds
    const problem = p.unreadable ? t("vpn.unreadable") : (tunnel?.last_error && panelSays(tunnel.last_error)) || (refresh && t("nasnet.refreshFailed", { reason: panelSays(refresh) }))
    const total = (seen?.total_rx ?? 0) + (seen?.total_tx ?? 0)
    const today = (seen?.today_rx ?? 0) + (seen?.today_tx ?? 0)
    // easy says it only when there is a second one to take over
    const role = hasRole(p) && (full || on.length > 1) ? <RoleMenu vpn={p} on={on} disabled={armed} /> : null
    const ms = seen?.internet_ms
    return (
        <li className={cn("grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 py-3.5", full ? FULL : EASY)}>
            <Switch checked={p.enabled} disabled={!!p.unreadable && !p.enabled} aria-label={p.name} onCheckedChange={(next) => onSwitch(p, next)} />
            <div className="min-w-0">
                <p className="truncate font-medium"><bdi>{p.name}</bdi></p>
                {full
                    ? server && <p className="truncate text-start font-mono text-xs text-text-secondary"><bdi dir="ltr">{server}</bdi></p>
                    : <State row={row} />}
                {problem && <p className="text-xs text-warning-text"><bdi>{problem}</bdi></p>}
            </div>
            <div className={cn("col-span-2 col-start-2 row-start-2 flex flex-wrap items-center gap-x-6 gap-y-3", full ? "@min-[1120px]:contents" : "@min-[760px]:contents", !full && !p.enabled && total === 0 && "@max-[759px]:hidden")}>
                {full && (
                    <div>
                        <State row={row} />
                        {p.enabled && <p className="text-xs text-text-secondary">{t("vpn.handshake")} <span className="tabular-nums">{shake == null ? t("vpn.never") : ago(shake)}</span></p>}
                    </div>
                )}
                <Cell full={full}>{role && <div className="min-w-28">{role}</div>}</Cell>
                {full && <Cell full className="@max-[1119px]:w-full @max-[1119px]:max-w-72">{p.enabled && <Line row={row} status={status} disabled={armed} />}</Cell>}
                {full
                    ? <Cell full>{health && <Latency name={p.name} ms={health.verdict === "no-internet" ? null : health.median_rtt_ms || null} loss={health.loss_pct} history={health.history} low={seen?.ms_low} high={seen?.ms_high} />}</Cell>
                    : <Cell>{p.enabled && <TwoLines value={ms ? ltr(t("lines.ms", { ms: Math.round(ms) })) : "–"} label={t("vpn.ping")} />}</Cell>}
                <Cell full={full}>{(p.enabled || total > 0) && <TwoLines value={sizeText(total)} label={full && today > 0 ? t("vpn.todayIs", { size: sizeText(today) }) : t("vpn.traffic")} />}</Cell>
            </div>
            <div className={cn("col-start-3 row-start-1", full ? "@min-[1120px]:col-start-8" : "@min-[760px]:col-start-6")}><More row={row} {...actions} /></div>
        </li>
    )
}

/** Holds its column in the wide table, and takes no room on a phone when it is empty. */
function Cell({ full, children, className }: { full?: boolean; children: React.ReactNode; className?: string }) {
    return <div className={cn("min-w-0", full ? "@max-[1119px]:empty:hidden" : "@max-[759px]:empty:hidden", className)}>{children}</div>
}

function State({ row: { state, health } }: { row: VpnRow }) {
    const { t } = useTranslation("router")
    const slow = state === "in_use" && !!health?.degraded
    const { icon: Icon, tone } = slow ? { icon: TriangleAlert, tone: "warn" as const } : LOOK[state]
    return (
        <Swap on={slow ? "slow" : state}>
            <span className={cn("flex items-center gap-1.5 text-sm font-medium", TONE_TEXT[tone])}>
                <Icon aria-hidden strokeWidth={2.5} className={cn("size-3.5 shrink-0", state === "connecting" && "animate-spin motion-reduce:animate-none")} />
                {t(slow ? "vpn.is.slow" : `vpn.is.${state}`)}
            </span>
        </Swap>
    )
}

function TwoLines({ value, label }: { value: string; label: string }) {
    return (
        <div className="tabular-nums">
            <p className="text-sm font-medium">{value}</p>
            <p className="text-xs whitespace-nowrap text-text-secondary">{label}</p>
        </div>
    )
}

function More({ row, onEdit, onReset, onDelete }: { row: VpnRow } & Omit<VpnActions, "onSwitch">) {
    const { t, i18n } = useTranslation("router")
    const p = row.profile
    return (
        <DropdownMenu dir={i18n.dir()}>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-9 text-text-secondary max-md:size-11" aria-label={t("vpn.menu", { name: p.name })}><EllipsisVertical aria-hidden /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52 [&_[role=menuitem]]:gap-2.5 [&_[role=menuitem]]:max-md:min-h-11 [&_svg]:size-4">
                {!p.unreadable && <DropdownMenuItem onSelect={() => onEdit(p)}><Pencil aria-hidden />{t("vpn.edit")}</DropdownMenuItem>}
                <DropdownMenuItem onSelect={() => onReset(row)}><RotateCcw aria-hidden />{t("vpn.reset.action")}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive-text focus:text-destructive-text" onSelect={() => onDelete(p)}><Trash2 aria-hidden />{t("vpn.delete.action")}</DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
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
        onError: (error) => toast.error(t("line.failed"), { description: panelSays(error.message) }),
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
