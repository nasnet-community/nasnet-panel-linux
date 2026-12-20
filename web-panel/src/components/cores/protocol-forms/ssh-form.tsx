import { RefreshCw, KeyRound } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import type { SshSettings } from "@/lib/types/cores"
import { SelectSetting, SettingRow } from "./settings-fields"

export function SshForm({
    value,
    onChange,
}: {
    value: SshSettings
    onChange: (v: SshSettings) => void
}) {
    const { t } = useTranslation("cores")
    const confirm = useConfirm()
    const set = (patch: Partial<SshSettings>) => onChange({ ...value, ...patch })

    const regenerate = async () => {
        const ok = await confirm({
            title: t("ssh.regenerateTitle"),
            description: t("ssh.regenerateDescription"),
            confirmLabel: t("ssh.regenerate"),
            variant: "destructive",
        })
        if (ok) set({ host_key: "", host_key_fingerprint: "" })
    }

    const fingerprint = value.host_key_fingerprint || ""
    const willRegenerate = !value.host_key && !fingerprint

    return (
        <div className="space-y-4">
            <SelectSetting
                label={t("deviceLimit.label")}
                value={value.strategy || "accept"}
                onChange={(v) => set({ strategy: v as SshSettings["strategy"] })}
                options={[
                    { value: "accept", label: t("deviceLimit.accept") },
                    { value: "reject", label: t("deviceLimit.reject") },
                ]}
                description={t("deviceLimit.description")}
            />

            <SettingRow
                label={t("ssh.fingerprint")}
                description={t("ssh.fingerprintDescription")}
            >
                <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
                    <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" dir={willRegenerate ? undefined : "ltr"}>
                        {willRegenerate ? (
                            <span className="text-amber-600 dark:text-amber-400">
                                {t("ssh.willGenerate")}
                            </span>
                        ) : (
                            fingerprint || <span className="text-muted-foreground">—</span>
                        )}
                    </span>
                    {!willRegenerate && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 shrink-0 text-muted-foreground hover:text-destructive"
                            onClick={regenerate}
                        >
                            <RefreshCw className="size-3.5" />
                            {t("ssh.regenerate")}
                        </Button>
                    )}
                </div>
            </SettingRow>
        </div>
    )
}
