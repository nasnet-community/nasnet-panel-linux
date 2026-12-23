import i18n from "@/i18n"
import { applyNetworkChange, connectWifi, disableWifi, enableAP } from "@/lib/api/network"
import { buildAssignRequest } from "@/lib/router-ports"
import { bandLabel, wifiDraft, wifiRequest, type WifiDraft } from "@/lib/wifi"
import type { ApiResponse } from "@/lib/api"
import type { NetworkApply, NetworkInterfaceView, RadioView } from "@/lib/types/network"
import type { Change } from "@/components/router/use-armed-change"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:${key}`, values)

async function armed(asked: Promise<ApiResponse<NetworkApply>>): Promise<NetworkApply> {
    const res = await asked
    if (!res.success || !res.data) throw new Error(res.error || t("change.noAnswer"))
    return res.data
}

const yesNo = (on: boolean) => t(on ? "lan.closedOn" : "lan.closedOff")

/** Turns the home Wi-Fi on, or changes it. */
export function wifiChange(radio: RadioView, interfaces: NetworkInterfaceView[], draft: WifiDraft, after: Change["after"]): Change {
    const on = !!radio.config?.enabled && radio.mode === "ap"
    const before = wifiDraft(radio)
    const name = draft.ssid.trim()
    const channel = (d: WifiDraft) => (d.channel ? String(d.channel) : t("wifi.automatic"))
    const row = (label: string, from: string, to: string) => (from === to ? [] : [{ label, from, to }])
    const steps: Change["steps"] = [() => armed(enableAP(wifiRequest(radio, draft)))]
    const port = interfaces.find((i) => i.id === radio.interface_id)
    // a card nobody uses joins the home network first
    if (radio.mode === "" && port) {
        const role = interfaces.some((i) => i.role === "lan") ? "lan_member" : "lan"
        steps.unshift((ctx) => armed(applyNetworkChange({ ...buildAssignRequest(interfaces, port, { role, slot: "" }), confirmed: ctx.confirmed, request_id: ctx.request_id })))
    }
    return {
        title: on ? t("wifi.saveTitle") : t("wifi.onTitle", { name }),
        what: t(on ? "wifi.saveWhat" : "wifi.onWhat"),
        back: t(on ? "wifi.saveBack" : "wifi.onBack"),
        changes: on ? [
            ...row(t("wifi.name"), before.ssid, name),
            ...(draft.psk === null ? [] : [{ label: t("wifi.password"), from: t("wifi.oldPassword"), to: t("wifi.newPassword") }]),
            ...row(t("wifi.both"), yesNo(before.both), yesNo(draft.both)),
            ...(draft.both ? [] : row(t("wifi.band"), bandLabel(before.band), bandLabel(draft.band))),
            ...row(t("wifi.channel"), channel(before), channel(draft)),
            ...row(t("wifi.country"), before.country || t("wifi.automatic"), draft.country || t("wifi.automatic")),
            ...row(t("wifi.hide"), yesNo(before.hidden), yesNo(draft.hidden)),
        ] : undefined,
        go: t(on ? "line.save" : "lan.turnOn"),
        steps,
        halfway: t("wifi.halfway"),
        done: t(on ? "wifi.saved" : "wifi.isOn", { name }),
        after,
    }
}

export function wifiOff(radio: RadioView): Change {
    return {
        title: t("wifi.offTitle"),
        what: t("wifi.offWhat"),
        back: t("wifi.offBack"),
        go: t("lan.turnOff"),
        removes: true,
        steps: [() => armed(disableWifi(radio.key))],
        done: t("wifi.isOff"),
    }
}

export function joinNetwork(radio: RadioView, ssid: string, psk: string): Change {
    return {
        title: t("wifi.joinTitle", { ssid }),
        what: t("wifi.joinWhat", { port: radio.if_name }),
        back: t("wifi.joinBack"),
        go: t("wifi.join"),
        steps: [() => armed(connectWifi(radio.key, ssid, psk))],
        done: t("wifi.joined", { ssid }),
    }
}

export function leaveNetwork(radio: RadioView): Change {
    return {
        title: t("wifi.leaveTitle", { ssid: radio.config?.ssid ?? "" }),
        what: t("wifi.leaveWhat", { port: radio.if_name }),
        back: t("wifi.joinBack"),
        go: t("wifi.leave"),
        removes: true,
        steps: [() => armed(disableWifi(radio.key))],
        done: t("wifi.left", { ssid: radio.config?.ssid ?? "" }),
    }
}
