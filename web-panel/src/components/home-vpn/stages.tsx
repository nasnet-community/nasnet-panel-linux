import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Progress } from "@/components/ui/progress"
import { panelSays } from "@/lib/panel-says"
import type { HomeVPNRun, HomeVPNStep, HomeVPNStepId } from "@/lib/types/home-vpn"
import { CheckList, CheckRow, type CheckState } from "@/pages/setup/server/parts"
import { stagesOf } from "./stages-of"

const MARK: Record<HomeVPNStep["state"], CheckState> = { next: "todo", working: "busy", ok: "ok", warn: "warn", failed: "bad" }
const KNOWN: HomeVPNStepId[] = ["sign_in", "install", "site", "start", "modem", "connect", "person", "test"]

interface Told {
    port: number
    /** The home internet line, by its name. */
    line: string
    /** This router has the public IP itself, so no modem is in the way. */
    direct?: boolean
}

interface StagesProps extends Told {
    run: HomeVPNRun
    title: string
    /** Counts what is left instead of what is done: it waits for somebody. */
    waits?: boolean
}

/** How far the setup of the VPN server is. */
export function Stages({ run, title, waits, ...told }: StagesProps) {
    const { t } = useTranslation("homeVpn")
    const steps = stagesOf(run)
    const done = steps.filter((s) => s.state === "ok" || s.state === "warn").length
    return (
        <div>
            <div className="mb-1 flex items-baseline justify-between gap-3">
                <h3 className="text-[15px] leading-6 font-semibold">{title}</h3>
                <span className="text-sm text-text-secondary">{waits ? t("stages.left", { count: steps.length - done }) : t("stages.done", { done, all: steps.length })}</span>
            </div>
            <StageList steps={steps} way={run.way} waits={waits} {...told} />
        </div>
    )
}

/** The rows alone, for a page with its own words above them. */
export function StageList({ steps, way, waits, ...told }: Told & { steps: HomeVPNStep[]; way: HomeVPNRun["way"]; waits?: boolean }) {
    return (
        <CheckList on={steps.map((s) => s.id).join()}>
            {steps.map((step) => <Stage key={step.id} step={waits && step.state === "failed" ? { ...step, state: "next" } : step} way={way || "public_ip"} {...told} />)}
        </CheckList>
    )
}

function Stage({ step, way, port, line, direct }: Told & { step: HomeVPNStep; way: "public_ip" | "vps" }) {
    const { t } = useTranslation("homeVpn")
    const say = t(`stages.say.${step.state}`)
    const end = step.state === "failed" ? t("stages.stopped") : undefined
    const known = KNOWN.find((id) => id === step.id)
    if (!known) return <CheckRow state={MARK[step.state]} title={step.detail || step.id} say={say} end={end} />

    const key = known === "start" ? `start_${way}` as const : known === "modem" && direct ? "port" : known
    let sub: ReactNode
    if (step.state === "failed" && step.detail) sub = <bdi>{panelSays(step.detail)}</bdi>
    if (step.state === "warn") sub = known === "modem" ? t("stages.warn.modem") : known === "test" ? t("stages.warn.test") : undefined
    if (step.state === "working") {
        if (known === "site") sub = t("stages.siteTakes")
        if (known === "install" && step.percent !== null) sub = <Sent percent={step.percent} text={t("stages.sent", { percent: step.percent, line })} />
    }
    return <CheckRow state={MARK[step.state]} title={t(`stages.${step.state === "ok" ? "ok" : "do"}.${key}`, { port })} sub={sub} end={end} say={say} />
}

function Sent({ percent, text }: { percent: number; text: string }) {
    return (
        <>
            {text}
            <Progress value={percent} aria-label={text} className="mt-2 h-1 rtl:-scale-x-100" />
        </>
    )
}
