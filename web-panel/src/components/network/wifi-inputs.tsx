import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Field, TextAction } from "@/components/router/parts"
import { SecretInput } from "@/components/router/secret-input"
import { newPassword } from "@/lib/wifi-names"

interface NameProps {
    label: string
    value: string
    error?: string
    onChange: (name: string) => void
    /** Puts a made-up name in. */
    onSuggest?: () => void
}

export function WifiNameField({ label, value, error, onChange, onSuggest }: NameProps) {
    const { t } = useTranslation("router")
    return (
        <Field label={label} error={error} action={onSuggest && <TextAction onClick={onSuggest}>{t("wifi.suggest")}</TextAction>}>
            {(c) => <Input {...c} className="h-11" autoComplete="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />}
        </Field>
    )
}

interface PasswordProps {
    /** Null while nobody touched it. */
    value: string | null
    /** The one in use, when it could be read. */
    known?: string
    stored: boolean
    /** It was made up here, so somebody has to read it. */
    startsOpen?: boolean
    hint?: string
    error?: string
    onChange: (password: string) => void
}

export function WifiPasswordField({ value, known, stored, startsOpen = false, hint, error, onChange }: PasswordProps) {
    const { t } = useTranslation("router")
    const [made, setMade] = useState(0)
    // A new one starts visible: nobody has seen it yet
    return (
        <Field label={t("wifi.password")} hint={hint ?? t("wifi.passwordHint")} error={error} action={<TextAction onClick={() => { setMade(made + 1); onChange(newPassword()) }}>{t("wifi.generate")}</TextAction>}>
            {(c) => <SecretInput key={made} open={startsOpen || made > 0} {...c} placeholder={stored && known === undefined ? t("wifi.unchanged") : undefined} value={value ?? known ?? ""} onChange={(e) => onChange(e.target.value)} />}
        </Field>
    )
}

export function WifiSwitchRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (on: boolean) => void }) {
    return (
        <label className="flex items-center justify-between gap-4 py-4">
            <span>
                <span className="block font-medium">{label}</span>
                <span className="block text-sm text-text-secondary">{hint}</span>
            </span>
            <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
        </label>
    )
}
