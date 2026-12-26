import type { ReactNode } from "react"
import { House, Laptop, Smartphone } from "lucide-react"
import { QrCard } from "@/components/home-vpn/connect"
import {
    PhoneScreen, RouterDrawing,
    type LineState, type MachineLine, type MachinePort, type MachineVpn, type RouterDrawingProps,
} from "@/components/machine"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { notAllBack } from "@/lib/queries/use-setup"
import type { WifiLive } from "@/lib/types/network"
import type { DetectPort, SetupRun, SetupStep, SetupStepId } from "@/lib/types/setup"
import type { Answers } from "./answers"
import type { Line, Model, Part } from "./model"
import { joinNames } from "./names"
import type { Away, Shown, Stage } from "./shown"
import type { Standing } from "./standing"
import { NASNET, notFetched, online, useWords, type Words } from "./words"

interface DrawingProps extends Shown {
    model: Model
    answers: Answers
    standing: Standing | null
    run?: SetupRun
    celebrate: boolean
}

function portLight(p: DetectPort, stage: Stage, used: boolean): MachinePort["state"] {
    if (!p.cable) return "dark"
    if (stage === "choose") return "cable"
    if (p.state === "checking") return "checking"
    return online(p) || used ? "works" : "cable"
}

function plannedLine(l: Line, { t }: Words, running: boolean): Pick<MachineLine, "port" | "state" | "detail"> {
    const { port } = l
    if (l.via === "wifi") {
        if (l.problem === "pickWifi") return { port: "wifi", state: "idle", detail: t("draw.notJoined") }
        const trying = port?.state === "checking" || port?.state === "waiting"
        return { port: "wifi", state: online(port) ? "live" : trying ? "checking" : "plain", detail: t("draw.joined") }
    }
    if (!port) return { state: running ? "checking" : "down", detail: running ? t("draw.looking") : t("draw.noCable") }
    const at = { port: port.interface_id }
    if (!port.cable) return { ...at, state: "checking", detail: t("draw.cableOut") }
    if (port.state === "checking") return { ...at, state: "checking", detail: t("draw.checkingPort", { port: port.if_name }) }
    if (l.problem) return { ...at, state: "idle", detail: t("draw.noAddress") }
    return { ...at, state: online(port) ? "live" : "plain", detail: l.address || undefined }
}

/** While the search runs: what it found so far, and the port it is at. */
function searchedLine(l: Line, ports: DetectPort[], { t }: Words): Pick<MachineLine, "port" | "state" | "detail"> {
    const found = ports.find((p) => p.guess === l.id && p.state === "done" && p.cable)
    if (found) return { port: found.interface_id, state: online(found) ? "live" : "plain", detail: t("draw.foundOn", { port: found.if_name }) }
    const now = ports.find((p) => p.state === "checking")
    // One cable can't lead to both, so only the line that is still open gets it.
    return now ? { port: now.interface_id, state: "checking", detail: t("draw.checkingPort", { port: now.if_name }) } : { state: "idle", detail: t("draw.looking") }
}

const STEP_STATE: Record<SetupStep["state"], LineState> = { next: "idle", working: "checking", waiting: "checking", ok: "live", failed: "down" }

const WIFI_STATE: Record<WifiLive["state"], LineState> = { on: "live", starting: "checking", failed: "down", off: "idle", unknown: "plain" }

function runVpn(run: SetupRun, { t }: Words): Pick<MachineVpn, "state" | "detail"> {
    const ms = run.steps.find((s) => s.id === "vpn")?.latency_ms
    switch (run.vpn.state) {
        case "connected":
            return { state: "working", detail: ms ? t("draw.vpnUp", { ms }) : t("draw.vpnOn") }
        case "failed":
            return { state: "down", detail: notFetched(run) ? t("draw.vpnNotFetched") : t("draw.vpnNoAnswer") }
        case "getting":
        case "connecting":
            return { state: "connecting", detail: t("draw.vpnConnecting") }
        default:
            return { state: "outline", detail: t("draw.vpnNext") }
    }
}

/** One that is there already and goes on. */
function standingVpn(now: Standing["vpn"], stage: Stage, { t }: Words): Pick<MachineVpn, "state" | "detail"> {
    switch (now) {
        case "working":
            return { state: "working", detail: stage === "review" ? t("draw.vpnStays") : t("draw.vpnOn") }
        case "connecting":
            return { state: "connecting", detail: t("draw.vpnConnecting") }
        case "down":
            return { state: "down", detail: t("draw.vpnNoAnswer") }
        default:
            return { state: "outline", detail: stage === "back" ? t("draw.asBefore") : t("draw.stays") }
    }
}

/** How large the code to scan is drawn. */
const CODE = 267

