import { problemWords } from "@/components/home-vpn/say"
import { ApiError } from "@/lib/api"
import { verdictsFromError } from "@/lib/api/network"
import { panelSays } from "@/lib/panel-says"
import type { HomeVPNRun, HomeVPNStep, VPSCheck } from "@/lib/types/home-vpn"
import { verdictText } from "./use-plan"
import type { Words } from "./words"

export const VPN_TAB = "/vpn-server"

export const finished = (s: HomeVPNStep) => s.state === "ok" || s.state === "warn"

/** Why the job stopped and what to do, with words for what the router left out. */
export function whyStopped({ error }: HomeVPNRun, port: number, t: Words["t"]) {
    const told = Object.fromEntries(Object.entries(error?.params ?? {}).filter(([, value]) => value !== ""))
    const params = { port, holder: t("vpnServer.failed.holder"), why: t("vpnServer.failed.noReason"), what: t("vpnServer.failed.noStage"), ...told }
    return problemWords({ code: error?.code ?? "", message: error?.message ?? "", params })
}

/** Both are over once somebody signs in again. */
export const asksLogin = (run: HomeVPNRun) => run.phase === "needs_login" || (run.phase === "failed" && ["vps_login", "vps_login_gone"].includes(run.error?.code ?? ""))

/** The router forgot the VPS login. A retry says so with a code, a set-up about its field. */
export const loginGone = (e: unknown) => ["vps_login", "vps_login_gone"].includes((e instanceof ApiError && e.code) || "")
    || verdictsFromError(e).some((v) => v.level === "reject" && v.field === "vpn_server.vps.login_id")

/** What the check has against a VPS. */
export const vpsSays = ({ result, system }: VPSCheck, { user, sshPort }: { user: string; sshPort: number }, t: Words["t"], byKey = false) =>
    t(`vpnServer.vpsCheck.${byKey && result === "login_failed" ? "key_failed" : result}`, { user, system: system || t("vpnServer.vpsCheck.unknownSystem"), port: String(sshPort) })

/** Why a call failed, in words. Without an answer the browser has only its own English. */
export function said(e: unknown, fallback: string): string {
    const verdicts = verdictsFromError(e)
    if (verdicts.length > 0) return verdicts.map(verdictText).join(" ")
    return (e instanceof ApiError && e.status && panelSays(e.message)) || fallback
}
