import { useId, useState } from "react"
import { Info } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { Input } from "@/components/ui/input"
import type { HomeVPNWay } from "@/lib/types/home-vpn"
import { onWay, type VPNServerAnswer } from "./answers"
import { Choices, Note, TextButton } from "./parts"
import { newNickname } from "./rules"
import { Screen, WHY_ID } from "./shell"
import type { Away } from "./shown"
import { usePublicIP } from "./use-public-ip"
import { useVPS } from "./use-vps"
import { publicAway, vpsAway } from "./vpn-away"
import { PublicIPPart, WithIP } from "./vpn-server-public"
import { VPSPart } from "./vpn-server-vps"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

/** How people away from home get in: a public IP or a VPS. */
export function StepVPNServer() {
    const { answers, update, model: m, next, back } = useWizard()
    const { t } = useWords()
    const id = useId()
    const v = answers.vpnServer
    const { way } = v
    const ip = usePublicIP()
    const vps = useVPS()
    // On a router that has one the first person is there already.
    const [asks] = useState(() => !v.saved || !v.person.trim())
    const line = m.line("domestic")

    const set = (change: Partial<VPNServerAnswer>) => update((a) => ({ vpnServer: { ...a.vpnServer, ...change } }))
    const pick = (to: HomeVPNWay) => update((a) => ({ vpnServer: onWay(a.vpnServer, to) }))

    const closed = way === null ? t("choose.pickFirst") : way === "vps" ? vps.why : ip.why
    const why = closed ?? (v.person.trim() ? undefined : t("vpnServer.why.person"))

    const found = ip.result
    const seen = found?.outside_address || line?.port?.public_ip
    const publicText = () => {
        if (found?.result === "no_public_ip") return t("vpnServer.public.none", { line: line?.name ?? "" })
        if (found && ["forward_needed", "not_reached"].includes(found.result)) return t("vpnServer.public.forward", { line: line?.name ?? "" })
        if (found || way) return t("vpnServer.public.reachable", { line: line?.name ?? "" })
        return seen ? <WithIP say="public.start" ip={seen} line={line?.name} /> : t("vpnServer.public.unknown", { line: line?.name ?? "" })
    }
    const away: Away = way === "vps" ? vpsAway(vps, v, t) : way ? publicAway(ip, t) : { via: "direct", state: "idle", sub: t("vpnServer.draw.notChosen") }

    return (
        <Screen
            id="vpnServer" title={t("vpnServer.title")} lead={t("vpnServer.lead")}
            back={<Button variant="outline" onClick={back}>{t("back")}</Button>} why={why}
            next={<Button type="submit" disabled={!!why} aria-describedby={WHY_ID}>{t("next")}</Button>}
            onSubmit={() => {
                if (why) return
                if (way === "public_ip") set({ found: found?.outside_address ?? "" })
                next()
            }}
            view={{ stage: "vpnServer", current: m.steps.indexOf("vpnServer"), away }}
        >
            <Choices
                label={t("vpnServer.ways")} value={way} onChange={pick}
                options={[
                    { value: "public_ip", title: t("vpnServer.public.title"), text: publicText() },
                    { value: "vps", title: t("vpnServer.vps.title"), text: t(way ? "vpnServer.vps.text" : "vpnServer.vps.start") },
                ]}
            />
            <Swap as="div" fit on={way}>
                {way === null ? <Note icon={Info}>{t("vpnServer.later")}</Note>
                    : way === "vps" ? <VPSPart vps={vps} />
                    : <PublicIPPart ip={ip} onVPS={() => pick("vps")} />}
            </Swap>
            <Reveal open={asks && !closed}>
                <div className="mb-2 flex items-baseline justify-between gap-3">
                    <label htmlFor={`${id}-person`} className="text-sm font-medium">{t("vpnServer.person")}</label>
                    <TextButton onClick={() => set({ person: newNickname() })}>{t("wifi.anotherName")}</TextButton>
                </div>
                <Input
                    id={`${id}-person`} className="h-11" value={v.person} maxLength={64} autoComplete="off" aria-describedby={`${id}-person-help`}
                    onChange={(e) => set({ person: e.target.value })}
                />
                <p id={`${id}-person-help`} className="mt-1.5 text-sm leading-[1.125rem] text-text-secondary">{t("vpnServer.personHelp")}</p>
            </Reveal>
        </Screen>
    )
}
