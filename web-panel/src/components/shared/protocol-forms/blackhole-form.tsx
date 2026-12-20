import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { BlackholeSettings } from "@/lib/types"
import { useTranslation } from "react-i18next"

interface BlackholeFormProps {
    settings?: BlackholeSettings
    onChange: (s: BlackholeSettings) => void
}

export function BlackholeForm({ settings, onChange }: BlackholeFormProps) {
    const { t } = useTranslation("common")
    const data = settings || { responseType: "none" }

    return (
        <div className="space-y-4">
            <div className="space-y-2">
                <Label>{t("protocol.responseType")}</Label>
                <Select
                    value={data.responseType || "none"}
                    onValueChange={(value) => onChange({ ...data, responseType: value })}
                >
                    <SelectTrigger className="w-full">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="none">{t("protocol.silentDrop")}</SelectItem>
                        <SelectItem value="http">{t("protocol.http403")}</SelectItem>
                    </SelectContent>
                </Select>
            </div>
            <p className="text-xs text-muted-foreground">
                {t("protocol.blackholeHelp")}
            </p>
        </div>
    )
}
