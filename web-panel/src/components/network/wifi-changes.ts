import i18n from "@/i18n"
import { applyNetworkChange, connectWifi, deleteWifiNetwork, disableHomeWifi, disableWifi, enableAP, saveWifiNetwork } from "@/lib/api/network"
import { buildAssignRequest } from "@/lib/router-ports"
import { bandLabel, namesOf, wifiRequest, type WifiDraft } from "@/lib/wifi"
import type { ApiResponse } from "@/lib/api"
import type { AddedWifi, AddedWifiRequest, NetworkApply, NetworkInterfaceView, RadioView } from "@/lib/types/network"
import type { Change } from "@/components/router/use-armed-change"

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`router:${key}`, values)

async function armed(asked: Promise<ApiResponse<NetworkApply>>): Promise<NetworkApply> {
    const res = await asked
    if (!res.success || !res.data) throw new Error(res.error || t("change.noAnswer"))
    return res.data
}

const yesNo = (on: boolean) => t(on ? "lan.closedOn" : "lan.closedOff")

const row = (label: string, from: string, to: string) => (from === to ? [] : [{ label, from, to }])
const newSecret = (psk: string | null) => (psk === null ? [] : [{ label: t("wifi.password"), from: t("wifi.oldPassword"), to: t("wifi.newPassword") }])

/** Turns the home Wi-Fi on, or changes it. */
export function wifiChange(radio: RadioView, interfaces: NetworkInterfaceView[], before: WifiDraft, draft: WifiDraft, after: Change["after"]): Change {
    const on = !!radio.config?.enabled && radio.mode === "ap"
    const names = (d: WifiDraft) => namesOf(d).join(t("lines.comma"))
    const bands = (d: WifiDraft) => (d.both ? t("wifi.bothBands") : bandLabel(d.band))
    const name = names(draft)
    const [a, b] = namesOf(draft)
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
            ...row(t("wifi.name"), names(before), name),
            ...newSecret(draft.psk),
            ...row(t("wifi.band"), bands(before), bands(draft)),
            ...row(t("wifi.hide"), yesNo(before.hidden), yesNo(draft.hidden)),
        ] : undefined,
        go: t(on ? "line.save" : "lan.turnOn"),
        steps,
        halfway: t("wifi.halfway"),
        done: b ? t(on ? "wifi.savedBoth" : "wifi.bothOn", { a, b }) : t(on ? "wifi.saved" : "wifi.isOn", { name }),
        after,
    }
}

/** The home Wi-Fi off, on every card. The added networks use the same ones. */
export function homeWifiOff(added: AddedWifi[]): Change {
    return {
        title: t("wifi.offTitle"),
        what: [t("wifi.offWhat"), added.some((n) => n.enabled) && t("wifi.offMore")].filter(Boolean).join(" "),
        back: t("wifi.offBack"),
        go: t("lan.turnOff"),
        removes: true,
        steps: [() => armed(disableHomeWifi())],
        done: t("wifi.isOff"),
    }
}

/** One card off, while the other goes on. */
export function wifiOff(radio: RadioView): Change {
    const name = radio.config?.ssid ?? ""
    return {
        title: t("wifi.more.offTitle", { name }),
        what: t("wifi.more.offWhat"),
        back: t("wifi.offBack"),
        go: t("lan.turnOff"),
        removes: true,
        steps: [() => armed(disableWifi(radio.key))],
        done: t("wifi.more.isOff", { name }),
    }
}

export interface AddedDraft extends AddedWifiRequest {
    psk: string | null
}

const bandOf = (n: AddedWifiRequest) => (n.band === "both" ? t("wifi.bothBands") : bandLabel(n.band))
const routeOf = (n: AddedWifiRequest) => t(`wifi.route.${n.route}`)

/** Adds a network next to the home's own, or changes one. */
export function networkChange(was: AddedWifi | null, draft: AddedDraft, after?: Change["after"]): Change {
    const name = draft.ssid.trim()
    const { band, route, hidden, guest, enabled } = draft
    return {
        title: was ? t("wifi.more.saveTitle", { name: was.ssid }) : t("wifi.more.addTitle", { name }),
        // hostapd starts again with it, so everyone drops off for a moment
        what: t(was ? "wifi.more.saveWhat" : "wifi.more.addWhat"),
        back: t(was ? "wifi.more.saveBack" : "wifi.more.addBack"),
        changes: was ? [
            ...row(t("wifi.name"), was.ssid, name),
            ...newSecret(draft.psk),
            ...row(t("wifi.band"), bandOf(was), bandOf(draft)),
            ...row(t("wifi.more.type"), routeOf(was), routeOf(draft)),
            ...row(t("wifi.more.guest"), yesNo(was.guest), yesNo(guest)),
            ...row(t("wifi.hide"), yesNo(was.hidden), yesNo(hidden)),
        ] : undefined,
        go: t(was ? "line.save" : "wifi.more.add"),
        steps: [() => armed(saveWifiNetwork(was?.id ?? null, { ssid: name, psk: draft.psk ?? "", band, route, hidden, guest, enabled }))],
        done: t(was ? "wifi.saved" : "wifi.more.added", { name }),
        after,
    }
}

export function networkSwitch(n: AddedWifi, enabled: boolean): Change {
    const name = n.ssid
    return {
        title: enabled ? t("wifi.onTitle", { name }) : t("wifi.more.offTitle", { name }),
        what: t(enabled ? "wifi.more.addWhat" : "wifi.more.offWhat"),
        back: t(enabled ? "wifi.more.addBack" : "wifi.more.saveBack"),
        go: t(enabled ? "lan.turnOn" : "lan.turnOff"),
        removes: !enabled,
        steps: [() => armed(saveWifiNetwork(n.id, { ssid: name, psk: "", band: n.band, route: n.route, hidden: n.hidden, guest: n.guest, enabled }))],
        done: t(enabled ? "wifi.isOn" : "wifi.more.isOff", { name }),
    }
}

export function networkDelete(n: AddedWifi): Change {
    return {
        title: t("wifi.more.deleteTitle", { name: n.ssid }),
        what: t("wifi.more.deleteWhat"),
        back: t("wifi.more.saveBack"),
        go: t("wifi.more.delete"),
        removes: true,
        steps: [() => armed(deleteWifiNetwork(n.id))],
        done: t("wifi.more.deleted", { name: n.ssid }),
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