/** The same machine on every page, further along each time. */
export function WizardDrawing({ stage, model, answers, standing, run, celebrate, markEmpty, marked, refused, wifiDevices, wifiIs, vpnNow, away, code }: DrawingProps) {
    const phone = useIsMobile()
    // Nobody knows yet what is off again.
    const half = stage === "back" && notAllBack(run)
    // After an undo the setup from before runs, not the one of these answers.
    const before = stage === "back" && !half ? standing : null
    const { model: m, answers: a } = before ?? { model, answers }
    const running = m.ports.some((p) => p.state === "checking")
    const words = useWords(running)
    const { t } = words
    const step = (id: SetupStepId) => run?.steps.find((s) => s.id === id)
    const applied = stage === "apply" || stage === "reconnect" || stage === "done"
    const stays = (part: Part) => !!before || (!run && !!standing?.stays[part])
    const homeRuns = !!before || (stage === "review" && stays("homePorts"))

    const ports: MachinePort[] = m.ports.map((p) => ({
        id: p.interface_id, name: p.if_name, state: portLight(p, stage, stage === "done" || (homeRuns && m.home.ports.includes(p))), usb: p.kind === "usb",
        marked: marked === p.interface_id || (markEmpty && !p.cable) || undefined,
    }))

    const plain: Record<string, string> = { domestic: t("line.domestic"), starlink: t("line.starlink") }
    const lineIds = m.setup ? m.lines : []
    const up: MachineLine[] = stage === "choose"
        ? (lineIds.length ? lineIds.map((l) => l.id) : (["domestic", "starlink"] as const)).map((id) => ({
              id, kind: id === "domestic" ? "domestic" : "foreign", label: plain[id], state: "idle",
          }))
        : stage === "looking"
        ? lineIds.map((l) => ({ id: l.id, kind: l.id === "domestic" ? "domestic" : "foreign", label: a[l.id].label || plain[l.id], ...searchedLine(l, m.ports, words) }))
        : lineIds.map((l) => {
              const planned = plannedLine(l, words, running)
              const now = applied ? step(l.id) : undefined
              return {
                  id: l.id, kind: l.id === "domestic" ? "domestic" : "foreign", label: l.name, ...planned,
                  ...(now ? { state: STEP_STATE[now.state], detail: now.state === "failed" ? t("draw.noAnswer") : l.address || undefined } : {}),
              }
          })

    const homePorts = m.home.ports
    const first = homePorts.find((p) => p.cable) ?? homePorts[0]
    const names = homePorts.map((p) => p.if_name)
    const portWords = (kind: "and" | "or") => (names.length > 2 ? t("draw.ports", { count: names.length }) : joinNames(names, kind))
    const cable = (label: string, detail?: string, state?: LineState): MachineLine[] =>
        first ? [{ id: "home", port: first.interface_id, label, detail, state: state ?? (first.cable ? "plain" : "idle"), icon: Laptop }] : []
    const air = (detail: string | undefined, state: LineState, icon?: typeof House): MachineLine[] =>
        m.wifi ? [{ id: "air", port: "wifi", label: m.wifi.ssid ? m.wifi.names.join(", ") : t("review.wifi"), detail, state, icon }] : []

    const atHome = ({ wifiDevices: devices, wifiIs: is }: Pick<Shown, "wifiDevices" | "wifiIs">) => [
        ...cable(t("draw.wired"), t("draw.readyOn", { ports: portWords("and") })),
        ...air(is === "failed" ? t("draw.wifiFailed") : is === "starting" ? t("draw.starting") : devices ? t("draw.devices", { count: devices }) : is === "on" ? t("draw.wifiOn") : undefined, WIFI_STATE[is ?? "unknown"]),
    ]
    // One that stays isn't on for that: it may not have worked before.
    const wifiNow = WIFI_STATE[standing?.wifiIs ?? "unknown"]

    let down: MachineLine[]
    switch (stage) {
        case "choose":
        case "looking":
            down = [{ id: "home", label: t("draw.home"), state: "idle", icon: House }]
            break
        case "wan":
            down = first?.cable
                ? [{ id: "home", port: first.interface_id, label: t("draw.home"), state: "plain", icon: House }]
                : [{ id: "home", label: t("draw.home"), state: "idle", icon: House }]
            break
        case "wifi":
            down = [...cable(t("draw.wired")), { id: "air", port: "wifi", label: "", state: "idle" }]
            break
        case "vpnServer":
            down = [...cable(t("draw.wired")), ...air(undefined, stays("wifi") ? wifiNow : "idle")]
            break
        case "review": {
            const old = standing?.model.wifi
            down = [
                ...cable(t("draw.wired"), portWords("and")),
                ...air(stays("wifi") ? t(wifiNow === "live" ? "draw.wifiStays" : "draw.stays") : old ? t("draw.changes") : t("draw.wifiStarts"), old && old.ssid === m.wifi?.ssid ? wifiNow : "idle"),
            ]
            break
        }
        case "apply": {
            const next = run?.steps.find((s) => s.state === "next")?.id
            const word = (id: "home" | "wifi") => {
                const now = step(id)?.state ?? "next"
                return now === "ok" ? t("draw.ready") : now === "failed" ? t("draw.failed") : now === "next" ? (id === next ? t("draw.next") : t("draw.waiting")) : t("draw.starting")
            }
            const wifi = step("wifi")?.state ?? "next"
            down = [...cable(t("draw.wired"), word("home")), ...air(word("wifi"), wifi === "next" ? "idle" : STEP_STATE[wifi])]
            break
        }
        case "reconnect":
            down = [
                ...cable(t("draw.byCable"), portWords("or"), "checking"),
                ...air(phone ? t("draw.waitsPhone") : t("draw.waitsComputer"), "checking", phone ? Smartphone : Laptop),
            ]
            break
        case "back":
            down = before ? atHome(before) : half ? [...cable(t("draw.wired")), ...air(undefined, "idle")] : [...cable(t("draw.wired"), t("draw.notSetUp")), ...air(t("draw.offAgain"), "idle")]
            break
        case "done":
            down = atHome({ wifiDevices, wifiIs })
    }
    // How a phone gets in needs the room of what hangs on the home side.
    const upOnly = phone && (stage === "choose" || stage === "vpnServer" || (stage === "done" && !!away))
    const wifiState = down.find((l) => l.port === "wifi")?.state
    if (upOnly || code) down = []

    const vpnLine = words.vpnLine(m)
    const over = vpnLine?.via === "wifi" ? "wifi" : vpnLine?.portId
    const vpnText: Partial<Record<Stage, string>> = { review: standing ? t("draw.vpnTakesOver") : t("draw.vpnWithApply"), back: t("draw.vpnOffAgain") }
    // On other ports it isn't there yet, and before the lines are drawn it has nothing to run over.
    const vpnRuns = stage !== "choose" && stage !== "looking" && stays("lines")
    const free = a.vpn.source === "nasnet" ? t("draw.vpnFree") : t("draw.vpnNext")
    const vpn: MachineVpn = {
        over, label: vpnNow || (a.vpn.source === "own" ? words.vpnName(a) : NASNET),
        ...(vpnNow ? { state: "working", detail: t("draw.vpnOn") } : run && applied ? runVpn(run, words)
            : stays("vpn") ? standingVpn(vpnRuns ? standing!.vpn : null, stage, words) : { state: "outline", detail: half ? undefined : vpnText[stage] ?? free }),
    }

    const state = (id: "domestic" | "starlink"): LineState => {
        const l = up.find((x) => x.id === id)?.state ?? "idle"
        return stage === "choose" || l !== "live" ? (l === "down" && applied ? "down" : "idle") : "live"
    }
    const throughVpn: LineState = vpn.state === "working" ? "live" : vpn.state === "connecting" ? "checking" : vpn.state === "down" ? "down" : "idle"
    const paths = {
        domestic: { label: t("draw.domesticSites"), state: m.setup === "starlink_only" ? throughVpn : state("domestic") },
        foreign: { label: throughVpn === "down" ? t("draw.foreignBlocked") : t("draw.foreignSites"), state: throughVpn },
    }

    const scan = code && { width: CODE, height: CODE, node: <QrCard fill value={code.link} size={CODE - 40} label={t("vpnServer.scan.qr", { name: code.name })} /> }
    const props: RouterDrawingProps & { away?: Away & { code?: { width: number; height: number; node: ReactNode } } } = {
        away: away && { ...away, code: scan }, ports, wifi: m.hasRadio, up, down, setup: m.setup ?? "two_lines", celebrate,
        ...(phone && !upOnly ? {} : { paths, vpn }),
        ...(upOnly ? { dense: true, wifiState: code ? undefined : wifiState } : {}),
        ...(phone && !upOnly && stage !== "wan" && stage !== "looking" ? { brief: true } : {}),
        ...(stage === "wifi"
            ? {
                  screen: () => <PhoneScreen heading={t("review.wifi")} networks={m.wifi && m.wifi.ssid ? m.wifi.names : [a.wifi.ssid.trim() || t("draw.noName")]} hidden={refused} />,
                  screenNote: refused ? t("draw.phonesDont") : t("draw.phonesSee"),
              }
            : {}),
    }
    return <RouterDrawing {...props} />
}
