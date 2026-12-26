import { useTranslation } from "react-i18next"
import { Building, Plus, SatelliteDish } from "lucide-react"
import { Fit, Rows, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { CopyableText } from "@/components/ui/copyable-text"
import { Latency, Section, Status, TextAction } from "@/components/router/parts"
import { ForceControl } from "@/components/router/force-control"
import { groupAddresses } from "@/lib/network-labels"
import { lineState } from "@/lib/line-state"
import { isCellular, kindOf, linesOf, portTitle } from "@/lib/router-ports"
import { cn } from "@/lib/utils"
import type { UplinkHealth } from "@/lib/types/health"
import type { OverviewLine, PanelMode } from "@/lib/types/setup"
import type { NetworkInterfaceView, TunnelStatus, UplinkView } from "@/lib/types/network"

export interface LinesData {
    interfaces: NetworkInterfaceView[]
    health: UplinkHealth[]
    tunnels: TunnelStatus[]
    /** The gateway of each line. */
    uplinks: UplinkView[]
    overview: OverviewLine[]
}

interface Props {
    data: LinesData
    mode: PanelMode
    onAdd: () => void
    onChange: (line: NetworkInterfaceView) => void
    onDetails: (line: NetworkInterfaceView) => void
}

/** Every internet line, how it does, and its settings behind "Change". */
export function LinesCard({ data, mode, onAdd, onChange, onDetails }: Props) {
    const { t } = useTranslation("router")
    const lines = [...linesOf(data.interfaces, "domestic"), ...linesOf(data.interfaces, "foreign")]
    return (
        <Section
            title={t("lines.title")}
            action={<Button variant="outline" size="sm" className="max-md:h-11" onClick={onAdd}><Plus aria-hidden />{t("lines.add")}</Button>}
        >
            {lines.length === 0
                ? <p className="py-6 text-text-secondary">{t("lines.none")}</p>
                : (
                    <Rows on={lines.map((l) => l.key).join()} className="@container divide-y divide-border-subtle">
                        {lines.map((line) => (
                            <LineRow key={line.key} line={line} data={data} mode={mode} onChange={() => onChange(line)} onDetails={() => onDetails(line)} />
                        ))}
                    </Rows>
                )}
        </Section>
    )
}

const EASY = "@min-[860px]:grid-cols-[40px_minmax(0,1fr)_210px_120px_auto]"
const FULL = "@min-[1080px]:grid-cols-[40px_minmax(0,1fr)_148px_160px_auto_auto_auto]"

interface RowProps {
    line: NetworkInterfaceView
    data: LinesData
    mode: PanelMode
    onChange: () => void
    onDetails: () => void
}

function LineRow({ line, data, mode, onChange, onDetails }: RowProps) {
    const { t } = useTranslation("router")
    const name = portTitle(line)
    const state = lineState(line, data)
    const up = data.health.find((h) => h.if_name === line.if_name)
    const full = mode === "advanced"
    const Icon = kindOf(line.slot) === "domestic" ? Building : SatelliteDish
    const change = <Button variant="outline" size="sm" className="shrink-0 max-md:h-11" aria-label={t("lines.changeName", { name })} onClick={onChange}>{t("lines.change")}</Button>
    return (
        <li className={cn("grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 py-4", full ? FULL : EASY)}>
            <span className="grid size-10 place-items-center rounded-[10px] bg-surface-3"><Icon aria-hidden className="size-[18px]" /></span>
            <Fit on={`${state.word} ${state.says}`} className="min-w-0">
                <p className="truncate font-semibold"><bdi>{name}</bdi></p>
                <div className="flex flex-wrap items-baseline gap-x-3">
                    <Status tone={state.tone} word={t(`lines.is.${state.word}`)}>
                        {state.says && (!full || state.tone !== "ok") && t(`lines.says.${state.says}`, { other: state.other })}
                    </Status>
                    {full && up && <TextAction className="font-normal text-text-secondary" aria-label={t("lines.detailsName", { name })} onClick={onDetails}>{t("lines.details")}</TextAction>}
                </div>
            </Fit>
            <div className={cn("col-start-3 row-start-1", full ? "@min-[1080px]:col-start-7" : "@min-[860px]:col-start-5")}>{change}</div>
            <Address line={line} gateway={full ? data.uplinks.find((u) => u.if_name === line.if_name)?.gateway || up?.gateway_ip : undefined} full={full} />
            {full
                ? <Measured name={name} line={line} up={up} data={data} />
                : (
                    <div className="hidden text-sm @min-[860px]:block">
                        <p className="font-mono"><bdi dir="ltr">{line.if_name}</bdi></p>
                        <p className="text-text-secondary">{t("lines.port")}</p>
                    </div>
                )}
        </li>
    )
}

function Address({ line, gateway, full }: { line: NetworkInterfaceView; gateway?: string; full: boolean }) {
    const { t } = useTranslation("router")
    const { primary } = groupAddresses(line.addrs)
    const how = isCellular(line) ? "fromSim" : line.wan?.method === "static" ? "byHand" : "automatic"
    return (
        <div className={cn("col-span-2 col-start-2 min-w-0 text-sm", full ? "@min-[1080px]:col-span-1 @min-[1080px]:col-start-3 @min-[1080px]:row-start-1" : "@min-[860px]:col-span-1 @min-[860px]:col-start-3 @min-[860px]:row-start-1")}>
            {primary
                ? <CopyableText text={full ? primary : primary.split("/")[0]} className="tap font-mono text-sm" />
                : <p className="text-text-secondary">{t("lines.noAddress")}</p>}
            <p className="text-text-secondary">
                {full && gateway
                    ? <>{t("lines.gateway")} <bdi className="font-mono text-xs" dir="ltr">{gateway}</bdi></>
                    : <>{t(`lines.how.${how}`)}{!full && <span className="@min-[860px]:hidden">{t("lines.comma")}<span className="font-mono text-xs" dir="ltr">{line.if_name}</span></span>}</>}
            </p>
        </div>
    )
}

const BAR: Record<string, string> = { up: "bg-success", down: "bg-destructive" }

function Measured({ name, line, up, data }: { name: string; line: NetworkInterfaceView; up?: UplinkHealth; data: LinesData }) {
    const { t } = useTranslation("router")
    const seen = data.overview.find((l) => l.if_name === line.if_name)
    if (!up) return <p className="col-span-2 col-start-2 text-sm text-text-secondary @min-[1080px]:col-span-3 @min-[1080px]:col-start-4 @min-[1080px]:row-start-1">{t("lines.notMeasured")}</p>
    const layers = [["cable", up.carrier], ["gateway", up.gateway], ["internet", up.internet]] as const
    const domestic = linesOf(data.interfaces, "domestic").length
    return (
        <>
            <ul className="col-span-2 col-start-2 grid max-w-[220px] grid-cols-3 gap-1.5 @min-[1080px]:col-span-1 @min-[1080px]:col-start-4 @min-[1080px]:row-start-1">
                {layers.map(([key, is]) => (
                    <li key={key} className={cn("text-xs text-text-secondary", is === "down" && "font-medium text-destructive-text")}>
                        <span aria-hidden className={cn("mb-1 block h-1 rounded-full transition-colors duration-(--dur-base)", BAR[is] ?? "bg-border-strong")} />
                        <Swap on={is === "down"}>{t(`lines.layer.${is === "down" ? "no_" : ""}${key}`)}</Swap>
                        {is !== "up" && is !== "down" && <span className="sr-only"> {t("lines.is.checking")}</span>}
                    </li>
                ))}
            </ul>
            <div className="col-span-2 col-start-2 @min-[1080px]:col-span-1 @min-[1080px]:col-start-5 @min-[1080px]:row-start-1">
                <Latency name={name} ms={up.internet === "down" ? null : up.median_rtt_ms || null} loss={up.loss_pct} history={up.history} low={seen?.ms_low} high={seen?.ms_high} />
                {up.note && <p className="mt-1 text-xs text-text-secondary">{up.note}</p>}
            </div>
            <div className="col-span-2 col-start-2 max-w-[280px] @min-[1080px]:col-span-1 @min-[1080px]:col-start-6 @min-[1080px]:row-start-1">
                <ForceControl name={name} ifName={line.if_name} force={up.force_state} slot={line.slot} hasSibling={kindOf(line.slot) === "domestic" && domestic > 1} />
            </div>
        </>
    )
}
