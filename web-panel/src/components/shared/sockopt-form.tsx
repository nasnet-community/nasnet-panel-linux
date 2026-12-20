import { useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { HiOutlinePlus, HiOutlineTrash } from "react-icons/hi"
import { SockoptSettings } from "@/lib/types"
import { Disclosure } from "@/components/connection-dialog/section"
import { useTranslation } from "react-i18next"

interface SockoptFormProps {
    data?: SockoptSettings
    onChange: (data: SockoptSettings | null) => void
    /** The outbound form edits dialerProxy as proxy chaining. */
    hideDialerProxy?: boolean
}

export function SockoptForm({ data, onChange, hideDialerProxy = false }: SockoptFormProps) {
    const { t } = useTranslation("common")
    // If data is null/undefined, treat as disabled
    const enabled = !!data

    const update = (key: keyof SockoptSettings, value: SockoptSettings[keyof SockoptSettings]) => {
        onChange({ ...data, [key]: value })
    }

    const toggleEnabled = (checked: boolean) => {
        if (checked) {
            onChange({ mark: 0 })
        } else {
            // null (not undefined) so the merge-bind update path nils the
            // backend pointer instead of silently keeping the old sockopt.
            onChange(null)
        }
    }

    if (!enabled) {
        return (
            <div className="flex items-center space-x-2">
                <Switch
                    id="sockopt-enabled"
                    checked={false}
                    onCheckedChange={toggleEnabled}
                />
                <Label htmlFor="sockopt-enabled">{t("sockopt.enable")}</Label>
            </div>
        )
    }

    return (
        <div className="space-y-4 border rounded-md p-4 bg-muted/20">
            <div className="flex items-center space-x-2 pb-2 border-b mb-2">
                <Switch
                    id="sockopt-enabled"
                    checked={true}
                    onCheckedChange={toggleEnabled}
                />
                <Label htmlFor="sockopt-enabled">{t("sockopt.enable")}</Label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("sockopt.mark")}</Label>
                    <Input
                        type="number"
                        value={data.mark !== undefined ? data.mark : 0}
                        onChange={(e) => update("mark", parseInt(e.target.value) || 0)}
                        placeholder="0"
                    />
                </div>
                <div className="space-y-2">
                    <Label>{t("sockopt.interface")}</Label>
                    <Input
                        value={data.interface || ""}
                        onChange={(e) => update("interface", e.target.value)}
                        placeholder="eth0"
                    />
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>TProxy</Label>
                    <Select value={data.tproxy || "off"} onValueChange={(v) => update("tproxy", v)}>
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="off">{t("sockopt.off")}</SelectItem>
                            <SelectItem value="redirect">{t("sockopt.redirect")}</SelectItem>
                            <SelectItem value="tproxy">TProxy</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-2">
                    <Label>{t("sockopt.domainStrategy")}</Label>
                    <Select value={data.domainStrategy || "AsIs"} onValueChange={(v) => update("domainStrategy", v)}>
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="AsIs">AsIs</SelectItem>
                            <SelectItem value="UseIP">UseIP</SelectItem>
                            <SelectItem value="UseIPv4">UseIPv4</SelectItem>
                            <SelectItem value="UseIPv6">UseIPv6</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("sockopt.keepAlive")}</Label>
                    <Input
                        type="number"
                        value={data.tcpKeepAliveInterval || ""}
                        onChange={(e) => update("tcpKeepAliveInterval", parseInt(e.target.value) || 0)}
                        placeholder="0"
                    />
                </div>
                {!hideDialerProxy && (
                    <div className="space-y-2">
                        <Label>{t("sockopt.dialerProxy")}</Label>
                        <Input
                            value={data.dialerProxy || ""}
                            onChange={(e) => update("dialerProxy", e.target.value)}
                            placeholder={t("sockopt.tagPlaceholder")}
                        />
                    </div>
                )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                <div className="flex items-center space-x-2">
                    <Switch
                        id="tcpFastOpen"
                        checked={data.tcpFastOpen || false}
                        onCheckedChange={(c) => update("tcpFastOpen", c)}
                    />
                    <Label htmlFor="tcpFastOpen">TCP Fast Open</Label>
                </div>
                <div className="flex items-center space-x-2">
                    <Switch
                        id="tcpMptcp"
                        checked={data.tcpMptcp || false}
                        onCheckedChange={(c) => update("tcpMptcp", c)}
                    />
                    <Label htmlFor="tcpMptcp">TCP MPTCP</Label>
                </div>
                <div className="flex items-center space-x-2">
                    <Switch
                        id="v6Only"
                        checked={data.v6Only || false}
                        onCheckedChange={(c) => update("v6Only", c)}
                    />
                    <Label htmlFor="v6Only">V6 Only</Label>
                </div>
                <div className="flex items-center space-x-2">
                    <Switch
                        id="acceptProxyProtocol"
                        checked={data.acceptProxyProtocol || false}
                        onCheckedChange={(c) => update("acceptProxyProtocol", c)}
                    />
                    <Label htmlFor="acceptProxyProtocol">{t("sockopt.acceptProxyProtocol")}</Label>
                </div>
            </div>
            <p className={data.tcpMptcp ? "text-xs text-status-warning" : "text-xs text-muted-foreground"}>
                {t("sockopt.mptcpWarning")}
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("sockopt.keepAliveIdle")}</Label>
                    <Input
                        type="number"
                        value={data.tcpKeepAliveIdle || ""}
                        onChange={(e) => update("tcpKeepAliveIdle", parseInt(e.target.value) || 0)}
                        placeholder="0"
                    />
                </div>
                <div className="space-y-2">
                    <Label>TCP Congestion</Label>
                    <Input
                        value={data.tcpCongestion || ""}
                        onChange={(e) => update("tcpCongestion", e.target.value)}
                        placeholder="bbr"
                    />
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-2">
                    <Label>TCP Window Clamp</Label>
                    <Input
                        type="number"
                        value={data.tcpWindowClamp || ""}
                        onChange={(e) => update("tcpWindowClamp", parseInt(e.target.value) || 0)}
                        placeholder="0"
                    />
                </div>
                <div className="space-y-2">
                    <Label>TCP User Timeout</Label>
                    <Input
                        type="number"
                        value={data.tcpUserTimeout || ""}
                        onChange={(e) => update("tcpUserTimeout", parseInt(e.target.value) || 0)}
                        placeholder="0"
                    />
                </div>
                <div className="space-y-2">
                    <Label>TCP Max Seg</Label>
                    <Input
                        type="number"
                        value={data.tcpMaxSeg || ""}
                        onChange={(e) => update("tcpMaxSeg", parseInt(e.target.value) || 0)}
                        placeholder="0"
                    />
                </div>
            </div>

            <ExpertSockoptSection data={data} onChange={onChange} />
        </div>
    )
}

