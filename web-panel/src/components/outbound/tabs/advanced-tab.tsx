import { useMemo, useState } from "react"
import { type UseFormReturn } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { type OutboundFormData } from "@/lib/validations/outbound-schema"
import { SockoptForm } from "@/components/shared/sockopt-form"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { FinalMaskEditor } from "@/components/shared/finalmask-editor"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Disclosure, FormSection, SwitchRow } from "@/components/connection-dialog/section"
import type { MuxSettings, SockoptSettings, FinalMask, Outbound } from "@/lib/types"

interface AdvancedTabProps {
    form: UseFormReturn<OutboundFormData>
    allOutbounds?: Outbound[]
    currentTag?: string
}

export function AdvancedTab({ form, allOutbounds = [], currentTag }: AdvancedTabProps) {
    const { t } = useTranslation("nodeNet")
    const sockopt = form.watch("sockopt_settings") as SockoptSettings | null | undefined
    const mux = (form.watch("mux_settings") || {}) as MuxSettings
    const dialerProxy = sockopt?.dialerProxy || ""
    // dialerProxy is edited as proxy chaining; the socket options card shows
    // the rest and is "on" only when something else is set.
    const { dialerProxy: _chain, ...otherSockopt } = sockopt || {}
    const socketOptions = sockopt && Object.keys(otherSockopt).length > 0 ? (otherSockopt as SockoptSettings) : undefined
    const finalmask = (form.watch("finalmask") || {}) as FinalMask
    const sendThrough = form.watch("send_through") || ""
    const [showFinalMask, setShowFinalMask] = useState(!!finalmask.tcp || !!finalmask.udp || !!finalmask.quicParams)

    const chainableOutbounds = useMemo(() =>
        allOutbounds.filter(o => o.tag !== currentTag && !o.is_disabled),
        [allOutbounds, currentTag]
    )

    const updateMux = (updates: Partial<MuxSettings>) => {
        form.setValue("mux_settings", { ...mux, ...updates }, { shouldDirty: true })
    }

    // null (not undefined) clears the backend pointer, as the socket options form does
    const setSockopt = (next: SockoptSettings) => {
        const empty = Object.values(next).every((v) => v === undefined)
        form.setValue("sockopt_settings", empty ? null : next, { shouldDirty: true })
    }
    const setDialerProxy = (tag: string) => setSockopt({ ...otherSockopt, dialerProxy: tag || undefined })

    return (
        <div className="space-y-7">
            <FormSection title={t("advanced.mux")}>
                <SwitchRow
                    label={t("advanced.enableMux")}
                    help={t("advanced.enableMuxHelp")}
                    checked={mux.enabled ?? false}
                    onCheckedChange={(checked) => updateMux({ enabled: checked })}
                />
                {mux.enabled && (
                    <div className="space-y-4 rounded-md border bg-muted/20 p-4">
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div className="space-y-2">
                                <Label>{t("advanced.concurrency")}</Label>
                                <Input
                                    type="number"
                                    placeholder="128"
                                    value={mux.concurrency ?? ""}
                                    onChange={(e) => updateMux({ concurrency: parseInt(e.target.value) || 0 })}
                                />
                                <p className="text-xs text-muted-foreground">{t("advanced.concurrencyHint")}</p>
                            </div>
                            <div className="space-y-2">
                                <Label>{t("advanced.xudpConcurrency")}</Label>
                                <Input
                                    type="number"
                                    placeholder="8"
                                    value={mux.xudpConcurrency ?? ""}
                                    onChange={(e) => updateMux({ xudpConcurrency: parseInt(e.target.value) || 0 })}
                                />
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label>XUDP Proxy UDP443</Label>
                            <Select
                                value={mux.xudpProxyUDP443 || "reject"}
                                onValueChange={(v) => updateMux({ xudpProxyUDP443: v })}
                            >
                                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="reject">{t("advanced.reject")}</SelectItem>
                                    <SelectItem value="allow">{t("advanced.allow")}</SelectItem>
                                    <SelectItem value="skip">{t("advanced.skip")}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                )}
            </FormSection>

            <FormSection title={t("config.tabs.routing")}>
                <Disclosure
                    title={t("advanced.proxyChaining")}
                    summary={dialerProxy ? t("route.via", { iface: dialerProxy }) : t("advanced.off")}
                    defaultOpen={!!dialerProxy}
                    onOpenChange={(open) => { if (!open && dialerProxy) setDialerProxy("") }}
                >
                    <div className="space-y-2">
                        <Label>{t("advanced.outboundTag")}</Label>
                        {chainableOutbounds.length > 0 ? (
                            <Select
                                value={dialerProxy}
                                onValueChange={setDialerProxy}
                            >
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder={t("advanced.selectOutbound")} />
                                </SelectTrigger>
                                <SelectContent>
                                    {chainableOutbounds.map((o) => (
                                        <SelectItem key={o.tag} value={o.tag}>
                                            {o.tag}{o.remark ? ` (${o.remark})` : ""} — {o.protocol}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        ) : (
                            <p className="text-xs italic text-muted-foreground">{t("advanced.noChainable")}</p>
                        )}
                        <p className="text-xs text-muted-foreground">{t("advanced.chainingHint")}</p>
                    </div>
                </Disclosure>

                <div className="space-y-2">
                    <Label htmlFor="send-through">{t("outboundPanel.sendThrough")} <span className="text-xs font-normal text-text-tertiary">{t("form.optional")}</span></Label>
                    <Input
                        id="send-through"
                        dir="ltr"
                        placeholder="0.0.0.0"
                        value={sendThrough}
                        onChange={(e) => form.setValue("send_through", e.target.value, { shouldDirty: true })}
                    />
                    <p className="text-xs text-muted-foreground">{t("advanced.sendThroughHint")}</p>
                </div>
            </FormSection>

            <FormSection title={t("advanced.socketOptions")}>
                <SockoptForm
                    hideDialerProxy
                    data={socketOptions}
                    onChange={(s) => setSockopt({ ...(s || {}), dialerProxy: dialerProxy || undefined })}
                />
            </FormSection>

            <FormSection title={t("advanced.packetMasking")}>
                <SwitchRow
                    label={t("advanced.maskHeaders")}
                    help={t("advanced.maskHeadersHelp")}
                    checked={showFinalMask}
                    onCheckedChange={(checked) => {
                        setShowFinalMask(checked)
                        if (!checked) form.setValue("finalmask", null, { shouldDirty: true })
                    }}
                />
                {showFinalMask && (
                    <FinalMaskEditor
                        value={finalmask}
                        onChange={(next) => form.setValue("finalmask", next, { shouldDirty: true })}
                    />
                )}
            </FormSection>
        </div>
    )
}
