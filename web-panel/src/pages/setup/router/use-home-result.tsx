import { useState, type ReactNode } from "react"
import { panelSays } from "@/lib/panel-says"
import { useNetworkOverview } from "@/lib/queries"
import type { AfterProps } from "./after-props"
import type { LineId } from "./answers"
import { CheckRow, type CheckState } from "./parts"
import type { Shown } from "./shown"
import { notFetched, useWords } from "./words"

/** Later than this it isn't on its first tries any more. */
const FIRST_TRIES_MS = 5 * 60_000

/** How the home network does once a setup is kept, for each of the pages after it. `short` leaves out what is only good to know. */
export function useHomeResult({ run, model: m, answers }: Pick<AfterProps, "run" | "model" | "answers">, short = false) {
    const { t, vpnName, vpnLine } = useWords()
    const { data: overview } = useNetworkOverview()

    const foreign = overview?.paths.find((p) => p.id === "foreign")
    // One that was turned on after the setup isn't in the run, only in the overview.
    const vpnNow = foreign?.state === "working" ? foreign.vpn : ""
    const connected = run.vpn.state === "connected"
    const later = !connected && run.vpn.source === "nasnet" ? overview?.vpns.find((v) => v.source === "own" && v.state !== "off") : undefined

    const step = (id: string) => run.steps.find((s) => s.id === id)
    const ms = (id: string) => {
        const path = id === "vpn" ? foreign : overview?.paths.find((p) => p.id === "domestic")
        const value = path?.latency_ms ?? step(id)?.latency_ms
        return value ? t("done.ms", { ms: value }) : ""
    }
    const over = vpnLine(m)?.name ?? ""
    const name = vpnNow || later?.name || vpnName(answers)
    const vpnUp = connected || vpnNow !== ""
    const vpnBusy = later ? later.state === "connecting" : run.vpn.state === "getting" || run.vpn.state === "connecting"
    // One that failed before stays a warning while the next try runs.
    const [gaveUp, setGaveUp] = useState(false)
    if (run.vpn.state === "failed" && !gaveUp) setGaveUp(true)
    // Both times are the router's, so a wrong clock doesn't matter.
    const late = Date.parse(overview?.checked_at ?? "") - Date.parse(run.started_at ?? "") > FIRST_TRIES_MS
    const starting = !vpnUp && vpnBusy && (!!later || !(gaveUp || late))
    const badLine = m.lines.find((l) => step(l.id)?.state === "failed")
    const homeBad = (["home", "wifi"] as const).find((id) => step(id)?.state === "failed")
    // The step only says that it was set up, not that it works.
    const wifi = m.wifi && !homeBad ? overview?.home.wifi_live.state : undefined
    const wifiBad = wifi === "failed"
    const wifiText = wifiBad ? t("done.wifiFailed", { name: m.wifi!.ssid }) : wifi === "starting" ? t("done.wifiStarting", { name: m.wifi!.ssid }) : ""

    const row = (id: LineId) => {
        const l = m.line(id)!
        const bad = step(id)?.state === "failed"
        return <CheckRow key={id} state={bad ? "bad" : "ok"} title={l.name} text={bad ? t("done.lineSilent") : t("apply.lineAnswers")} end={bad ? t("done.down") : ""} />
    }
    const vpnState: CheckState = vpnUp ? "ok" : vpnBusy ? "busy" : "bad"
    const domesticBad = m.line("domestic") && badLine?.id === "domestic"

    const title = badLine ? t("done.titleLine", { name: badLine.name }) : homeBad ? t("done.titleHome") : wifiBad ? t("done.titleWifi") : vpnUp || starting ? t("done.title") : t("done.titleVpn")
    const lead = badLine ? t("done.leadLine") : homeBad ? panelSays(step(homeBad)?.detail ?? "") || t("done.leadLine")
        : wifiBad ? t("done.leadWifi") : vpnUp ? t("done.lead") : starting ? t("done.leadBusy", { name }) : notFetched(run) && !later ? t("done.leadVpn") : t("done.leadOwn", { name })

    const devices = overview ? overview.home.wired + overview.home.wifi : null
    const cables = m.home.ports.length > 0 ? t("done.cables", { count: m.home.ports.length }) : ""
    const silentLine = !!badLine && m.lines.length > 1 && badLine.id === "starlink"
    const airNames = m.wifi?.names.join(", ") ?? ""
    const homeText = airNames && cables ? t("done.wifiAndCables", { name: airNames, ports: cables }) : airNames || cables
    const good = (text: ReactNode) => (short ? undefined : text)

    const view: Pick<Shown, "wifiDevices" | "wifiIs" | "vpnNow"> = { wifiDevices: overview?.home.wifi, wifiIs: overview?.home.wifi_live.state, vpnNow: connected && vpnNow === vpnName(answers) ? undefined : vpnNow }
    return {
        title, lead, view,
        good: !badLine && !homeBad && !wifiBad && (vpnUp || starting),
        vpn: { up: vpnUp, busy: vpnBusy, starting, own: !!later },
        silentLine: silentLine && row("starlink"),
        sites: [
            m.setup !== "starlink_only" && (
                <CheckRow
                    key="domesticSites" state={domesticBad ? "bad" : "ok"} title={t("draw.domesticSites")} end={domesticBad ? t("done.down") : ms("domestic")}
                    text={domesticBad ? t("done.lineSilent") : good(t("done.direct", { name: m.line("domestic")?.name ?? "" }))}
                />
            ),
            <CheckRow
                key="vpn" state={vpnState} title={m.setup === "starlink_only" ? t("done.allSites") : t("draw.foreignSites")}
                text={vpnUp ? good(t("done.vpnOver", { vpn: name, name: over })) : starting ? t("done.opensSoon") : t("done.blockedText")} end={vpnUp ? ms("vpn") : starting ? "" : t("done.blocked")}
            />,
        ],
        home: <CheckRow key="home" state={homeBad ? "bad" : wifiBad ? "warn" : wifi === "starting" ? "busy" : "ok"} title={t("undone.home")} text={wifiText || good(<bdi>{homeText}</bdi>)} end={homeBad ? t("apply.failed") : devices !== null && t("draw.devices", { count: devices })} />,
    }
}

export type HomeResult = ReturnType<typeof useHomeResult>