// ============ Expert Socket Options ============
function ExpertSockoptSection({ data, onChange }: { data: SockoptSettings; onChange: (d: SockoptSettings | null) => void }) {
    const { t } = useTranslation("common")
    const [showHappyEyeballs, setShowHappyEyeballs] = useState(!!data.happyEyeballs)

    const update = (key: keyof SockoptSettings, value: SockoptSettings[keyof SockoptSettings]) => {
        onChange({ ...data, [key]: value })
    }

    const addCustomSockopt = () => {
        const current = data.customSockopt || []
        onChange({ ...data, customSockopt: [...current, { level: 6, optName: 1, optValue: "", type: "int" }] })
    }

    const updateCustomSockopt = (index: number, updates: Partial<NonNullable<SockoptSettings["customSockopt"]>[number]>) => {
        const current = [...(data.customSockopt || [])]
        current[index] = { ...current[index], ...updates }
        onChange({ ...data, customSockopt: current })
    }

    const removeCustomSockopt = (index: number) => {
        const current = [...(data.customSockopt || [])]
        current.splice(index, 1)
        onChange({ ...data, customSockopt: current.length > 0 ? current : undefined })
    }

    return (
        <Disclosure title={t("sockopt.expert")} summary={t("sockopt.expertSummary")}>
                    <div className="flex items-center space-x-2">
                        <Switch
                            id="penetrate"
                            checked={data.penetrate || false}
                            onCheckedChange={(c) => update("penetrate", c)}
                        />
                        <Label htmlFor="penetrate">Penetrate</Label>
                    </div>

                    <div className="space-y-2">
                        <Label>{t("sockopt.addressPortStrategy")}</Label>
                        <Select
                            value={data.addressPortStrategy || "none"}
                            onValueChange={(v) => update("addressPortStrategy", v === "none" ? "" : v)}
                        >
                            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="none">{t("sockopt.none")}</SelectItem>
                                <SelectItem value="srvportonly">srvportonly</SelectItem>
                                <SelectItem value="srvaddressonly">srvaddressonly</SelectItem>
                                <SelectItem value="srvportandaddress">srvportandaddress</SelectItem>
                                <SelectItem value="txtportonly">txtportonly</SelectItem>
                                <SelectItem value="txtaddressonly">txtaddressonly</SelectItem>
                                <SelectItem value="txtportandaddress">txtportandaddress</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>

                    <div className="space-y-2">
                        <Label>Trusted X-Forwarded-For</Label>
                        <Textarea
                            placeholder={"X-Forwarded-For"}
                            value={(data.trustedXForwardedFor || []).join("\n")}
                            onChange={(e) => update("trustedXForwardedFor", e.target.value.split("\n").filter(Boolean))}
                            rows={3}
                        />
                        <p className="text-xs text-muted-foreground">{t("sockopt.xffHelp")}</p>
                    </div>

                    {/* Happy Eyeballs */}
                    <div className="space-y-3 border rounded-md p-3 bg-muted/20">
                        <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">Happy Eyeballs</Label>
                            <Switch
                                checked={showHappyEyeballs}
                                onCheckedChange={(checked) => {
                                    setShowHappyEyeballs(checked)
                                    // null clears the nested pointer through merge-bind; undefined would no-op.
                                    if (!checked) update("happyEyeballs", null)
                                }}
                            />
                        </div>
                        {showHappyEyeballs && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <Label>{t("sockopt.tryDelay")}</Label>
                                    <Input
                                        type="number"
                                        placeholder="250"
                                        value={data.happyEyeballs?.tryDelay ?? ""}
                                        onChange={(e) => update("happyEyeballs", { ...(data.happyEyeballs || {}), tryDelay: parseInt(e.target.value) || 0 })}
                                    />
                                </div>
                                <div className="space-y-2">
                                    <Label>{t("sockopt.maxConcurrency")}</Label>
                                    <Input
                                        type="number"
                                        placeholder="2"
                                        value={data.happyEyeballs?.maxConcurrency ?? ""}
                                        onChange={(e) => update("happyEyeballs", { ...(data.happyEyeballs || {}), maxConcurrency: parseInt(e.target.value) || 0 })}
                                    />
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Custom Sockopt */}
                    <div className="space-y-3 border rounded-md p-3 bg-muted/20">
                        <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">{t("sockopt.custom")}</Label>
                            <Button type="button" size="sm" variant="success" onClick={addCustomSockopt}>
                                <HiOutlinePlus className="w-4 h-4 me-1" /> {t("actions.add")}
                            </Button>
                        </div>
                        {(data.customSockopt || []).map((opt, index) => (
                            <div key={index} className="flex gap-2 items-end">
                                <div className="flex-1 space-y-1">
                                    <Label className="text-xs">{t("sockopt.level")}</Label>
                                    <Input
                                        type="number"
                                        value={opt.level ?? ""}
                                        onChange={(e) => updateCustomSockopt(index, { level: parseInt(e.target.value) || 0 })}
                                        placeholder="6"
                                    />
                                </div>
                                <div className="flex-1 space-y-1">
                                    <Label className="text-xs">OptName</Label>
                                    <Input
                                        type="number"
                                        value={opt.optName ?? ""}
                                        onChange={(e) => updateCustomSockopt(index, { optName: parseInt(e.target.value) || 0 })}
                                        placeholder="1"
                                    />
                                </div>
                                <div className="flex-1 space-y-1">
                                    <Label className="text-xs">{t("sockopt.valueType")}</Label>
                                    <Select
                                        value={opt.type || (/^-?\d+$/.test(String(opt.optValue)) ? "int" : "str")}
                                        onValueChange={(type) => updateCustomSockopt(index, { type: type as "int" | "str", optValue: String(opt.optValue ?? "") })}
                                    >
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="int">{t("sockopt.integer")}</SelectItem>
                                            <SelectItem value="str">{t("sockopt.string")}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="flex-1 space-y-1">
                                    <Label className="text-xs">OptValue</Label>
                                    <Input
                                        value={String(opt.optValue ?? "")}
                                        onChange={(e) => updateCustomSockopt(index, { optValue: e.target.value })}
                                        placeholder={t("sockopt.valuePlaceholder")}
                                    />
                                </div>
                                <Button type="button" size="icon" variant="ghost" className="text-red-500 h-10 w-10" onClick={() => removeCustomSockopt(index)}>
                                    <HiOutlineTrash className="w-4 h-4" />
                                </Button>
                            </div>
                        ))}
                    </div>
        </Disclosure>
    )
}
