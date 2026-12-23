import { useTranslation } from "react-i18next"
import { ChevronDown, ChevronUp } from "lucide-react"
import { Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Section } from "@/components/router/parts"
import { FAILOVER_KEY } from "@/components/mode/advanced-in-use"
import { flattenSettings } from "@/lib/domain/setting"
import { inUse } from "@/lib/line-state"
import { moved } from "@/lib/line-order"
import { linesOf, portTitle, type LineKind } from "@/lib/router-ports"
import { useSaveSettings, useSettings } from "@/lib/queries/use-settings"
import { toast } from "@/lib/toast"
import type { UplinkHealth } from "@/lib/types/health"
import type { NetworkInterfaceView } from "@/lib/types/network"

interface Props {
    interfaces: NetworkInterfaceView[]
    health: UplinkHealth[]
    vpnOn: boolean
    onOrder: (kind: LineKind, wanted: number[]) => void
}

/** Which line is used first, and what takes over after it. */
export function OrderCard({ interfaces, health, vpnOn, onOrder }: Props) {
    const { t } = useTranslation("router")
    const domestic = linesOf(interfaces, "domestic")
    const foreign = linesOf(interfaces, "foreign")
    return (
        <Section title={t("order.title")} lead={t("order.lead")}>
            <div className="grid gap-x-12 gap-y-6 pt-2 md:grid-cols-2">
                <div>
                    <h3 className="text-sm font-semibold">{t("order.domestic")}</h3>
                    <Rows as="ol" on={domestic.map((l) => l.key).join()} className="mt-2 divide-y divide-border-subtle border-y border-border-subtle">
                        <Lines kind="domestic" lines={domestic} health={health} onOrder={onOrder} />
                        <VpnBackup at={domestic.length + 1} lines={domestic} vpnOn={vpnOn} busy={health.some((h) => h.via === "pool")} />
                    </Rows>
                </div>
                <div>
                    <h3 className="text-sm font-semibold">{t("order.foreign")}</h3>
                    <Rows as="ol" on={foreign.map((l) => l.key).join()} className="mt-2 divide-y divide-border-subtle border-y border-border-subtle">
                        <Lines kind="foreign" lines={foreign} health={health} onOrder={onOrder} />
                        {foreign.length < 2 && (
                            <Row at={foreign.length + 1} name={t("order.noBackup")} quiet>
                                {foreign.length === 1 ? t("order.foreignWait", { name: portTitle(foreign[0]) }) : t("order.foreignNone")}
                            </Row>
                        )}
                    </Rows>
                </div>
            </div>
        </Section>
    )
}

function Row({ at, name, children, action, quiet }: { at: number; name: string; children: string; action?: React.ReactNode; quiet?: boolean }) {
    return (
        <li className="flex min-h-16 items-center gap-4 py-2.5">
            <span className="w-5 shrink-0 text-sm text-text-secondary tabular-nums">{at}</span>
            <span className="min-w-0 flex-1">
                <span className={quiet ? "block text-text-secondary" : "block font-medium"}><bdi>{name}</bdi></span>
                <span className="block text-sm text-text-secondary"><Swap on={children}>{children}</Swap></span>
            </span>
            {action}
        </li>
    )
}

interface LinesProps {
    kind: LineKind
    lines: NetworkInterfaceView[]
    health: UplinkHealth[]
    onOrder: Props["onOrder"]
}

function Lines({ kind, lines, health, onOrder }: LinesProps) {
    const { t } = useTranslation("router")
    const used = inUse(lines, health)
    const move = (at: number, by: -1 | 1) => onOrder(kind, moved(lines, at, by).map((l) => l.id))
    return lines.map((line, i) => {
        const name = portTitle(line)
        const works = ["up", "degraded", "forced-up"].includes(health.find((h) => h.if_name === line.if_name)?.verdict ?? "")
        return (
            <Row
                key={line.key}
                at={i + 1}
                name={name}
                action={(
                    <span className="flex shrink-0 gap-1">
                        <Button variant="outline" size="icon" className="size-6 max-md:size-11" disabled={i === 0} aria-label={t("order.up", { name })} onClick={() => move(i, -1)}><ChevronUp aria-hidden className="size-3.5" /></Button>
                        <Button variant="outline" size="icon" className="size-6 max-md:size-11" disabled={i === lines.length - 1} aria-label={t("order.down", { name })} onClick={() => move(i, 1)}><ChevronDown aria-hidden className="size-3.5" /></Button>
                    </span>
                )}
            >
                {line.id === used?.id ? t("order.inUse") : works ? t("order.ready") : t("order.notWorking")}
            </Row>
        )
    })
}

/** The VPN as the last way out for domestic sites. The same switch as in Settings, Router. */
function VpnBackup({ at, lines, vpnOn, busy }: { at: number; lines: NetworkInterfaceView[]; vpnOn: boolean; busy: boolean }) {
    const { t } = useTranslation("router")
    const settings = useSettings()
    const save = useSaveSettings()
    const on = flattenSettings(settings.data)[FAILOVER_KEY] === "true"
    const name = lines.length === 1 ? portTitle(lines[0]) : null
    const change = (next: boolean) => save.mutate({ [FAILOVER_KEY]: String(next) }, {
        onSuccess: () => toast.success(t(next ? "order.vpnOn" : "order.vpnOff")),
        onError: (e) => toast.error(t("line.failed"), { description: e.message }),
    })
    const says = busy && on ? t("order.inUse")
        : !on ? t("order.vpnNever")
            : !vpnOn ? t("order.vpnMissing")
                : name ? t("order.vpnWhile", { name }) : t("order.vpnWhileAll")
    return (
        <Row
            at={at}
            name={t("order.vpn")}
            action={<Switch checked={on} disabled={!settings.data || save.isPending} onCheckedChange={change} aria-label={t("order.vpnLabel")} />}
        >
            {says}
        </Row>
    )
}
