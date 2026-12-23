import { useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { DetectPort, SetupRun } from "@/lib/types/setup"
import type { Answers, LineId } from "./answers"
import type { Line, Model } from "./model"
import { apart } from "./names"

export const NASNET = "NasNet VPN"

type Fact = "noCable" | "checking" | "next" | "dish" | "domestic" | "foreign" | "both" | "inUse" | "offline" | "home" | "you" | "noAddress" | "plain"

export const online = (p: DetectPort | undefined) =>
    !!p && p.cable && (p.dish || !!p.public_ip || p.reaches === "domestic" || p.reaches === "foreign" || p.reaches === "both")

/** It couldn't be fetched at all. Without a next try it is here, and its server doesn't answer. */
export const notFetched = (run: SetupRun) => run.vpn.source === "nasnet" && run.vpn.next_try_unix !== null

function factOf(p: DetectPort, running: boolean): Fact {
    if (!p.cable) return "noCable"
    if (p.state === "checking") return "checking"
    if (p.state === "waiting") return running ? "next" : "plain"
    if (p.dish) return "dish"
    if (p.reaches === "domestic" || p.reaches === "foreign" || p.reaches === "both") return p.reaches
    if (p.reason === "domestic_address") return "domestic"
    if (p.reason === "foreign_address" || p.reason === "shared_address") return "foreign"
    if (p.reason === "in_use" || (p.role && p.role !== "unassigned")) return "inUse"
    if (p.reason === "no_internet") return "offline"
    if (p.you) return "you"
    if (p.guess === "home") return "home"
    return p.reason === "no_address" ? "noAddress" : "plain"
}

/** The wizard's words, with every name and address in them set apart. */
export function useT() {
    const { t } = useTranslation("setupRouter")
    return useCallback((key: string, values: Record<string, string | number> = {}): string =>
        t(key, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === "string" ? apart(v) : v]))), [t])
}

/** Words that depend on what a port or a line turned out to be. */
export function useWords(running = false) {
    const t = useT()
    const names = useMemo<Record<LineId, string>>(() => ({ domestic: t("line.domesticName"), starlink: t("line.starlink") }), [t])
    return {
        t,
        names,
        fact: (p: DetectPort) => t(`fact.${factOf(p, running)}`),
        /** The same after a port name: "enp1s0, reaches domestic sites". */
        shortFact: (p: DetectPort) => t(`shortFact.${factOf(p, running)}`),
        vpnName: (a: Answers) => (a.vpn.source === "own" ? a.vpn.name || t("vpn.ownName") : NASNET),
        /** The line that carries the VPN. */
        vpnLine: (m: Model): Line | undefined => m.line("starlink") ?? m.line("domestic"),
    }
}

export type Words = ReturnType<typeof useWords>
