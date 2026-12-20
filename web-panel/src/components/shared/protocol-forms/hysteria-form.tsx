import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import type { HysteriaSettings } from "@/lib/types"
import { useTranslation } from "react-i18next"

interface HysteriaFormProps {
    settings?: HysteriaSettings
    onChange: (s: HysteriaSettings) => void
    isOutbound?: boolean
}

export function HysteriaForm({ settings, onChange, isOutbound = false }: HysteriaFormProps) {
    const { t } = useTranslation("common")
    const data = settings || {}

    return (
        <div className="space-y-4">
            {isOutbound && (
                <div className="space-y-2">
                    <Label>{t("protocol.auth")}</Label>
                    <Input
                        placeholder={t("protocol.authPlaceholder")}
                        value={data.auth || ""}
                        onChange={(e) => onChange({ ...data, auth: e.target.value })}
                    />
                </div>
            )}
            {!isOutbound && (
                <p className="text-sm text-muted-foreground">
                    {t("protocol.hysteriaAuthHelp")}
                </p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {isOutbound && (
                    <div className="space-y-2">
                        <Label>{t("protocol.congestion")}</Label>
                        <Input
                            placeholder={t("protocol.congestionPlaceholder")}
                            value={data.congestion || ""}
                            onChange={(e) => onChange({ ...data, congestion: e.target.value })}
                        />
                    </div>
                )}
                <div className="space-y-2">
                    <Label>{t("protocol.udpIdleTimeout")}</Label>
                    <Input
                        type="number"
                        placeholder="60"
                        value={data.udpIdleTimeout ?? ""}
                        onChange={(e) => onChange({ ...data, udpIdleTimeout: parseInt(e.target.value) || 0 })}
                    />
                    <p className="text-xs text-muted-foreground">{t("protocol.udpIdleTimeoutHelp")}</p>
                </div>
            </div>
            {isOutbound && (
                <p className="text-xs text-muted-foreground">
                    {t("protocol.bandwidthHelp")}
                </p>
            )}
            {isOutbound && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                        <Label>{t("protocol.uploadBandwidth")}</Label>
                        <Input
                            placeholder="100 mbps"
                            value={data.up || ""}
                            onChange={(e) => onChange({ ...data, up: e.target.value })}
                        />
                    </div>
                    <div className="space-y-2">
                        <Label>{t("protocol.downloadBandwidth")}</Label>
                        <Input
                            placeholder="200 mbps"
                            value={data.down || ""}
                            onChange={(e) => onChange({ ...data, down: e.target.value })}
                        />
                    </div>
                </div>
            )}
            {!isOutbound && (data.congestion || data.up || data.down) && (
                <p className="text-xs text-muted-foreground">
                    {t("protocol.outboundOnlyHelp")}
                </p>
            )}
        </div>
    )
}
