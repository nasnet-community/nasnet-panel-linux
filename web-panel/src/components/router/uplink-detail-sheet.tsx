import { Fragment, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { CopyableText } from "@/components/ui/copyable-text"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Reachable } from "@/components/network/upstream-mapping-card"
import { Wire } from "@/components/network/wire"
import { ConnectionChecksDialog } from "@/components/router/connection-checks-dialog"
import { Status, TextAction } from "@/components/router/parts"
import { RttSparkline } from "@/components/router/rtt-sparkline"
import { verdictWord } from "@/lib/line-state"
import { sizeText } from "@/lib/net-format"
import { attachmentLabel, groupAddresses, isDomesticSlot } from "@/lib/network-labels"
import { protoLabel } from "@/lib/router-checks"
import { hasSpeed, lineSubtitle, memberRole, rungMeaning, sinceLabel, speedLabel } from "@/lib/uplink-detail"
import { useFlowEvents } from "@/lib/queries/use-flow"
import { usePortForwards, usePortMapStatus } from "@/lib/queries/use-network"
import { cn } from "@/lib/utils"
import { dayAtTime } from "@/lib/when"
import type { UplinkHealth, VPNPoolHealth } from "@/lib/types/health"
import type { NetworkInterfaceView } from "@/lib/types/network"

const BAR: Record<string, string> = { up: "bg-success", down: "bg-destructive" }

function Block({ title, action, note, children }: { title?: string; action?: ReactNode; note?: ReactNode; children: ReactNode }) {
    return (
        <section className="space-y-2.5 border-t border-border-subtle pt-4 first:border-t-0 first:pt-0">
            {title && <div className="flex items-baseline justify-between gap-3"><h3 className="text-sm font-semibold">{title}</h3>{action}</div>}
            {children}
            {note && <p className="text-sm text-text-secondary">{note}</p>}
        </section>
    )
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="text-sm text-text-secondary">{children}</p>

function Facts({ rows }: { rows: [label: string, value: ReactNode][] }) {
    return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
            {rows.map(([label, value]) => <Fragment key={label}><dt className="text-text-secondary">{label}</dt><dd className="min-w-0 text-end break-words">{value}</dd></Fragment>)}
        </dl>
    )
}

const Code = ({ children }: { children: ReactNode }) => <span className="font-mono text-xs" dir="ltr">{children}</span>

/** The way out, cut where the checks stop getting through. */
function WayOut({ up, address }: { up: UplinkHealth; address: string | null }) {
    const { t } = useTranslation("router")
    const front = up.gateway === "up"
    const stop = "relative shrink-0 pb-5 [&>small]:absolute [&>small]:bottom-0 [&>small]:start-1/2 [&>small]:-translate-x-1/2 [&>small]:text-xs [&>small]:text-text-secondary rtl:[&>small]:translate-x-1/2"
    return (
        <div className="flex items-start gap-3 overflow-x-auto text-sm whitespace-nowrap [&>[data-wire]]:mt-2.5">
            <span className="shrink-0">{t("portmap.internet")}</span>
            <span data-wire className="flex min-w-6 flex-1"><Wire state={front && up.internet !== "down" ? "live" : front ? "cut" : "off"} /></span>
            <span className={stop}>{up.gateway_ip ? <Code>{up.gateway_ip}</Code> : t("details.unknown")}<small>{t("portmap.front")}</small></span>
            <span data-wire className="flex min-w-6 flex-1"><Wire state={front ? "live" : "off"} /></span>
            <span className={stop}>{address ? <Code>{address}</Code> : t("lines.noAddress")}<small>{t("lan.thisRouter")}</small></span>
        </div>
    )
}

interface Props {
    open: boolean
    onOpenChange: (open: boolean) => void
    up: UplinkHealth
    iface?: NetworkInterfaceView
    /** Every line of the same kind in its order, this one included. */
    group: UplinkHealth[]
    labelOf: (ifName: string) => string
    vpn?: VPNPoolHealth | null
    onConfigure?: () => void
}

