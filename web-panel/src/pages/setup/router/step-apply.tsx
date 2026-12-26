import { useState } from "react"
import { Clock, Unplug } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { Reveal } from "@/components/motion"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { panelSays } from "@/lib/panel-says"
import type { SetupStep } from "@/lib/types/setup"
import type { AfterProps } from "./after-props"
import { joinNames } from "./names"
import { CheckRow, Mono, Note, TextButton, type CheckState } from "./parts"
import { ReconnectSteps } from "./reconnect-steps"
import { Screen } from "./shell"
import { useWords } from "./words"

const MARK: Record<SetupStep["state"], CheckState> = { next: "todo", working: "busy", waiting: "busy", ok: "ok", failed: "bad" }

/** Rows and drawing light up in the same order. */
export function StepApply({ run, model: m, answers, secrets, handover, lost }: AfterProps) {
    const { t, names, vpnName, vpnLine } = useWords()
    const [help, setHelp] = useState(false)
    const over = vpnLine(m)?.name ?? names.starlink
    const homePorts = joinNames(m.home.ports.map((p) => p.if_name))
    const first = run.steps.find((s) => s.state === "next")
    // With nothing else open, the last thing to do is to reach this page.
    const vpn = run.vpn

    const title = (s: SetupStep) => {
        if (s.id === "domestic" || s.id === "starlink") return m.line(s.id)?.name ?? names[s.id]
        return s.id === "vpn" ? vpnName(answers) : s.id === "home" ? t("review.homePorts") : s.id === "wifi" ? t("review.wifi") : t("apply.page")
    }
    const text = (s: SetupStep) => {
        if (s.state === "failed" && s.id !== "vpn") return panelSays(s.detail ?? "") || t("apply.noAnswer")
        switch (s.id) {
            case "domestic":
            case "starlink":
                return s.state === "ok" ? t(s.id === "domestic" ? "apply.domesticAnswers" : "apply.lineAnswers") : t("apply.lineChecks")
            case "vpn":
                if (s.state === "ok") return t("apply.vpnUp", { name: over })
                if (s.state === "failed") return t("apply.vpnLater")
                return vpn.state === "getting" ? t("apply.vpnGetting") : t("apply.vpnConnecting", { name: over })
            case "home":
                return homePorts ? <><Mono>{m.home.address}</Mono> {t("apply.homeOn", { ports: homePorts })}</> : <Mono>{m.home.address}</Mono>
            case "wifi":
                return <bdi>{m.wifi?.names.join(", ")}</bdi>
            default:
                return t("apply.pageText")
        }
    }
    const end = (s: SetupStep) => {
        if (s.state === "next") return s === first ? t("apply.next") : t("apply.waiting")
        if (s.state === "failed") return s.id === "vpn" ? t("apply.notYet") : t("apply.failed")
        if (s.state === "ok") return s.id === "home" || s.id === "wifi" ? t("apply.ready") : t("apply.working")
        if (s.id === "page" || s.state === "waiting") return t("apply.waiting")
        return s.id === "vpn" ? t("apply.connecting") : s.id === "home" || s.id === "wifi" ? t("apply.starting") : t("apply.checking")
    }
    const ends = ["next", "waiting", "checking", "connecting", "starting", "working", "ready", "failed", "notYet"].map((word) => t(`apply.${word}`))
    const busy = run.steps.find((s) => s.state === "working")

    return (
        <Screen
            id="apply" title={t("apply.title")} lead={t("apply.lead")}
            view={{ stage: "apply", current: m.steps.length }}
            say={lost ? t("apply.lost") : busy ? `${title(busy)}: ${end(busy)}` : undefined}
        >
            <ul>
                {run.steps.map((s) => <CheckRow key={s.id} state={s.state === "failed" && s.id === "vpn" ? "warn" : MARK[s.state]} title={title(s)} text={text(s)} end={end(s)} ends={ends} />)}
            </ul>
            <div className="mt-auto flex flex-col gap-4">
                <Reveal open={lost}><Note icon={Unplug}>{t("apply.lost")}</Note></Reveal>
                <Note icon={Clock}>{t("apply.promise")} <TextButton className="inline max-md:inline max-md:min-h-0" onClick={() => setHelp(true)}>{t("apply.stops")}</TextButton></Note>
            </div>
            <Dialog open={help} onOpenChange={setHelp}>
                <DialogContent className="max-w-[560px] gap-5 overflow-y-auto">
                    <DialogHeader className="border-b-0 pe-8 pb-0 text-start">
                        <DialogTitle className="leading-6">{t("apply.stops")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t(run.address_changes ? "apply.stopsText" : "apply.stopsSame")}</DialogDescription>
                    </DialogHeader>
                    {run.address_changes && <ReconnectSteps handover={handover} model={m} answers={answers} secrets={secrets} />}
                    <DialogFooter><Button variant="outline" className="max-md:h-11" onClick={() => setHelp(false)}>{t("close")}</Button></DialogFooter>
                </DialogContent>
            </Dialog>
        </Screen>
    )
}
