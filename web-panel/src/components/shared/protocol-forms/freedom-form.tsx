import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { HiOutlinePlus, HiOutlineTrash } from "react-icons/hi"
import type { FreedomSettings, FreedomNoise } from "@/lib/types"
import { useTranslation } from "react-i18next"

interface FreedomFormProps {
    settings?: FreedomSettings
    onChange: (s: FreedomSettings) => void
}

export function FreedomForm({ settings, onChange }: FreedomFormProps) {
    const { t } = useTranslation("common")
    const data = settings || { domainStrategy: "AsIs" }

    const addNoise = () => {
        onChange({ ...data, noise: [...(data.noise || []), { type: "rand", packet: "", delay: "" }] })
    }

    const updateNoise = (index: number, updates: Partial<FreedomNoise>) => {
        const noise = [...(data.noise || [])]
        noise[index] = { ...noise[index], ...updates }
        onChange({ ...data, noise })
    }

    const removeNoise = (index: number) => {
        const noise = [...(data.noise || [])]
        noise.splice(index, 1)
        onChange({ ...data, noise })
    }

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("protocol.domainStrategy")}</Label>
                    <Select
                        value={data.domainStrategy || "AsIs"}
                        onValueChange={(value) => onChange({ ...data, domainStrategy: value })}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="AsIs">AsIs</SelectItem>
                            <SelectItem value="UseIP">UseIP</SelectItem>
                            <SelectItem value="UseIPv4">UseIPv4</SelectItem>
                            <SelectItem value="UseIPv6">UseIPv6</SelectItem>
                            <SelectItem value="UseIPv4v6">UseIPv4v6</SelectItem>
                            <SelectItem value="UseIPv6v4">UseIPv6v4</SelectItem>
                            <SelectItem value="ForceIP">ForceIP</SelectItem>
                            <SelectItem value="ForceIPv4">ForceIPv4</SelectItem>
                            <SelectItem value="ForceIPv6">ForceIPv6</SelectItem>
                            <SelectItem value="ForceIPv4v6">ForceIPv4v6</SelectItem>
                            <SelectItem value="ForceIPv6v4">ForceIPv6v4</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-2">
                    <Label>{t("protocol.redirect")}</Label>
                    <Input
                        placeholder={t("protocol.redirectPlaceholder")}
                        value={data.redirect || ""}
                        onChange={(e) => onChange({ ...data, redirect: e.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">{t("protocol.redirectHelp")}</p>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("protocol.userLevel")}</Label>
                    <Input
                        type="number"
                        placeholder="0"
                        value={data.userLevel ?? ""}
                        onChange={(e) => onChange({ ...data, userLevel: parseInt(e.target.value) || 0 })}
                    />
                </div>
                <div className="space-y-2">
                    <Label>{t("protocol.proxyProtocol")}</Label>
                    <Select
                        value={String(data.proxyProtocol || 0)}
                        onValueChange={(value) => onChange({ ...data, proxyProtocol: parseInt(value) })}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="0">{t("protocol.off")}</SelectItem>
                            <SelectItem value="1">v1</SelectItem>
                            <SelectItem value="2">v2</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            </div>

            <p className="text-xs text-muted-foreground">
                {t("protocol.freedomDeprecated")}
            </p>

            {/* Fragment Settings */}
            <div className="space-y-3 border rounded-md p-4 bg-muted/20">
                <div className="flex items-center justify-between">
                    <h4 className="text-sm font-medium">{t("protocol.fragment")}</h4>
                    <Switch
                        checked={!!data.fragment}
                        onCheckedChange={(checked) =>
                            onChange({ ...data, fragment: checked ? { packets: "tlshello", length: "100-200", interval: "10-20" } : undefined })
                        }
                    />
                </div>
                {data.fragment && (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <div className="space-y-2">
                            <Label>{t("protocol.packets")}</Label>
                            <Input
                                placeholder="tlshello"
                                value={data.fragment.packets || ""}
                                onChange={(e) => onChange({ ...data, fragment: { ...data.fragment!, packets: e.target.value } })}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("protocol.length")}</Label>
                            <Input
                                placeholder="100-200"
                                value={data.fragment.length || ""}
                                onChange={(e) => onChange({ ...data, fragment: { ...data.fragment!, length: e.target.value } })}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("protocol.interval")}</Label>
                            <Input
                                placeholder="10-20"
                                value={data.fragment.interval || ""}
                                onChange={(e) => onChange({ ...data, fragment: { ...data.fragment!, interval: e.target.value } })}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("protocol.maxSplit")}</Label>
                            <Input
                                placeholder="5"
                                value={data.fragment.maxSplit || ""}
                                onChange={(e) => onChange({ ...data, fragment: { ...data.fragment!, maxSplit: e.target.value } })}
                            />
                        </div>
                    </div>
                )}
            </div>

            {/* Noise Settings */}
            <div className="space-y-3 border rounded-md p-4 bg-muted/20">
                <div className="flex items-center justify-between">
                    <h4 className="text-sm font-medium">{t("protocol.noise")}</h4>
                    <Button type="button" size="sm" variant="success" onClick={addNoise}>
                        <HiOutlinePlus className="w-4 h-4 me-1" /> {t("protocol.addNoise")}
                    </Button>
                </div>
                {(data.noise || []).map((n, index) => (
                    <div key={index} className="flex gap-2 items-end">
                        <div className="flex-1 space-y-1">
                            <Label className="text-xs">{t("protocol.type")}</Label>
                            <Select value={n.type || "rand"} onValueChange={(v) => updateNoise(index, { type: v })}>
                                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="rand">rand</SelectItem>
                                    <SelectItem value="str">str</SelectItem>
                                    <SelectItem value="base64">base64</SelectItem>
                                    <SelectItem value="hex">hex</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex-1 space-y-1">
                            <Label className="text-xs">{t("protocol.packet")}</Label>
                            <Input value={n.packet || ""} onChange={(e) => updateNoise(index, { packet: e.target.value })} placeholder={t("protocol.contentPlaceholder")} />
                        </div>
                        <div className="flex-1 space-y-1">
                            <Label className="text-xs">{t("protocol.delay")}</Label>
                            <Input value={n.delay || ""} onChange={(e) => updateNoise(index, { delay: e.target.value })} placeholder="10-20" />
                        </div>
                        <div className="flex-1 space-y-1">
                            <Label className="text-xs">{t("protocol.applyTo")}</Label>
                            <Select value={n.applyTo || "ip"} onValueChange={(v) => updateNoise(index, { applyTo: v })}>
                                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="ip">{t("protocol.ipAll")}</SelectItem>
                                    <SelectItem value="ipv4">IPv4</SelectItem>
                                    <SelectItem value="ipv6">IPv6</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <Button type="button" size="icon" variant="ghost" className="text-red-500 h-10 w-10" onClick={() => removeNoise(index)}>
                            <HiOutlineTrash className="w-4 h-4" />
                        </Button>
                    </div>
                ))}
            </div>

            <p className="text-xs text-muted-foreground">
                {t("protocol.freedomHelp")}
            </p>
        </div>
    )
}
