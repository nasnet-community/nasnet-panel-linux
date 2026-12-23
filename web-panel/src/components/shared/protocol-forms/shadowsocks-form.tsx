import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SHADOWSOCKS_METHODS } from "@/lib/types"
import type { ShadowsocksSettings } from "@/lib/types"
import { useTranslation } from "react-i18next"

interface ShadowsocksFormProps {
    settings?: ShadowsocksSettings
    onChange: (settings: ShadowsocksSettings) => void
    /** Kept for call-site compatibility; no outbound-only fields remain. */
    isOutbound?: boolean
}

export function ShadowsocksForm({ settings, onChange }: ShadowsocksFormProps) {
    const { t } = useTranslation("common")
    const data = settings || { method: "2022-blake3-aes-128-gcm", network: "tcp,udp" }

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("protocol.encryptionMethod")}</Label>
                    <Select
                        value={data.method}
                        onValueChange={(value) => onChange({ ...data, method: value })}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {SHADOWSOCKS_METHODS.map((m) => (
                                <SelectItem key={m.value} value={m.value}>
                                    {m.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-2">
                    <Label>{t("protocol.network")}</Label>
                    <Select
                        value={data.network || "tcp,udp"}
                        onValueChange={(value) => onChange({ ...data, network: value })}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="tcp">TCP</SelectItem>
                            <SelectItem value="udp">UDP</SelectItem>
                            <SelectItem value="tcp,udp">TCP + UDP</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            </div>
            <div className="space-y-2">
                <Label>{t("protocol.passwordKey")}</Label>
                <Input
                    type="password"
                    placeholder={
                        (data.method || "").startsWith("2022-blake3-")
                            ? t("protocol.ss2022Placeholder")
                            : t("protocol.ssPasswordPlaceholder")
                    }
                    value={data.password || ""}
                    onChange={(e) => onChange({ ...data, password: e.target.value })}
                />
                {(data.method || "").startsWith("2022-blake3-") && (
                    <p className="text-xs text-muted-foreground">
                        2022 methods need a base64-encoded PSK of exactly{" "}
                        {(data.method || "").includes("aes-128") ? "16" : "32"} bytes.
                    </p>
                )}
            </div>
        </div>
    )
}
