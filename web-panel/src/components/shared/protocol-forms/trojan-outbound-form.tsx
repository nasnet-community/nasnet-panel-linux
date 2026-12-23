import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import type { TrojanSettings } from "@/lib/types"
import { useTranslation } from "react-i18next"

interface TrojanOutboundFormProps {
    settings?: TrojanSettings
    onChange: (s: TrojanSettings) => void
}

export function TrojanOutboundForm({ settings, onChange }: TrojanOutboundFormProps) {
    const { t } = useTranslation("common")
    const data = settings || {}

    return (
        <div className="space-y-4">
            <div className="space-y-2">
                <Label>{t("protocol.passwordRequired")}</Label>
                <Input
                    type="password"
                    placeholder={t("protocol.trojanPassword")}
                    value={data.password || ""}
                    onChange={(e) => onChange({ ...data, password: e.target.value })}
                />
            </div>
        </div>
    )
}