/** Everything one line knows about itself. Nothing here changes it. */
export function UplinkDetailSheet({ open, onOpenChange, up, iface, group, labelOf, vpn, onConfigure }: Props) {
    const { t, i18n } = useTranslation("router")
    const [checksOpen, setChecksOpen] = useState(false)
    const [techOpen, setTechOpen] = useState(false)
    const forwards = usePortForwards(open)
    const portmap = usePortMapStatus(open)
    const events = useFlowEvents(open)

    const name = iface?.label || up.if_name
    const { tone, word } = verdictWord(up.verdict)
    const { primary, extra } = groupAddresses(iface?.addrs)
    const siblings = group.filter((g) => g.if_name !== up.if_name)
    const place = group.findIndex((g) => g.if_name === up.if_name) + 1
    const okTargets = up.targets.filter((x) => x.ok).length
    const layers = [["carrier", "cable", up.carrier], ["gateway", "gateway", up.gateway], ["internet", "internet", up.internet]] as const

    const mine = forwards.data?.filter((f) => iface && f.uplink_key === iface.key) ?? []
    const reach = portmap.data?.wans?.find((w) => w.if_name === up.if_name)
    const happened = (events.data ?? [])
        .filter((e) => EVENTS[e.type] && (e.payload as { if_name?: string } | null)?.if_name === up.if_name)
        .slice(0, 6)

    return (
        <>
            <Sheet open={open} onOpenChange={onOpenChange}>
                <SheetContent side={i18n.dir() === "rtl" ? "left" : "right"} data-uplink-sheet={up.if_name} className="w-full overflow-y-auto sm:max-w-lg">
                    <SheetHeader className="gap-1 pb-4">
                        <SheetTitle className="pe-8"><bdi>{name}</bdi></SheetTitle>
                        <SheetDescription>{lineSubtitle(up.slot, place, siblings.length)}</SheetDescription>
                        <Status tone={tone} word={t(`lines.is.${word}`)}>{sinceLabel(up)}</Status>
                        {onConfigure && <Button className="mt-2 self-start max-md:h-11" variant="outline" size="sm" onClick={onConfigure}>{t("lines.changeName", { name })}</Button>}
                    </SheetHeader>

                    <div className="space-y-4 px-4 pb-6">
                        {up.via && (
                            <Alert variant="warning">
                                <TriangleAlert className="h-4 w-4" />
                                <AlertDescription>
                                    {up.via === "pool" ? t("details.overVpn") : t("details.overOther", { other: labelOf(up.via) })} {t("details.comesBackAlone")}
                                </AlertDescription>
                            </Alert>
                        )}

                        <Block>
                            {layers.map(([rung, key, status]) => (
                                <div key={rung} data-rung={rung} data-rung-status={status || "unknown"} className="grid grid-cols-[36px_72px_minmax(0,1fr)] items-center gap-3 text-sm">
                                    <span aria-hidden className={cn("h-1.5 rounded-full", BAR[status] ?? "bg-border-strong")} />
                                    <span className="text-text-secondary">{t(`lines.layer.${key}`)}</span>
                                    <span className={cn(status === "down" && "font-medium text-destructive-text")}>
                                        {rungMeaning(rung, status, { gatewayIP: up.gateway_ip, okTargets, totalTargets: up.targets.length, speedMbit: iface?.speed_mbit })}
                                    </span>
                                </div>
                            ))}
                        </Block>

                        {up.recovery && (
                            <Block
                                title={t("details.comesBack")}
                                action={<span className="text-sm text-text-secondary tabular-nums">{t("details.passed", { passes: up.recovery.passes, needed: up.recovery.needed })}</span>}
                                note={t("details.comesBackNote", { count: up.recovery.needed, name })}
                            >
                                <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                                    <div data-recovery-bar className="h-full rounded-full bg-success transition-[width]" style={{ width: `${Math.min(100, (up.recovery.passes / Math.max(1, up.recovery.needed)) * 100)}%` }} />
                                </div>
                            </Block>
                        )}

                        <Block
                            title={t("line.checks")}
                            action={<TextAction onClick={() => setChecksOpen(true)}>{t("lines.change")}</TextAction>}
                            note={up.targets.length > 0 && t("line.checksHint", { seconds: 5 })}
                        >
                            {up.targets.length === 0
                                ? <Quiet>{t("details.noChecks")}</Quiet>
                                : (
                                    <ul className="divide-y divide-border-subtle">
                                        {up.targets.map((target) => (
                                            <li key={target.address} data-check={target.address} className="flex items-baseline gap-2.5 py-1.5 text-sm">
                                                {target.label && <bdi className="truncate">{target.label}</bdi>}
                                                <span className={cn(target.label && "text-text-secondary")}><Code>{target.address}</Code></span>
                                                <span className="text-xs text-text-secondary">{protoLabel(target.proto)}</span>
                                                <span className={cn("ms-auto shrink-0 tabular-nums", !target.ok && "font-medium text-destructive-text")}>
                                                    {target.ok ? <bdi dir="ltr">{t("lines.ms", { ms: target.rtt_ms })}</bdi> : t("lines.noAnswer")}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                        </Block>

                        <Block
                            title={t("details.last15")}
                            action={(
                                <span className="flex gap-3 text-sm text-text-secondary tabular-nums">
                                    {up.median_rtt_ms > 0 && <bdi dir="ltr">{t("lines.ms", { ms: up.median_rtt_ms })}</bdi>}
                                    <span>{t("lines.loss", { pct: up.loss_pct })}</span>
                                </span>
                            )}
                        >
                            {up.history.length < 2 ? <Quiet>{t("details.tooEarly")}</Quiet> : <RttSparkline history={up.history} label={t("lines.trend", { name })} className="h-auto w-full max-w-[320px]" />}
                        </Block>

                        {isDomesticSlot(up.slot)
                            ? group.length > 1 && (
                                <Block title={t("order.title")}>
                                    <ol className="divide-y divide-border-subtle">
                                        {group.map((m, i) => {
                                            const is = verdictWord(m.verdict)
                                            return (
                                                <li key={m.if_name} data-member={m.if_name} className="flex items-baseline gap-3 py-2 text-sm">
                                                    <span className="text-text-secondary tabular-nums">{i + 1}</span>
                                                    <div className="min-w-0 flex-1">
                                                        <p className="truncate font-medium"><bdi>{labelOf(m.if_name)}</bdi></p>
                                                        <p className="text-text-secondary">{memberRole(up, m, labelOf)}</p>
                                                    </div>
                                                    <Status tone={is.tone} word={t(`lines.is.${is.word}`)} />
                                                </li>
                                            )
                                        })}
                                    </ol>
                                </Block>
                            )
                            : (
                                <Block title={t("details.vpns")} note={!!vpn?.tunnels.length && t("details.vpnsMove")}>
                                    {!vpn?.tunnels.length
                                        ? <Quiet>{t("details.noVpns")}</Quiet>
                                        : (
                                            <ul className="divide-y divide-border-subtle">
                                                {vpn.tunnels.map((tunnel) => {
                                                    const works = tunnel.verdict === "up" || tunnel.verdict === "degraded"
                                                    return (
                                                        <li key={tunnel.if_name} data-tunnel={tunnel.if_name} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                                                            <bdi className="truncate font-medium">{tunnel.name}</bdi>
                                                            <Status tone={works ? (tunnel.in_pool ? "ok" : "idle") : "down"} word={t(`vpn.is.${works ? (tunnel.in_pool ? "in_use" : "spare") : "down"}`)} />
                                                        </li>
                                                    )
                                                })}
                                            </ul>
                                        )}
                                </Block>
                            )}

                        <Block title={t("line.address")} note={iface?.wan?.method !== "static" && t("details.fromLine")}>
                            <WayOut up={up} address={primary} />
                            {extra.map((a) => <div key={a}><CopyableText text={a} className="font-mono text-xs text-text-secondary" /></div>)}
                        </Block>

                        <Block>
                            <Facts
                                rows={[
                                    [t("ports.card"), iface ? attachmentLabel(iface.source) : t("details.unknown")],
                                    [t("ports.speed"), hasSpeed(iface?.speed_mbit) ? speedLabel(iface!.speed_mbit) : t("ports.noSpeed")],
                                    [t("details.traffic"), t("vpn.downUp", { down: sizeText(up.rx_bytes), up: sizeText(up.tx_bytes) })],
                                ]}
                            />
                        </Block>

                        <Block title={t("details.reachable")} note={portmap.data?.enabled && t("line.checksHint", { seconds: 30 })}>
                            {!portmap.data?.enabled
                                ? <Quiet>{t("details.portmapOff")}</Quiet>
                                : !reach
                                    ? <Quiet>{t("details.notChecked")}</Quiet>
                                    : (
                                        <>
                                            <Reachable wan={reach} />
                                            {(reach.external_ip || reach.leases.length > 0) && (
                                                <Facts
                                                    rows={[
                                                        ...(reach.external_ip ? [[t("details.publicAddress"), <Code>{reach.external_ip}</Code>] as [string, ReactNode]] : []),
                                                        ...reach.leases.map((l): [string, ReactNode] => [t("details.port", { port: `${l.proto.toUpperCase()} ${l.internal_port}` }), l.unlisted ? <span className="text-warning-text">{t("details.unlisted")}</span> : t("details.opened")]),
                                                    ]}
                                                />
                                            )}
                                        </>
                                    )}
                        </Block>

                        <Block title={t("forwards.title")}>
                            {mine.length === 0
                                ? <Quiet>{t("details.noForwards", { name })}</Quiet>
                                : <Facts rows={mine.map((f) => [t("details.port", { port: f.dport }), <>{f.comment && <><bdi>{f.comment}</bdi> </>}<Code>{f.to_addr}</Code></>])} />}
                        </Block>

                        <Block title={t("details.happened")}>
                            {happened.length === 0
                                ? <Quiet>{t("details.nothing")}</Quiet>
                                : (
                                    <ul className="space-y-1.5 text-sm">
                                        {happened.map((e) => (
                                            <li key={`${e.type}-${e.timestamp}`} className="flex items-baseline justify-between gap-3">
                                                {t(EVENTS[e.type])}
                                                <span className="shrink-0 text-text-secondary tabular-nums">{dayAtTime(e.timestamp)}</span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                        </Block>

                        <section className="border-t border-border-subtle pt-2">
                            <button type="button" aria-expanded={techOpen} onClick={() => setTechOpen((v) => !v)} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-sm text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                                {t("details.technical")}
                                <ChevronDown aria-hidden className={cn("size-4 text-text-secondary transition-transform", techOpen && "rotate-180")} />
                            </button>
                            {techOpen && (
                                <div className="space-y-3">
                                    <Facts
                                        rows={[
                                            [t("line.port"), <Code>{up.if_name}</Code>],
                                            [t("details.slot"), <Code>{up.slot}</Code>],
                                            ...(iface?.perm_mac ? [[t("line.mac"), <Code>{iface.perm_mac}</Code>] as [string, ReactNode]] : []),
                                            ...(iface?.driver ? [[t("details.driver"), <Code>{iface.driver}</Code>] as [string, ReactNode]] : []),
                                            ...(iface?.mtu ? [[t("line.mtu"), String(iface.mtu)] as [string, ReactNode]] : []),
                                        ]}
                                    />
                                    {!!up.routes?.length && (
                                        <div className="space-y-1.5">
                                            <p className="text-sm text-text-secondary">{t("details.routes")}</p>
                                            <pre dir="ltr" className="overflow-x-auto rounded-md bg-surface-2 p-2 font-mono text-xs break-all whitespace-pre-wrap select-all">{up.routes.join("\n")}</pre>
                                        </div>
                                    )}
                                </div>
                            )}
                        </section>
                    </div>
                </SheetContent>
            </Sheet>

            <ConnectionChecksDialog
                open={checksOpen}
                onOpenChange={setChecksOpen}
                slot={up.slot}
                lineLabel={name}
                siblings={siblings.map((s) => ({ slot: s.slot, label: labelOf(s.if_name) }))}
            />
        </>
    )
}

const EVENTS: Record<string, string> = {
    "wan.up": "details.event.up",
    "wan.down": "details.event.down",
    "wan.failover": "details.event.failover",
    "wan.failover_restored": "details.event.failoverRestored",
    "wan.failover_lost": "details.event.failoverLost",
    "wan.degraded": "details.event.degraded",
    "wan.force_state": "details.event.forceState",
    "wan.gateway_changed": "details.event.gatewayChanged",
    "portmap.acquired": "details.event.portmapAcquired",
    "portmap.lost": "details.event.portmapLost",
    "portmap.denied": "details.event.portmapDenied",
    "portmap.outside_changed": "details.event.portmapOutsideChanged",
}
