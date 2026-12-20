import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import type { LoopbackSettings } from "@/lib/types"
import { useTranslation } from "react-i18next"

interface LoopbackFormProps {
    settings?: LoopbackSettings
    onChange: (s: LoopbackSettings) => void
}

export function LoopbackForm({ settings, onChange }: LoopbackFormProps) {
    const { t } = useTranslation("common")
    const data = settings || {}

    return (
        <div className="space-y-4">
            <div className="space-y-2">
                <Label>{t("protocol.inboundTagRequired")}</Label>
                <Input
                    placeholder="inbound-tag"
                    value={data.inboundTag || ""}
                    onChange={(e) => onChange({ ...data, inboundTag: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">
                    {t("protocol.loopbackHelp")}
                </p>
            </div>
        </div>
    )
}
